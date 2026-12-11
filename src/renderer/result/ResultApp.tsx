import { StreamingText } from './StreamingText'
import { AskHistoryMenu } from './AskHistoryMenu'
import { AnswerOutline } from './AnswerOutline'
import { AnswerSearch } from './AnswerSearch'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  memo,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type JSX
} from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  ArrowUp,
  LoaderCircle,
  Minus,
  Pencil,
  Pin,
  RefreshCw,
  Settings2,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import {
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_RESULT_FONT_SIZE,
  RESULT_FONT_SIZE_MAX,
  RESULT_FONT_SIZE_MIN,
  TRANSLATION_LANGUAGES,
  TRANSLATION_LANGUAGE_CODES,
  countUnicodeScalars,
  defaultTranslationTarget,
  detectTranslationLanguage,
  isAiActionDefinition,
  type ActionRetryOptions,
  type ChatImageAttachment,
  type PublicSettings,
  type ResultSessionSnapshot,
  type TokenUsage,
  type TranslationLanguage
} from '../../shared'
import { ActionIcon } from '../components/ActionIcon'
import { runDetached } from '../lib/asyncEffects'
import { getErrorMessage } from '../lib/errors'
import { applyTheme } from '../lib/theme'
import {
  flushPendingActionEvents,
  getActionEventSnapshot,
  hydrateActionEventStore,
  subscribeToActionEvents
} from './actionEventStore'
import { useAutoFollowOutput } from './autoFollowOutput'
import {
  appendUserTurn,
  beginAssistantTurn,
  isAskAction,
  reconcileTranscriptContent,
  type TranscriptTurn
} from './conversationTranscript'
import { ContextRing } from './ContextRing'
import {
  estimateContextUsage,
  estimateTokenCount,
  resolveContextWindow
} from './contextUsage'
import { ResultOutput, stripLeadingBlankLines } from './ResultOutput'
import { safeMarkdownLoader } from './LazySafeMarkdown'
import {
  MAX_ATTACHMENTS,
  describeAttachment,
  prepareImageAttachment,
  type AttachmentDraft
} from './imageAttachment'
import { useResultContentOverflow } from './resultContentOverflow'
import type { ResultSessionBootstrap } from './resultSessionBootstrap'
import type { ResultState } from './resultState'

const RESULT_RESIZE_DIRECTIONS = [
  'NorthWest',
  'North',
  'NorthEast',
  'East',
  'SouthEast',
  'South',
  'SouthWest',
  'West'
] as const

type ResultResizeDirection = (typeof RESULT_RESIZE_DIRECTIONS)[number]

/**
 * First-run suggestions for an orb-opened conversation.
 *
 * They are complete questions on purpose: a blank ask window with one grey
 * sentence gives the user nothing to react to, and a prompt that needs their
 * own text would only produce a half-written question.
 */
const ASK_EXAMPLE_PROMPTS = [
  '用三句话解释「机会成本」',
  '把这段话说得更简洁：我觉得这个方案在很多方面都还有一些可以改进的地方',
  '帮我列一个三天的期末复习计划'
] as const

/**
 * Collapse WebKit/AppKit native popup menus (e.g. `<select>`) before the
 * result window is destroyed. An open NSMenu tracking session nests a run
 * loop that can re-enter window Destroyed handling; combined with a stale
 * WindowState lock this previously deadlocked the tray.
 */
function dismissNativeOverlays(): void {
  const active = document.activeElement
  if (active instanceof HTMLElement) {
    active.blur()
  }
  for (const select of document.querySelectorAll('select')) {
    if (select instanceof HTMLSelectElement) {
      select.blur()
    }
  }
}

interface ModelRoute {
  providerId: string
  modelId: string
}

interface ModelChoice extends ModelRoute {
  value: string
  providerName: string
  modelName: string
  keyConfigured: boolean
}

function modelRouteValue(route: ModelRoute): string {
  return JSON.stringify([route.providerId, route.modelId])
}

function modelRouteFromSnapshot(snapshot: ResultSessionSnapshot | null): ModelRoute | null {
  if (!snapshot) return null
  const { providerId, modelId } = snapshot
  if (providerId === undefined && modelId === undefined) return null
  if (providerId === undefined || modelId === undefined) {
    throw new Error('validated result snapshot has an incomplete model route')
  }
  return { providerId, modelId }
}

/**
 * Rebuilds a composer chip for an image that came back from the native side.
 * Only the compressed payload and its display name survive the round trip, so
 * the size hint falls back to the byte count (no 0×0 dimensions).
 */
function draftFromAttachment(attachment: ChatImageAttachment): AttachmentDraft {
  return {
    attachment,
    width: 0,
    height: 0,
    bytes: Math.round((attachment.data.length * 3) / 4)
  }
}

function restoredAttachmentSequence(images: readonly ChatImageAttachment[]): number {
  let max = 0
  for (const image of images) {
    const match = /^截图 (\d+)$/u.exec(image.name)
    const value = match ? Number(match[1]) : 0
    if (Number.isFinite(value)) max = Math.max(max, value)
  }
  return max
}

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
}

function isInteractiveElement(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(
    'button, select, a, input, textarea, [contenteditable="true"], [data-no-drag]'
  ) !== null
}

function nodeIsWithin(container: HTMLElement, node: Node | null): boolean {
  if (!node) return false
  return container === node || container.contains(node.nodeType === Node.TEXT_NODE ? node.parentNode : node)
}

export function selectedTextWithin(
  container: HTMLElement | null,
  selection: Selection | null
): string | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!nodeIsWithin(container, range.startContainer) || !nodeIsWithin(container, range.endContainer)) {
    return null
  }
  const text = selection.toString()
  return text.trim() ? text : null
}

export function resultFontSize(settings: PublicSettings | null): number {
  const configured = settings?.result.fontSize
  return typeof configured === 'number' && Number.isFinite(configured)
    ? Math.min(RESULT_FONT_SIZE_MAX, Math.max(RESULT_FONT_SIZE_MIN, configured))
    : DEFAULT_RESULT_FONT_SIZE
}

/**
 * Group token counts with thousands separators.
 *
 * Deliberately locale-independent: the result window is a small fixed-width
 * surface and the usage line must render identically in every test and on every
 * host, unlike `toLocaleString()`.
 */
export function formatTokenCount(value: number): string {
  return Math.max(0, Math.trunc(value)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

interface RequestUsage {
  requestId: string
  usage: TokenUsage
}

export function isWindowsResultRenderer(userAgent = window.navigator.userAgent): boolean {
  return /Windows/i.test(userAgent)
}

/**
 * Wait one paint frame before committing the native reveal so layout is ready
 * without paying a second frame of empty-window latency (Cherry-style TTFB).
 */
export async function waitForResultRevealFrames(
  scheduleFrame: (callback: FrameRequestCallback) => number = window.requestAnimationFrame
): Promise<void> {
  await new Promise<void>((resolve) => scheduleFrame(() => resolve()))
}

/** Subscribe to a single field so content deltas do not re-render chrome. */
function useResultField<T>(select: (state: ResultState) => T): T {
  return useSyncExternalStore(
    subscribeToActionEvents,
    () => select(getActionEventSnapshot()),
    () => select(getActionEventSnapshot())
  )
}

/**
 * Stream body only: subscribes to content fields so translate/explain/summary
 * tokens re-render this subtree without rebuilding header/footer chrome.
 * The store delivers the first text immediately and batches later text per frame.
 */
function ResultStreamBody({
  revealCommitted,
  onOpenExternal
}: {
  revealCommitted: boolean
  onOpenExternal: (url: string) => void
}): JSX.Element {
  const status = useResultField((state) => state.status)
  const content = useResultField((state) => state.content)
  const contentScalarCount = useResultField((state) => state.contentScalarCount)
  const contentRevision = useResultField((state) => state.contentRevision)
  const sessionGeneration = useResultField((state) => state.sessionGeneration)
  const requestGeneration = useResultField((state) => state.requestGeneration)
  const requestId = useResultField((state) => state.requestId)
  const requestKey = `${sessionGeneration ?? 'none'}:${requestGeneration ?? 'none'}:${requestId ?? 'none'}`

  if (!content) return <></>

  return (
    <article className="markdown-body">
      <ResultOutput
        requestKey={requestKey}
        status={status}
        content={content}
        contentScalarCount={contentScalarCount}
        contentRevision={contentRevision}
        revealCommitted={revealCommitted}
        onOpenExternal={onOpenExternal}
      />
    </article>
  )
}

/**
 * Thinking panel: auto-expands while the model is still reasoning (no answer yet)
 * so users see progress; collapses once an answer arrives unless the user toggled.
 * Click always wins after the first manual interaction.
 *
 * Chrome is intentionally minimal: only the accent「思考」badge + chevron.
 */
function ThinkingPanel(): JSX.Element | null {
  const thinkingContent = useResultField((state) => state.thinkingContent)
  const status = useResultField((state) => state.status)
  const requestGeneration = useResultField((state) => state.requestGeneration)
  const hasAnswer = useResultField((state) => state.content.length > 0)
  const [expanded, setExpanded] = useState(false)
  const userToggledRef = useRef(false)

  const live = status === 'streaming' && !hasAnswer
  const hasThinking = thinkingContent.length > 0

  // New request (retry / continue / model switch) always restarts collapse preference.
  useEffect(() => {
    setExpanded(false)
    userToggledRef.current = false
  }, [requestGeneration])

  // Auto open while reasoning; auto close when the answer starts (unless user toggled).
  useEffect(() => {
    if (!hasThinking || userToggledRef.current) return
    if (live) setExpanded(true)
    else if (hasAnswer) setExpanded(false)
  }, [hasThinking, live, hasAnswer])

  if (!hasThinking) return null

  return (
    <section
      className={`result-thinking ${live ? 'result-thinking--live' : ''} ${expanded ? 'result-thinking--open' : ''}`}
      data-testid="result-thinking"
    >
      <button
        type="button"
        className="result-thinking__toggle"
        aria-expanded={expanded}
        aria-label={live ? '思考中，点击展开或收起' : '思考，点击展开或收起'}
        onClick={() => {
          userToggledRef.current = true
          setExpanded((current) => !current)
        }}
      >
        <span className="result-thinking__title">
          {live && <span className="result-thinking__pulse" aria-hidden="true" />}
          <Sparkles
            className="result-thinking__icon"
            size={13}
            aria-hidden="true"
          />
          <span className="result-thinking__label">思考</span>
        </span>
        <span className="result-thinking__meta" aria-hidden="true">
          <ChevronDown size={12} className={expanded ? 'is-expanded' : ''} />
        </span>
      </button>
      {expanded && (
        <div className="result-thinking__body">
          {live ? <span className="markdown-streaming"><StreamingText text={stripLeadingBlankLines(thinkingContent)} animateInitial /></span> : stripLeadingBlankLines(thinkingContent)}
          {live && <span className="stream-caret" aria-hidden="true" />}
        </div>
      )}
    </section>
  )
}

/**
 * Ask-only bridge: patches transcript turns from stream content without
 * forcing the non-ask chrome path to subscribe to the content string.
 * Uses the same frame-batched snapshot as translate/explain/summary.
 */
function AskStreamBridge({
  enabled,
  onStream
}: {
  enabled: boolean
  onStream: (
    status: ResultState['status'],
    content: string,
    scalarCount: number,
    transcript: TranscriptTurn[] | null,
    requestId: string | null
  ) => void
}): null {
  const status = useResultField((state) => state.status)
  const content = useResultField((state) => state.content)
  const contentScalarCount = useResultField((state) => state.contentScalarCount)
  const requestId = useResultField((state) => state.requestId)
  const transcript = useResultField((state) => state.transcript)

  useEffect(() => {
    if (!enabled) return
    onStream(status, content, contentScalarCount, transcript, requestId)
  }, [enabled, onStream, status, content, contentScalarCount, transcript, requestId])

  return null
}

/**
 * Memoized per-turn output. The ask stream pumps the latest assistant turn
 * once per published frame; a stable-props memo keeps every completed turn's
 * subtree (including its scalar scan) out of those frames.
 */
const AssistantTurnOutput = memo(function AssistantTurnOutput({
  requestKey,
  streaming,
  content,
  scalarCount,
  revealCommitted,
  onOpenExternal
}: {
  requestKey: string
  streaming: boolean
  content: string
  scalarCount: number | undefined
  revealCommitted: boolean
  onOpenExternal: (url: string) => void
}): JSX.Element {
  const fallbackCount = useMemo(
    () => (scalarCount === undefined ? countUnicodeScalars(content) : 0),
    [scalarCount, content]
  )
  return (
    <ResultOutput
      requestKey={requestKey}
      status={streaming ? 'streaming' : 'completed'}
      content={content}
      contentScalarCount={scalarCount ?? fallbackCount}
      contentRevision={content.length}
      revealCommitted={revealCommitted}
      onOpenExternal={onOpenExternal}
    />
  )
})

const LiveAssistantTurnOutput = memo(function LiveAssistantTurnOutput({
  requestKey,
  revealCommitted,
  onOpenExternal
}: {
  requestKey: string
  revealCommitted: boolean
  onOpenExternal: (url: string) => void
}): JSX.Element {
  const status = useResultField((state) => state.status)
  const content = useResultField((state) => state.content)
  const contentScalarCount = useResultField((state) => state.contentScalarCount)
  const contentRevision = useResultField((state) => state.contentRevision)
  const hasThinking = useResultField((state) => state.thinkingContent.length > 0)

  if (!content) {
    return status === 'streaming' && !hasThinking ? (
      <div className="result-turn__waiting">
        <LoaderCircle className="result-spin" size={16} />
        <span>正在等待模型响应…</span>
      </div>
    ) : <></>
  }

  return (
    <ResultOutput
      requestKey={requestKey}
      status={status}
      content={content}
      contentScalarCount={contentScalarCount}
      contentRevision={contentRevision}
      revealCommitted={revealCommitted}
      onOpenExternal={onOpenExternal}
    />
  )
})

function ResultContentFrame({
  scrollRef,
  observedRef,
  resetKey,
  hasConversationTurns,
  onPointerUp,
  children
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  observedRef: RefObject<HTMLDivElement | null>
  resetKey: string | null
  hasConversationTurns: boolean
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void
  children(activity: { hasContent: boolean; hasThinking: boolean }): JSX.Element
}): JSX.Element {
  const hasContent = useResultField((state) => state.content.length > 0)
  const hasThinking = useResultField((state) => state.thinkingContent.length > 0)
  const handleScroll = useAutoFollowOutput(scrollRef, observedRef, resetKey)
  const contentOverflow = useResultContentOverflow(scrollRef, observedRef)

  // Open at the bottom exactly once. A restored conversation hydrates after
  // mount, and the reveal handshake can finish before the ResizeObserver's
  // rAF, so this has to run in a layout effect to be pre-paint.
  const positionedRef = useRef(false)
  useLayoutEffect(() => {
    if (positionedRef.current) return
    const element = scrollRef.current
    if (!element) return
    if (!hasContent && !hasThinking && !hasConversationTurns) return
    positionedRef.current = true
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight)
  }, [hasContent, hasThinking, hasConversationTurns, scrollRef])

  return (
    <div
      ref={scrollRef}
      className={`result-content ${contentOverflow.isOverflowing ? 'result-content--scrollable' : ''}`}
      style={{ '--result-scrollbar-track-margin': `${contentOverflow.trackMarginPx}px` } as CSSProperties}
      onScroll={handleScroll}
      onPointerUp={onPointerUp}
    >
      <div ref={observedRef} className="result-content__inner">
        {children({ hasContent, hasThinking })}
      </div>
    </div>
  )
}

export interface ResultAppProps {
  bootstrap?: ResultSessionBootstrap | null
}

export function ResultApp({ bootstrap = null }: ResultAppProps = {}): JSX.Element {
  const sessionId = bootstrap?.sessionId.trim() ?? ''
  const warm =
    !bootstrap && window.location.search.includes('warm=1')
  if (warm) return <ResultWarmShell />
  if (!bootstrap || !sessionId) {
    return (
      <main className="result-window">
        <div className="result-error" role="alert">
          <CircleAlert size={20} />
          <div>
            <strong>结果会话无效</strong>
            <p>缺少有效的会话标识，无法显示结果窗口。</p>
          </div>
        </div>
      </main>
    )
  }
  return <ResultSessionApp sessionId={sessionId} bootstrap={bootstrap} />
}

/**
 * Hidden shell loaded at startup. It warms the result renderer, the Markdown
 * chunk and the WebView2/WKWebView process without creating a session or
 * touching IPC. The window stays invisible until a real result replaces it
 * with its own label and session.
 */
function ResultWarmShell(): JSX.Element {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void safeMarkdownLoader.preload().catch(() => undefined)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <main className="result-window" data-loading="true">
      <header className="result-header">
        <div className="result-heading">
          <span className="result-skeleton__line result-skeleton__line--short" />
        </div>
      </header>
      <div className="result-skeleton" aria-hidden="true">
        <div className="result-skeleton__title" />
        <div className="result-skeleton__line" />
        <div className="result-skeleton__line result-skeleton__line--short" />
        <div className="result-skeleton__line" />
      </div>
    </main>
  )
}

function ResultSessionApp({
  sessionId,
  bootstrap
}: {
  sessionId: string
  bootstrap: ResultSessionBootstrap
}): JSX.Element {
  const windowsRenderer = useMemo(() => isWindowsResultRenderer(), [])
  // Field-level subscriptions: content growth must not re-render chrome/footer.
  const status = useResultField((state) => state.status)
  const requestId = useResultField((state) => state.requestId)
  const actionId = useResultField((state) => state.actionId)
  const errorMessage = useResultField((state) => state.errorMessage)
  const generationNotice = useResultField((state) => state.generationNotice)
  const retryable = useResultField((state) => state.retryable)
  const preparationFailure = useResultField((state) => state.preparationFailure)
  const committedProviderId = useResultField((state) => state.providerId)
  const committedModelId = useResultField((state) => state.modelId)
  const [settings, setSettings] = useState<PublicSettings>(DEFAULT_PUBLIC_SETTINGS)
  // The initial value above is only a warm-theme placeholder. Applying it
  // before the real snapshot arrives would overwrite the theme seeded from
  // localStorage in main.tsx and reintroduce a first-frame flash.
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const settingsRevisionRef = useRef(0)

  useEffect(() => {
    if (!settingsLoaded) return
    applyTheme(settings.appearance.theme)
  }, [settings.appearance.theme, settingsLoaded])

  const [session, setSession] = useState<ResultSessionSnapshot | null>(null)
  const [pinned, setPinned] = useState(false)
  const [maximized, setMaximized] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  const [turns, setTurns] = useState<TranscriptTurn[]>([])
  const [translationTarget, setTranslationTarget] = useState<TranslationLanguage | null>(null)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [routeSwitching, setRouteSwitching] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [preparingRequestId, setPreparingRequestId] = useState<string | null>(null)
  const [commandMessage, setCommandMessage] = useState('')
  // Settings edits (provider/model/key) can fix a non-retryable failure such
  // as an authentication or configuration error, so the retry affordance is
  // re-enabled after the settings snapshot changes.
  const [settingsRevision, setSettingsRevision] = useState(0)
  const [errorSettingsRevision, setErrorSettingsRevision] = useState<number | null>(null)
  const previousStatusRef = useRef<ResultState['status'] | null>(null)
  const [copyComplete, setCopyComplete] = useState(false)
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null)
  const [editingSource, setEditingSource] = useState(false)
  const [sourceDraft, setSourceDraft] = useState('')
  const [sourceSaving, setSourceSaving] = useState(false)
  const [followUpQuestion, setFollowUpQuestion] = useState('')
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([])
  // Names are numbered for the life of the window and never reused, so a chip
  // removed in the middle does not make the next one look like a duplicate.
  const attachmentSeq = useRef(0)
  // Slots claimed by paste batches still being decoded. Without this, two
  // quick pastes both read the same `attachments.length` and can exceed the
  // cap or hand out the same display name twice (which broke the × button,
  // because removal matched by name).
  const attachmentReservations = useRef(0)
  const [followUpSubmitting, setFollowUpSubmitting] = useState(false)
  const [retracting, setRetracting] = useState(false)
  // A failed question lives only in `last_messages`; once it is withdrawn into
  // the composer, the native retry has no request left to replay and would
  // send the previous conversation instead. Hide that path until the edited
  // question is sent.
  const [questionRetracted, setQuestionRetracted] = useState(false)
  const [revealCommitted, setRevealCommitted] = useState(false)
  const [bootstrapMessage, setBootstrapMessage] = useState('')
  const [bootstrapRetrying, setBootstrapRetrying] = useState(false)
  // Token usage of the request that just completed. The hydrating snapshot is
  // taken while streaming, so this is filled by a post-completion refresh.
  const [requestUsage, setRequestUsage] = useState<RequestUsage | null>(null)
  const usageRefreshRequestId = useRef<string | null>(null)
  const terminalLogRequest = useRef<string | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const contentInnerRef = useRef<HTMLDivElement>(null)
  const modelSwitchRef = useRef<HTMLDivElement>(null)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const modelToggleRef = useRef<HTMLButtonElement>(null)
  const copyResetTimer = useRef<number | null>(null)
  const copiedTurnResetTimer = useRef<number | null>(null)
  const selectionFrame = useRef<number | null>(null)
  const retryInFlight = useRef(false)
  const followUpInFlight = useRef(false)
  const retractInFlight = useRef(false)
  const composerEpoch = useRef(0)
  const preparingRequestRef = useRef<string | null>(null)
  const pendingTranslation = useRef<{
    previous: TranslationLanguage | null
    previousRequestId: string | null
    requestId: string | null
  } | null>(null)
  const bootstrapRetryInFlight = useRef(false)
  const disposedRef = useRef(false)
  const followUpComposing = useRef(false)
  const followUpRef = useRef<HTMLTextAreaElement | null>(null)
  const askOriginalDefaulted = useRef(false)
  const pendingFollowUp = useRef<{
    question: string
    requestId: string | null
    /** Drafts cleared from the composer, kept so a failure restores them. */
    attachments: AttachmentDraft[]
  } | null>(null)
  const askStreamRenderRef = useRef<{
    requestId: string | null
    firstContentSeeded: boolean
  }>({ requestId: null, firstContentSeeded: false })

  const action = useMemo(
    () => settings?.actions.find((item) => item.id === (actionId ?? session?.actionId)),
    [session?.actionId, settings, actionId]
  )
  const isAsk = isAskAction(action?.kind)
  // Every AI result is a resumable session. Keep the follow-up control for
  // translate/explain/summary/custom actions too; only hide it while a new
  // response is actively streaming.
  const isAiAction = action !== undefined && isAiActionDefinition(action)
  const showFollowUp = isAiAction && status !== 'streaming'
  // Every AI result window keeps its composer on screen while an answer
  // streams: that is where the stop control lives, and hiding the field makes
  // the window feel dead. Ask and the other actions share this one bar.
  const composerVisible = isAiAction && (showFollowUp || status === 'streaming')
  const followUpDisabled =
    followUpSubmitting || preparingRequestId !== null || retrying || retracting ||
    status === 'streaming' ||
    (!isAsk && status !== 'completed') ||
    // A stopped stream is still a conversation: its partial answer was
    // committed natively, so the composer accepts the next question.
    (isAsk && status !== 'completed' && status !== 'idle' && status !== 'cancelled')
  // While a request is preparing or streaming, the composer's arrow becomes
  // the stop control in place (white square on red), the way web chat UIs do
  // it. This also covers the pre-start window where the old footer 停止
  // button did not exist yet.
  const requestInFlight =
    status === 'streaming' || followUpSubmitting || preparingRequestId !== null || retrying

  const defaultModelRoute = useMemo<ModelRoute | null>(() => {
    if (!action || !('providerId' in action) || !action.providerId || !action.modelId) return null
    return { providerId: action.providerId, modelId: action.modelId }
  }, [action])

  const effectiveModelRoute = committedProviderId && committedModelId
    ? { providerId: committedProviderId, modelId: committedModelId }
    : modelRouteFromSnapshot(session) ?? defaultModelRoute
  const hasTurns = turns.some((turn) => (
    turn.content.trim().length > 0 || (turn.attachments?.length ?? 0) > 0
  ))
  // The only editable question is the newest one; editing rewinds everything
  // after it at the native level.
  const lastUserIndex = turns.reduce(
    (last, turn, index) => (turn.role === 'user' ? index : last),
    -1
  )
  const modelGroups = useMemo(() => (
    settings?.providers
      .filter((provider) => provider.enabled !== false && provider.models.length > 0)
      .map((provider) => ({
        id: provider.id,
        name: provider.name,
        keyConfigured: provider.keyConfigured,
        choices: provider.models.map<ModelChoice>((model) => ({
          providerId: provider.id,
          modelId: model.id,
          providerName: provider.name,
          modelName: model.name,
          keyConfigured: provider.keyConfigured,
          value: modelRouteValue({ providerId: provider.id, modelId: model.id })
        }))
      })) ?? []
  ), [settings?.providers])
  const modelChoices = useMemo(
    () => modelGroups.flatMap((provider) => provider.choices),
    [modelGroups]
  )
  const selectedModel = useMemo(() => {
    if (!effectiveModelRoute) return null
    return modelChoices.find((choice) =>
      choice.providerId === effectiveModelRoute.providerId &&
      choice.modelId === effectiveModelRoute.modelId
    ) ?? null
  }, [effectiveModelRoute, modelChoices])
  const modelSummary = selectedModel
    ? `${selectedModel.providerName} · ${selectedModel.modelName}`
    : '未选择模型'
  // The ring's denominator belongs to the model the next question will use,
  // not to a global constant: providers on this machine have different windows.
  const contextWindowTokens = useMemo(() => {
    if (!effectiveModelRoute) return resolveContextWindow()
    const provider = settings?.providers.find(
      (candidate) => candidate.id === effectiveModelRoute.providerId
    )
    const model = provider?.models.find(
      (candidate) => candidate.id === effectiveModelRoute.modelId
    )
    return resolveContextWindow(model?.contextWindow)
  }, [effectiveModelRoute, settings?.providers])
  const modelSwitchDisabled =
    status === 'streaming' || routeSwitching || retrying || retracting ||
    preparingRequestId !== null || questionRetracted

  const trackAcceptedRequest = useCallback((acceptedRequestId: string | undefined): void => {
    if (!acceptedRequestId) return
    const latest = getActionEventSnapshot()
    const pendingId =
      latest.requestId === acceptedRequestId || latest.preparationFailure?.requestId === acceptedRequestId
        ? null : acceptedRequestId
    preparingRequestRef.current = pendingId
    setPreparingRequestId(pendingId)
  }, [])

  const rollbackFailedTranslation = useCallback((failure: ResultState['preparationFailure']): void => {
    const pending = pendingTranslation.current
    if (!failure || !pending || (pending.requestId && pending.requestId !== failure.requestId)) return
    setTranslationTarget(pending.previous)
    pendingTranslation.current = null
  }, [])

  const restorePendingAttachments = useCallback((pending: {
    attachments: AttachmentDraft[]
  }): void => {
    if (pending.attachments.length === 0) return
    // A failure can land after the user pasted new images; keep theirs.
    setAttachments((current) => (current.length > 0 ? current : pending.attachments))
  }, [])

  const reconcilePendingFollowUp = useCallback(
    (pending: {
      question: string
      requestId: string | null
      attachments: AttachmentDraft[]
    }): void => {
      const latest = getActionEventSnapshot()
      if (latest.preparationFailure && (!pending.requestId || latest.preparationFailure.requestId === pending.requestId)) {
        setFollowUpQuestion((current) => current || latest.preparationFailure?.question || pending.question)
        restorePendingAttachments(pending)
        pendingFollowUp.current = null
        return
      }
      if (pending.requestId && latest.requestId !== pending.requestId) return
      if (latest.status === 'completed') {
        pendingFollowUp.current = null
        setFollowUpQuestion((current) => current === pending.question ? '' : current)
      } else if (latest.status === 'error' || latest.status === 'cancelled') {
        setFollowUpQuestion((current) => current || pending.question)
        restorePendingAttachments(pending)
      }
    },
    [restorePendingAttachments]
  )

  const handleAskStream = useCallback(
    (
      streamStatus: ResultState['status'],
      content: string,
      scalarCount: number,
      transcript: TranscriptTurn[] | null,
      streamRequestId: string | null
    ): void => {
      if (streamStatus === 'streaming') {
        const isNewRequest = askStreamRenderRef.current.requestId !== streamRequestId
        if (isNewRequest) {
          askStreamRenderRef.current = {
            requestId: streamRequestId,
            firstContentSeeded: content.length > 0
          }
          setTurns((current) => reconcileTranscriptContent(
            transcript ?? current,
            content,
            true,
            streamRequestId,
            scalarCount
          ))
          return
        }
        if (content.length === 0 || askStreamRenderRef.current.firstContentSeeded) return
        askStreamRenderRef.current.firstContentSeeded = true
      } else {
        askStreamRenderRef.current = {
          requestId: streamRequestId,
          firstContentSeeded: false
        }
      }
      setTurns((current) => reconcileTranscriptContent(
        transcript ?? current,
        content,
        streamStatus === 'streaming',
        streamRequestId,
        scalarCount
      ))
    },
    []
  )

  const closeWindow = useCallback(async (): Promise<void> => {
    dismissNativeOverlays()
    await window.textLens.closeResult(sessionId)
  }, [sessionId])

  // The result window is a normal desktop window: it can be minimized and
  // maximized like any other, instead of forcing "always on top" as the only
  // way to keep it while working elsewhere.
  const minimizeWindow = useCallback(async (): Promise<void> => {
    try {
      await getCurrentWindow().minimize()
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法最小化结果窗口'))
    }
  }, [])

  const toggleMaximizeWindow = useCallback(async (): Promise<void> => {
    const current = getCurrentWindow()
    try {
      await current.toggleMaximize()
      setMaximized(await current.isMaximized())
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法切换最大化'))
    }
  }, [])

  // A restored or OS-maximized window must show the restore glyph, not the
  // maximize one. Older test harnesses expose only the drag APIs, so every
  // probe here is optional rather than required.
  useEffect(() => {
    const current = getCurrentWindow()
    if (typeof current.isMaximized !== 'function') return undefined
    let disposed = false
    const sync = (): void => {
      void current.isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value)
        })
        .catch(() => undefined)
    }
    sync()
    // Win+Up, Aero Snap and a double-click on the native frame maximize
    // without going through our button, so follow the window instead of
    // assuming our own clicks are the only way in.
    const unlisten = typeof current.onResized === 'function'
      ? current.onResized(sync)
      : Promise.resolve(() => undefined)
    return () => {
      disposed = true
      void unlisten.then((stop) => stop())
    }
  }, [])

  const cancel = useCallback(async (): Promise<void> => {
    setCommandMessage('')
    try {
      await window.textLens.cancelAction(sessionId)
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法取消当前操作'))
    }
  }, [sessionId])

  const retry = useCallback(async (options?: ActionRetryOptions): Promise<boolean> => {
    if (
      retryInFlight.current ||
      followUpInFlight.current ||
      preparingRequestRef.current ||
      questionRetracted
    ) return false
    retryInFlight.current = true
    setRetrying(true)
    setCommandMessage('')
    try {
      const result = await window.textLens.retryAction(sessionId, options)
      if (!result.accepted) {
        setCommandMessage(result.message)
        return false
      }
      trackAcceptedRequest(result.requestId)
      if (options?.targetLanguage && pendingTranslation.current) {
        pendingTranslation.current.requestId = result.requestId ?? null
        rollbackFailedTranslation(getActionEventSnapshot().preparationFailure)
      }
      if (pendingFollowUp.current) {
        pendingFollowUp.current.requestId = result.requestId ?? null
        reconcilePendingFollowUp(pendingFollowUp.current)
      }
      return true
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法重试当前操作'))
      return false
    } finally {
      retryInFlight.current = false
      setRetrying(false)
    }
  }, [questionRetracted, reconcilePendingFollowUp, rollbackFailedTranslation, sessionId, trackAcceptedRequest])

  const switchModel = useCallback(async (value: string): Promise<void> => {
    const next = modelChoices.find((choice) => choice.value === value)
    if (
      !next || routeSwitching || status === 'streaming' ||
      (effectiveModelRoute?.providerId === next.providerId &&
        effectiveModelRoute.modelId === next.modelId)
    ) return

    setRouteSwitching(true)
    await retry({ providerId: next.providerId, modelId: next.modelId })
    setRouteSwitching(false)
  }, [effectiveModelRoute, modelChoices, retry, routeSwitching, status])

  const chooseModel = useCallback((value: string): void => {
    setModelMenuOpen(false)
    window.requestAnimationFrame(() => modelToggleRef.current?.focus())
    void switchModel(value)
  }, [switchModel])

  const copy = useCallback(async (): Promise<void> => {
    flushPendingActionEvents('copy')
    const latest = getActionEventSnapshot()
    const completeTurns = reconcileTranscriptContent(
      latest.transcript ?? turns, latest.content, latest.status === 'streaming',
      latest.requestId, latest.contentScalarCount
    )
    // The icon sits under the answer: copy that answer, not the whole thread.
    const content = isAsk
      ? [...completeTurns].reverse().find(
          (turn) => turn.role === 'assistant' && turn.content.trim().length > 0
        )?.content ?? latest.content
      : latest.content
    if (!content) return
    setCommandMessage('')
    try {
      await window.textLens.copyText(content)
      setCopyComplete(true)
      if (copyResetTimer.current !== null) window.clearTimeout(copyResetTimer.current)
      copyResetTimer.current = window.setTimeout(() => {
        copyResetTimer.current = null
        setCopyComplete(false)
      }, 1_500)
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '复制失败'))
    }
  }, [isAsk, turns])

  const copyTurn = useCallback(async (turn: TranscriptTurn): Promise<void> => {
    flushPendingActionEvents('copy')
    const latest = getActionEventSnapshot()
    const completeTurns = reconcileTranscriptContent(
      latest.transcript ?? turns, latest.content, latest.status === 'streaming',
      latest.requestId, latest.contentScalarCount
    )
    // Older turns are already settled; the latest one may need the reconciled
    // transcript so a just-finished answer is copied in full.
    const content = completeTurns.find((candidate) => candidate.id === turn.id)?.content
      ?? turn.content
    if (!content.trim()) return
    setCommandMessage('')
    try {
      await window.textLens.copyText(content)
      setCopiedTurnId(turn.id)
      if (copiedTurnResetTimer.current !== null) {
        window.clearTimeout(copiedTurnResetTimer.current)
      }
      copiedTurnResetTimer.current = window.setTimeout(() => {
        copiedTurnResetTimer.current = null
        setCopiedTurnId(null)
      }, 1_500)
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '复制失败'))
    }
  }, [turns])

  const saveSourceEdit = useCallback(async (): Promise<void> => {
    if (!sourceDraft.trim()) {
      setCommandMessage('原文不能为空')
      return
    }
    const edit = window.textLens.editResultSource
    if (!edit) {
      setCommandMessage('当前版本不支持编辑原文')
      return
    }
    setSourceSaving(true)
    setCommandMessage('')
    try {
      const result = await edit(sessionId, sourceDraft)
      if (!result.accepted) {
        setCommandMessage(result.message)
        return
      }
      // The native session also replaced its source; mirror it locally so the
      // panel and the translation route do not keep showing the old text.
      setSession((current) => current
        ? { ...current, selection: { ...current.selection, text: sourceDraft } }
        : current)
      setEditingSource(false)
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法重新生成'))
    } finally {
      setSourceSaving(false)
    }
  }, [sessionId, sourceDraft])

  const addPastedImages = useCallback(async (files: File[]): Promise<void> => {
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) return
    const room = MAX_ATTACHMENTS - attachments.length - attachmentReservations.current
    if (room <= 0) {
      setCommandMessage(`最多附带 ${MAX_ATTACHMENTS} 张图片`)
      return
    }
    const batch = images.slice(0, room)
    attachmentReservations.current += batch.length
    const epoch = composerEpoch.current
    const prepared: AttachmentDraft[] = []
    try {
      for (const file of batch) {
        // Reserve the number before decoding so overlapping batches cannot
        // produce two `截图 N` chips.
        attachmentSeq.current += 1
        const draft = await prepareImageAttachment(file, `截图 ${attachmentSeq.current}`)
        if (draft) prepared.push(draft)
      }
    } finally {
      attachmentReservations.current -= batch.length
    }
    // A switch or a sent message invalidates the composer this paste started
    // in; a late decode must not leak an image into the next conversation.
    if (prepared.length > 0 && epoch === composerEpoch.current) {
      setAttachments((current) => [...current, ...prepared].slice(0, MAX_ATTACHMENTS))
    }
    const unreadable = batch.length - prepared.length
    if (images.length > room) {
      setCommandMessage(`最多附带 ${MAX_ATTACHMENTS} 张图片，多余的已忽略`)
    } else if (unreadable > 0) {
      setCommandMessage(`有 ${unreadable} 张图片无法读取`)
    }
  }, [attachments.length])

  const removeAttachment = useCallback((name: string): void => {
    setAttachments((current) => current.filter((draft) => draft.attachment.name !== name))
  }, [])

  // History switches conversations in this window: the native session is
  // rewritten in place, so there is no new window/reveal/focus to fail.
  //
  // Every in-place switch adopts the returned snapshot as a new page: the
  // event store, turns and composer all reset together. Carrying the previous
  // conversation's draft into the next one was a real footgun (the text looked
  // like it belonged to the loaded conversation and could be sent to it).
  const adoptConversationSnapshot = useCallback((
    snapshot: ResultSessionSnapshot,
    nextTurns: TranscriptTurn[]
  ): void => {
    composerEpoch.current += 1
    hydrateActionEventStore(snapshot)
    setSession(snapshot)
    setPinned(snapshot.pinned)
    setTurns(nextTurns)
    setRequestUsage(null)
    setCopyComplete(false)
    setCommandMessage('')
    setFollowUpQuestion('')
    setAttachments([])
    setQuestionRetracted(false)
    pendingFollowUp.current = null
    followUpInFlight.current = false
    setFollowUpSubmitting(false)
    askStreamRenderRef.current = {
      requestId: snapshot.requestId,
      firstContentSeeded: false
    }
  }, [])

  const conversationSwitchBlocked = useCallback((): boolean => {
    if (
      followUpInFlight.current ||
      retryInFlight.current ||
      retractInFlight.current ||
      preparingRequestRef.current !== null ||
      status === 'streaming'
    ) {
      setCommandMessage('正在生成回答，完成后再切换对话')
      return true
    }
    return false
  }, [status])

  const loadStoredConversation = useCallback(async (conversationId: string): Promise<void> => {
    if (!window.textLens.loadAskConversation) {
      throw new Error('当前版本不支持历史对话')
    }
    if (conversationSwitchBlocked()) return
    const snapshot = await window.textLens.loadAskConversation(sessionId, conversationId)
    adoptConversationSnapshot(snapshot, snapshot.transcript ?? [])
  }, [adoptConversationSnapshot, conversationSwitchBlocked, sessionId])

  const restoreArchivedConversation = useCallback(async (conversationId: string): Promise<void> => {
    if (!window.textLens.restoreArchivedAskConversation) {
      throw new Error('当前版本不支持恢复归档对话')
    }
    if (conversationSwitchBlocked()) return
    const snapshot = await window.textLens.restoreArchivedAskConversation(
      sessionId,
      conversationId
    )
    adoptConversationSnapshot(snapshot, snapshot.transcript ?? [])
  }, [adoptConversationSnapshot, conversationSwitchBlocked, sessionId])

  const startNewConversation = useCallback(async (): Promise<void> => {
    if (!window.textLens.resetAskConversation) {
      throw new Error('当前版本不支持新建对话')
    }
    if (conversationSwitchBlocked()) return
    const snapshot = await window.textLens.resetAskConversation(sessionId)
    adoptConversationSnapshot(snapshot, [])
  }, [adoptConversationSnapshot, conversationSwitchBlocked, sessionId])

  const exportStoredConversation = useCallback(async (conversationId: string): Promise<string> => {
    if (!window.textLens.exportAskConversation) {
      throw new Error('当前版本不支持导出')
    }
    return await window.textLens.exportAskConversation(conversationId)
  }, [])

  const exportAllStoredConversations = useCallback(async (): Promise<string> => {
    if (!window.textLens.exportAskConversations) {
      throw new Error('当前版本不支持导出')
    }
    return await window.textLens.exportAskConversations()
  }, [])

  const openStoredConversationArchive = useCallback(async (): Promise<void> => {
    if (!window.textLens.openAskArchive) {
      throw new Error('当前版本不支持打开归档')
    }
    await window.textLens.openAskArchive()
  }, [])

  // Withdrawing the last question works for a finished answer too: the
  // native side drops the last user/assistant pair (or the unanswered failed
  // question) and returns it here. The pencil under the message is the entry
  // point; retry stays available only while that question is still in context.
  const editLastQuestion = useCallback(async (): Promise<void> => {
    if (retractInFlight.current) return
    if (!window.textLens.retractAskQuestion) {
      setCommandMessage('当前版本不支持编辑问题')
      return
    }
    if (conversationSwitchBlocked()) return
    const wasError = status === 'error'
    const failure = errorMessage
    retractInFlight.current = true
    setRetracting(true)
    try {
      const result = await window.textLens.retractAskQuestion(sessionId)
      adoptConversationSnapshot(result.snapshot, result.snapshot.transcript ?? [])
      setFollowUpQuestion(result.question)
      attachmentSeq.current = Math.max(
        attachmentSeq.current,
        restoredAttachmentSequence(result.images)
      )
      setAttachments(result.images.map(draftFromAttachment))
      setQuestionRetracted(true)
      setCommandMessage(
        wasError && failure ? `未能生成结果：${failure}` : ''
      )
      window.requestAnimationFrame(() => followUpRef.current?.focus())
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法撤回问题'))
    } finally {
      retractInFlight.current = false
      setRetracting(false)
    }
  }, [adoptConversationSnapshot, conversationSwitchBlocked, errorMessage, sessionId, status])

  const submitFollowUp = useCallback(async (): Promise<void> => {
    const question = followUpQuestion.trim()
    // A stopped Ask stream is still continuable: the partial answer was
    // committed natively. Keep this gate in sync with `followUpDisabled`,
    // otherwise the input looks enabled but Enter silently does nothing.
    const canSubmit =
      isAsk
        ? status === 'completed' || status === 'idle' || status === 'cancelled'
        : status === 'completed'
    // An image-only question is a complete request.
    if ((!question && attachments.length === 0) || followUpInFlight.current || retryInFlight.current || preparingRequestRef.current || !canSubmit) return
    if (attachmentReservations.current > 0) {
      setCommandMessage('截图还在读取，请稍候再发送')
      return
    }
    followUpInFlight.current = true
    setCommandMessage('')
    setFollowUpSubmitting(true)
    try {
      if (!window.textLens.continueAction) {
        throw new Error('当前版本不支持继续提问')
      }
      const imageAttachments = attachments.map((draft) => draft.attachment)
      if (isAsk) {
        const turnId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `assistant-${Date.now()}`
        // Image-only sends keep an empty bubble body; the attachment names are
        // their own display field, exactly like the native transcript.
        const displayQuestion = question
        const attachmentNames = imageAttachments.map((image) => image.name)
        setTurns((current) => beginAssistantTurn(
          appendUserTurn(current, displayQuestion, attachmentNames),
          turnId,
          // Until the native `started` event arrives the store still holds the
          // previous answer; the placeholder must not render it under the new
          // question (that duplicate used to grow and then collapse the page).
          true
        ))
      }
      const result = await window.textLens.continueAction(sessionId, question, imageAttachments)
      if (!result.accepted) {
        setCommandMessage(result.message)
        if (isAsk) {
          setTurns((current) => (current.length < 2 ? current : current.slice(0, -2)))
        }
        return
      }
      const pending = {
        question,
        requestId: result.requestId ?? null,
        // Clearing the chips is only safe because these drafts survive here:
        // a preparation or network failure puts them back.
        attachments
      }
      pendingFollowUp.current = pending
      trackAcceptedRequest(result.requestId)
      setFollowUpQuestion('')
      setAttachments([])
      composerEpoch.current += 1
      setQuestionRetracted(false)
      reconcilePendingFollowUp(pending)
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法继续提问'))
      if (isAsk) {
        setTurns((current) => (current.length < 2 ? current : current.slice(0, -2)))
      }
    } finally {
      followUpInFlight.current = false
      setFollowUpSubmitting(false)
    }
  }, [attachments, followUpQuestion, followUpSubmitting, isAsk, preparingRequestId, reconcilePendingFollowUp, sessionId, status, trackAcceptedRequest])

  useEffect(() => {
    let disposed = false
    const startedAtRevision = settingsRevisionRef.current
    const unsubscribe = window.textLens.onSettingsChanged((next) => {
      settingsRevisionRef.current += 1
      setSettings(next)
      setSettingsLoaded(true)
      // Bumped separately from `settings` state so a failed request can tell
      // that something user-fixable changed even when the snapshot is equal.
      setSettingsRevision((current) => current + 1)
    })
    void window.textLens.getSettings().then((initial) => {
      if (!disposed && settingsRevisionRef.current === startedAtRevision) {
        setSettings(initial)
        setSettingsLoaded(true)
      }
    }).catch((error: unknown) => {
      if (!disposed) {
        setCommandMessage(getErrorMessage(error, '无法读取结果窗口设置'))
      }
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [sessionId])

  useEffect(() => {
    const previous = previousStatusRef.current
    previousStatusRef.current = status
    if (status === 'error') {
      if (previous !== 'error') setErrorSettingsRevision(settingsRevision)
      return
    }
    if (errorSettingsRevision !== null) setErrorSettingsRevision(null)
  }, [errorSettingsRevision, settingsRevision, status])

  const settingsChangedSinceError =
    status === 'error' &&
    errorSettingsRevision !== null &&
    settingsRevision > errorSettingsRevision

  const retryDisabled =
    retrying ||
    followUpSubmitting ||
    preparingRequestId !== null ||
    !requestId ||
    (!retryable && !settingsChangedSinceError)

  // The result window hydrates its snapshot while the request is still
  // streaming, so usage can only be fetched after the terminal event. Re-running
  // the ready handshake serves the same snapshot plus the usage the native side
  // stored at completion; the handshake re-acks the window, so live follow-up
  // events keep flowing afterwards.
  useEffect(() => {
    if (status !== 'completed' || !requestId || preparingRequestId !== null) return
    const alreadyKnown = session?.requestId === requestId ? session.usage : undefined
    if (alreadyKnown) {
      setRequestUsage((current) => (
        current?.requestId === requestId ? current : { requestId, usage: alreadyKnown }
      ))
      return
    }
    if (usageRefreshRequestId.current === requestId) return
    usageRefreshRequestId.current = requestId
    runDetached((async () => {
      // Let an in-flight initial handshake settle so `recover()` starts a new
      // one; reusing its promise would return a snapshot taken before completion.
      await new Promise<void>((resolve) => { window.setTimeout(resolve, 0) })
      // A retry/follow-up may have started in the meantime; never re-handshake a
      // live stream just to decorate a finished answer.
      const latest = getActionEventSnapshot()
      if (disposedRef.current || latest.status !== 'completed' || latest.requestId !== requestId) return
      const refreshed = await bootstrap.recover()
      if (disposedRef.current || !refreshed || !refreshed.usage) return
      if (refreshed.requestId !== requestId) return
      setRequestUsage({ requestId, usage: refreshed.usage })
    })(), { scope: 'result', operation: 'result-usage-refresh' })
  }, [bootstrap, preparingRequestId, requestId, session, status])

  // The audit log is written by the native ready handshake, and above we only
  // repeat that handshake for a completed answer (to read its usage). A failed
  // or cancelled request therefore never reached the log at all. Mirror the
  // handshake for those terminals so the audit trail keeps a row for them; the
  // native side claims the request id, so repeats stay idempotent.
  useEffect(() => {
    if (status !== 'error' && status !== 'cancelled') return
    if (!requestId || preparingRequestId !== null) return
    const key = `${status}:${requestId}`
    if (terminalLogRequest.current === key) return
    terminalLogRequest.current = key
    runDetached((async () => {
      await new Promise<void>((resolve) => { window.setTimeout(resolve, 0) })
      const latest = getActionEventSnapshot()
      if (disposedRef.current || latest.status !== status || latest.requestId !== requestId) return
      await bootstrap.recover()
    })(), { scope: 'result', operation: 'request-log-refresh' })
  }, [bootstrap, preparingRequestId, requestId, status])

  const visibleUsage =
    status === 'completed' && requestUsage?.requestId === requestId
      ? requestUsage.usage
      : null

  // Keep the last computed value while a request streams: the in-flight answer
  // is output, not input, and walking the growing transcript on every delta
  // would be wasted work. The value refreshes when the request settles.
  const contextSystemTokens = useMemo(() => {
    if (!isAsk) return 0
    const actionPrompt =
      action && 'prompt' in action && typeof action.prompt === 'string'
        ? action.prompt
        : ''
    const sourceText = session?.selection?.text ?? ''
    const seed = `${actionPrompt.replaceAll('{{text}}', sourceText)}\n${settings?.diagramPrompt ?? ''}`
    return estimateTokenCount(seed)
  }, [action, isAsk, session?.selection?.text, settings?.diagramPrompt])

  const contextUsageRef = useRef<ReturnType<typeof estimateContextUsage> | null>(null)
  const contextUsage = useMemo(() => {
    if (!isAsk) {
      contextUsageRef.current = null
      return null
    }
    if (status === 'streaming') return contextUsageRef.current
    const currentUsage = requestUsage?.requestId === requestId
      ? requestUsage.usage
      // A restored conversation carries the last completed request's usage
      // in its snapshot; it is the best exact anchor until a new turn finishes.
      : session?.usage
    const next = estimateContextUsage({
      usageInputTokens: currentUsage?.inputTokens,
      // The next prompt contains both the last input and the answer it
      // produced; total tokens is the exact completed-turn size.
      usageTotalTokens: currentUsage?.totalTokens,
      systemTokens: contextSystemTokens,
      turns,
      draft: followUpQuestion,
      draftAttachmentCount: attachments.length,
      questionRetracted
    })
    contextUsageRef.current = next
    return next
  }, [
    attachments.length,
    contextSystemTokens,
    followUpQuestion,
    isAsk,
    questionRetracted,
    requestId,
    requestUsage,
    session?.usage,
    status,
    turns
  ])

  const consumeBootstrap = useCallback(async (
    start: () => Promise<ResultSessionSnapshot | null>,
    isDisposed: () => boolean,
    forceReveal = false
  ): Promise<void> => {
    // Reveal and snapshot hydration are independent. Start both at once so
    // the window appears with its loading skeleton instead of waiting for the
    // ready handshake, settings and transcript reconciliation first.
    const revealPromise = bootstrap.reveal(async () => {
      // Native layout and the first hydrated React frame are independent.
      // Overlap them so showing the window adds no extra serial frame.
      await Promise.all([
        window.textLens.prepareResultReveal?.(sessionId),
        waitForResultRevealFrames()
      ])
      if (window.textLens.commitResultReveal) {
        await window.textLens.commitResultReveal(sessionId)
      }
    }, forceReveal).then(
      () => {
        // Flip the native reveal state as soon as the window is committed.
        // The snapshot can still be loading, and the skeleton should already
        // be visible under the themed surface.
        if (!isDisposed()) {
          flushPendingActionEvents('native-reveal')
          setRevealCommitted(true)
        }
        return true
      },
      () => {
        if (!isDisposed()) {
          const revealMessage = '结果窗口显示失败，请重试。'
          setCommandMessage(revealMessage)
          runDetached(window.textLens.failResultReveal?.(sessionId, revealMessage), {
            scope: 'result',
            operation: 'fail-result-reveal',
            onError: (error) => setCommandMessage(getErrorMessage(error, revealMessage))
          })
        }
        return false
      }
    )
    const snapshotPromise = Promise.resolve().then(() => start()).then(
      (snapshot) => {
        if (!isDisposed()) {
          if (snapshot) {
            // Hydrate as soon as the handshake resolves; the native reveal may
            // still be running its frame budget, and the skeleton is already
            // on screen.
            setSession(snapshot)
            setPinned(snapshot.pinned)
            setBootstrapMessage('')
          } else {
            setBootstrapMessage('无法连接结果会话，请重试。')
          }
        }
        return snapshot
      },
      () => {
        if (!isDisposed()) setBootstrapMessage('无法连接结果会话，请重试。')
        return null
      }
    )
    await Promise.allSettled([snapshotPromise, revealPromise])
    if (isDisposed()) return
  }, [bootstrap, sessionId])

  useEffect(() => {
    let disposed = false
    disposedRef.current = false
    runDetached(consumeBootstrap(bootstrap.start, () => disposed), {
      scope: 'result',
      operation: 'result-ready-consume'
    })
    return () => {
      disposed = true
      disposedRef.current = true
    }
  }, [bootstrap, consumeBootstrap])

  const retryBootstrap = useCallback((): void => {
    if (bootstrapRetryInFlight.current) return
    bootstrapRetryInFlight.current = true
    setBootstrapRetrying(true)
    runDetached(consumeBootstrap(bootstrap.retryStart, () => disposedRef.current, true).finally(() => {
      bootstrapRetryInFlight.current = false
      if (!disposedRef.current) setBootstrapRetrying(false)
    }), {
      scope: 'result',
      operation: 'result-ready-retry',
      onError: (error) => setCommandMessage(getErrorMessage(error, '无法连接结果会话，请重试。'))
    })
  }, [bootstrap, consumeBootstrap])

  useEffect(() => {
    const latest = getActionEventSnapshot()
    setTurns(reconcileTranscriptContent(
      latest.transcript ?? [], latest.content, latest.status === 'streaming',
      latest.requestId, latest.contentScalarCount
    ))
    askOriginalDefaulted.current = false
    pendingFollowUp.current = null
    pendingTranslation.current = null
    preparingRequestRef.current = null
    setPreparingRequestId(null)
  }, [sessionId])

  // The rich Markdown renderer is a separate chunk. Fetch it while the answer
  // is still streaming so the final commit does not pay an extra waterfall.
  useEffect(() => {
    if (!revealCommitted) return
    const timer = window.setTimeout(() => {
      void safeMarkdownLoader.preload().catch(() => undefined)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [revealCommitted])

  useEffect(() => {
    if (preparingRequestId === requestId || preparationFailure?.requestId === preparingRequestId) {
      preparingRequestRef.current = null
      setPreparingRequestId(null)
    }
  }, [preparingRequestId, preparationFailure, requestId])

  // An Ask window that is still waiting for its first question has no other
  // control to click, so it opens with the caret already in the input. This is
  // the floating orb's path: click the orb, type immediately.
  useEffect(() => {
    if (!isAsk || turns.length > 0 || followUpDisabled) return
    const element = followUpRef.current
    if (!element) return
    const frame = window.requestAnimationFrame(() => {
      followUpRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [isAsk, turns.length, followUpDisabled])

  // Grow the composer with its content up to a few lines, then scroll.
  // Suggestion chips and restored drafts both change the value without a
  // keystroke, so this follows the value rather than the input event.
  useEffect(() => {
    const element = followUpRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 132)}px`
  }, [isAsk, followUpQuestion, followUpDisabled])

  useEffect(() => {
    if (!preparationFailure) return
    setCommandMessage(preparationFailure.message)
    rollbackFailedTranslation(preparationFailure)
    const pending = pendingFollowUp.current
    const question = preparationFailure.question ?? pending?.question
    if (question) setFollowUpQuestion((current) => current || question)
    if (pending && (!pending.requestId || pending.requestId === preparationFailure.requestId)) {
      // The chips were cleared on acceptance; preparation can fail later
      // (caps, routing, keys), so give the images back too.
      restorePendingAttachments(pending)
      pendingFollowUp.current = null
    }
    if (isAsk) {
      const latest = getActionEventSnapshot()
      setTurns(reconcileTranscriptContent(
        latest.transcript ?? [], latest.content, latest.status === 'streaming',
        latest.requestId, latest.contentScalarCount
      ))
    }
  }, [isAsk, preparationFailure, restorePendingAttachments, rollbackFailedTranslation])

  useEffect(() => {
    if (!isAsk || askOriginalDefaulted.current) return
    askOriginalDefaulted.current = true
    setShowOriginal(true)
  }, [isAsk, sessionId])

  useEffect(() => {
    if (!requestId) return
    if (!getActionEventSnapshot().preparationFailure) setCommandMessage('')
    if (pendingTranslation.current && requestId !== pendingTranslation.current.previousRequestId) {
      pendingTranslation.current = null
    }
    setCopyComplete(false)
    if (!isAsk) setShowOriginal(false)
    if (copyResetTimer.current !== null) {
      window.clearTimeout(copyResetTimer.current)
      copyResetTimer.current = null
    }
  }, [isAsk, requestId])

  useEffect(() => {
    const pending = pendingFollowUp.current
    if (pending) reconcilePendingFollowUp(pending)
  }, [reconcilePendingFollowUp, requestId, status, preparationFailure])

  useEffect(() => {
    const onPageHide = (): void => {
      dismissNativeOverlays()
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      dismissNativeOverlays()
      if (copyResetTimer.current !== null) window.clearTimeout(copyResetTimer.current)
      if (selectionFrame.current !== null) window.cancelAnimationFrame(selectionFrame.current)
    }
  }, [])

  useEffect(() => {
    if (!modelMenuOpen) return
    const close = (restoreFocus: boolean): void => {
      setModelMenuOpen(false)
      if (restoreFocus) {
        window.requestAnimationFrame(() => modelToggleRef.current?.focus())
      }
    }
    const focusFrame = window.requestAnimationFrame(() => {
      const menu = modelMenuRef.current
      const target =
        menu?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]:not(:disabled)')
        ?? menu?.querySelector<HTMLButtonElement>('[role="option"]:not(:disabled)')
      target?.focus()
    })
    const enabledOptions = (): HTMLButtonElement[] => {
      const menu = modelMenuRef.current
      return menu
        ? Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)'))
        : []
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && modelSwitchRef.current?.contains(target)) return
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close(true)
        return
      }
      const options = enabledOptions()
      if (options.length === 0) return
      const index = options.indexOf(document.activeElement as HTMLButtonElement)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const next = index < 0
          ? (delta > 0 ? 0 : options.length - 1)
          : (index + delta + options.length) % options.length
        options[next]?.focus()
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        options[event.key === 'Home' ? 0 : options.length - 1]?.focus()
        return
      }
      if ((event.key === 'Enter' || event.key === ' ') && index >= 0) {
        event.preventDefault()
        options[index]?.click()
        return
      }
      if (event.key === 'Tab') close(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.cancelAnimationFrame(focusFrame)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [modelMenuOpen])

  useEffect(() => {
    if (modelMenuOpen && modelSwitchDisabled) setModelMenuOpen(false)
  }, [modelMenuOpen, modelSwitchDisabled])

  const keyboardState = useRef({ status, isAsk, hasTurns, cancel, closeWindow, retry, copy })
  keyboardState.current = { status, isAsk, hasTurns, cancel, closeWindow, retry, copy }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return
      if (isEditableTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      const current = keyboardState.current
      const key = event.key.toLowerCase()
      if (key === 'escape') {
        event.preventDefault()
        if (current.status === 'streaming') void current.cancel()
        else runDetached(current.closeWindow(), {
          scope: 'result',
          operation: 'close',
          onError: (error) => setCommandMessage(getErrorMessage(error, '无法关闭结果窗口'))
        })
        return
      }
      // Ask windows have no retry at all: the pencil re-sends after editing.
      if (key === 'r' && !current.isAsk && current.status !== 'streaming') {
        event.preventDefault()
        void current.retry()
        return
      }
      const latest = getActionEventSnapshot()
      const canCopy = latest.content.length > 0 || (current.isAsk && current.hasTurns)
      if (key === 'c' && canCopy && !window.getSelection()?.toString()) {
        event.preventDefault()
        void current.copy()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const translationTargetSessionRef = useRef<string | null>(null)

  useEffect(() => {
    if (action?.kind !== 'translate' || !session?.selection || !settingsLoaded) {
      translationTargetSessionRef.current = null
      setTranslationTarget(null)
      return
    }
    // Derive the default route once per session. Re-running on every settings
    // identity change would clobber the user's temporary target-language pick.
    if (translationTargetSessionRef.current === session.sessionId) return
    translationTargetSessionRef.current = session.sessionId
    const detected = detectTranslationLanguage(session.selection.text)
    setTranslationTarget(defaultTranslationTarget(detected, settings.translate))
  }, [action?.kind, session?.sessionId, settingsLoaded])

  const openExternal = useCallback(async (url: string): Promise<void> => {
    setCommandMessage('')
    try {
      await window.textLens.openExternal(url)
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法打开外部链接'))
    }
  }, [])

  const openSettings = async (): Promise<void> => {
    if (!window.textLens.openSettings) return
    setCommandMessage('')
    try {
      // Deliberately omit guidance so a hidden settings window resumes the
      // section and draft the user was already configuring.
      await window.textLens.openSettings()
    } catch (error) {
      setCommandMessage(getErrorMessage(error, '无法打开设置'))
    }
  }

  const togglePin = async (): Promise<void> => {
    const next = !pinned
    setCommandMessage('')
    setPinned(next)
    try {
      if (window.textLens.setResultPinned) {
        await window.textLens.setResultPinned(sessionId, next)
      }
    } catch (error) {
      setPinned(!next)
      setCommandMessage(getErrorMessage(error, '无法更改置顶状态'))
    }
  }

  const pointerEnter = (): void => {
    runDetached(window.textLens.setResultPointerInside?.(sessionId, true), {
      scope: 'result',
      operation: 'pointer-inside'
    })
  }

  const pointerLeave = (): void => {
    runDetached(window.textLens.setResultPointerInside?.(sessionId, false), {
      scope: 'result',
      operation: 'pointer-outside'
    })
  }

  const startWindowDrag = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || !event.isPrimary || isInteractiveElement(event.target)) return
    event.preventDefault()
    runDetached(getCurrentWindow().startDragging(), {
      scope: 'result',
      operation: 'start-dragging'
    })
  }

  /**
   * In-result clicks never reach the native outside-click dismiss path on
   * macOS (own-process events are filtered). Mirror external “click outside
   * toolbar → hide” on pointer-down; pointer-up may re-present if text is
   * still selected in the result body.
   */
  const dismissResultSelectionToolbar = useCallback((): void => {
    if (!window.textLens.hideResultSelection) return
    runDetached(window.textLens.hideResultSelection(sessionId), {
      scope: 'result',
      operation: 'hide-result-selection'
    })
  }, [sessionId])

  const handleResultPointerDown = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || !event.isPrimary) return
    dismissResultSelectionToolbar()
  }

  const showSelectionToolbar = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !event.isPrimary || isInteractiveElement(event.target)) return
    const cursor = { x: event.screenX, y: event.screenY }
    if (selectionFrame.current !== null) window.cancelAnimationFrame(selectionFrame.current)
    selectionFrame.current = window.requestAnimationFrame(() => {
      selectionFrame.current = null
      const text = selectedTextWithin(contentRef.current, window.getSelection())
      if (!text || countUnicodeScalars(text.trim()) < 2 || !window.textLens.showResultSelection) {
        // Click cleared the selection or landed outside selectable text —
        // ensure any result-sourced toolbar is gone (pointer-down may have
        // already done this; this covers edge cases / older backends).
        dismissResultSelectionToolbar()
        return
      }
      void window.textLens
        .showResultSelection(sessionId, text, cursor)
        .catch((error: unknown) => {
          setCommandMessage(getErrorMessage(error, '无法处理所选文字'))
        })
    })
  }

  const selection = session?.selection
  // Orb-opened Ask sessions carry an empty selection payload: there is no
  // source text to fold away, and the prompts must not promise context the
  // model was never given.
  const hasSourceText = (selection?.text.trim().length ?? 0) > 0
  // A restored history entry has no source window, so "paste back" would only
  // overwrite the clipboard and then fail. Keep the honest copy path instead.
  const translationRoute = useMemo(() => {
    if (action?.kind !== 'translate' || !selection || !settings) return null
    const detected = detectTranslationLanguage(selection.text)
    const defaultTarget = defaultTranslationTarget(detected, settings.translate)
    return { detected, target: translationTarget ?? defaultTarget }
  }, [action?.kind, selection, settings, translationTarget])
  const translationSwitching = status === 'streaming' || routeSwitching || retrying || followUpSubmitting || preparingRequestId !== null
  const changeTranslationTarget = (target: TranslationLanguage): void => {
    if (translationSwitching || retryInFlight.current || followUpInFlight.current || preparingRequestRef.current) return
    const previous = translationTarget
    pendingTranslation.current = { previous, previousRequestId: requestId, requestId: null }
    setRouteSwitching(true)
    setTranslationTarget(target)
    void retry({ targetLanguage: target }).then((accepted) => {
      if (!accepted) {
        setTranslationTarget(previous)
        pendingTranslation.current = null
      }
    }).finally(() => setRouteSwitching(false))
  }

  const style = {
    '--result-font-size': `${resultFontSize(settings)}px`
  } as CSSProperties

  const startWindowResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    direction: ResultResizeDirection
  ): void => {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    event.stopPropagation()
    runDetached(getCurrentWindow().startResizeDragging(direction), {
      scope: 'result',
      operation: 'start-resize-dragging'
    })
  }

  return (
    <main
      className={`result-window ${windowsRenderer ? 'result-window--windows' : ''}`}
      style={style}
      data-reveal-state={bootstrapMessage ? 'error' : revealCommitted ? 'visible' : 'preparing'}
      data-loading={!session && !bootstrapMessage ? 'true' : undefined}
      data-maximized={maximized ? 'true' : undefined}
      onPointerEnter={pointerEnter}
      onPointerLeave={pointerLeave}
      onPointerDown={handleResultPointerDown}
    >
      {windowsRenderer && RESULT_RESIZE_DIRECTIONS.map((direction) => (
        <div
          key={direction}
          className={`result-resize-handle result-resize-handle--${direction.toLowerCase()}`}
          data-no-drag
          data-resize-direction={direction}
          aria-hidden="true"
          onPointerDown={(event) => startWindowResize(event, direction)}
        />
      ))}
      <header
        className="result-header"
        onPointerDown={startWindowDrag}
        onDoubleClick={(event) => {
          if (isInteractiveElement(event.target)) return
          void toggleMaximizeWindow()
        }}
      >
        <div className="result-heading">
          <span className="result-heading__icon">
            <ActionIcon name={action?.icon ?? 'sparkles'} size={16} />
          </span>
          <div className="result-heading__line">
            <h1>{action?.name ?? 'AI 结果'}</h1>
            {translationRoute ? (
              <div className="translation-route" aria-label="翻译方向" data-no-drag>
                {windowsRenderer ? (
                  <>
                    <span className="translation-route__code">
                      {TRANSLATION_LANGUAGE_CODES[translationRoute.detected]}
                    </span>
                    <ArrowRight className="translation-route__arrow" size={10} />
                    <span
                      className="translation-route__target"
                      data-disabled={translationSwitching ? 'true' : undefined}
                    >
                      <span aria-hidden="true">
                        {TRANSLATION_LANGUAGE_CODES[translationRoute.target]}
                      </span>
                      <ChevronDown size={9} aria-hidden="true" />
                      <select
                        className="translation-route__native-select"
                        aria-label="翻译目标语言"
                        value={translationRoute.target}
                        disabled={translationSwitching}
                        onChange={(event) => changeTranslationTarget(
                          event.target.value as TranslationLanguage
                        )}
                      >
                        {TRANSLATION_LANGUAGES.map((code) => (
                          <option key={code} value={code}>
                            {TRANSLATION_LANGUAGE_CODES[code]}
                          </option>
                        ))}
                      </select>
                    </span>
                  </>
                ) : (
                  <>
                    <span>{TRANSLATION_LANGUAGE_CODES[translationRoute.detected]}</span>
                    <ArrowRight size={11} />
                    <select
                      aria-label="翻译目标语言"
                      value={translationRoute.target}
                      disabled={translationSwitching}
                      onChange={(event) => changeTranslationTarget(
                        event.target.value as TranslationLanguage
                      )}
                    >
                      {TRANSLATION_LANGUAGES.map((code) => (
                        <option key={code} value={code}>
                          {TRANSLATION_LANGUAGE_CODES[code]}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>
            ) : null}
            {effectiveModelRoute && modelChoices.length > 0 ? (
              <div
                ref={modelSwitchRef}
                className={`result-model-switch ${modelMenuOpen ? 'result-model-switch--open' : ''}`}
                title={modelSummary}
                data-no-drag
              >
                <button
                  ref={modelToggleRef}
                  className="result-model-switch__trigger"
                  type="button"
                  aria-label="切换模型"
                  aria-haspopup="listbox"
                  aria-expanded={modelMenuOpen}
                  aria-controls="result-model-menu"
                  disabled={modelSwitchDisabled}
                  onClick={() => setModelMenuOpen((current) => !current)}
                >
                  <span>{selectedModel?.modelName ?? '未选择模型'}</span>
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
                {modelMenuOpen && (
                  <div
                    ref={modelMenuRef}
                    id="result-model-menu"
                    className="result-model-menu"
                    role="listbox"
                    aria-label="可用模型"
                  >
                    {modelGroups.map((provider) => (
                      <div
                        key={provider.id}
                        className="result-model-menu__group"
                        role="group"
                        aria-label={provider.keyConfigured ? provider.name : `${provider.name}（未配置密钥）`}
                      >
                        <div className="result-model-menu__provider">
                          <span>{provider.name}</span>
                          {!provider.keyConfigured && <span>未配置密钥</span>}
                        </div>
                        <div className="result-model-menu__options">
                          {provider.choices.map((choice) => {
                            const selected = choice.value === modelRouteValue(effectiveModelRoute)
                            return (
                              <button
                                key={choice.value}
                                className={`result-model-menu__option ${selected ? 'is-selected' : ''}`}
                                type="button"
                                role="option"
                                aria-selected={selected}
                                tabIndex={selected ? 0 : -1}
                                disabled={!provider.keyConfigured || modelSwitchDisabled}
                                onClick={() => chooseModel(choice.value)}
                              >
                                <span>{choice.modelName}</span>
                                {selected && <Check size={13} aria-hidden="true" />}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <span className="result-model-summary" title={modelSummary}>{modelSummary}</span>
            )}
            {visibleUsage && (
              // The footer hides its children until hover, so the cost line
              // lives beside the model name where it is always readable.
              <span
                className="result-model-summary result-usage"
                data-testid="result-usage"
                title="服务商返回的本次请求 token 用量"
              >
                本次 {formatTokenCount(visibleUsage.totalTokens)} tokens
                {visibleUsage.inputTokens !== undefined && visibleUsage.outputTokens !== undefined
                  ? `（输入 ${formatTokenCount(visibleUsage.inputTokens)} · 输出 ${formatTokenCount(visibleUsage.outputTokens)}）`
                  : ''}
              </span>
            )}
          </div>
        </div>
        <div className="result-app-actions" data-no-drag>
          {isAsk && (
            <AskHistoryMenu
              onOpenConversation={loadStoredConversation}
              onRestoreArchivedConversation={restoreArchivedConversation}
              onNewConversation={startNewConversation}
              onExportConversation={exportStoredConversation}
              onExportAll={exportAllStoredConversations}
              onOpenArchive={openStoredConversationArchive}
            />
          )}
          {window.textLens.openSettings && (
            <button
              className="icon-button result-settings"
              type="button"
              aria-label="打开设置"
              title="打开设置"
              onClick={() => void openSettings()}
            >
              <Settings2 size={15} aria-hidden="true" />
            </button>
          )}
          <button className={`icon-button result-pin ${pinned ? 'result-pin--active' : ''}`} type="button"
            aria-label={pinned ? '取消置顶' : '置顶结果窗口'} aria-pressed={pinned}
            title={pinned ? '取消置顶' : '置顶'} onClick={() => void togglePin()}>
            <Pin size={16} className={pinned ? 'result-pin__icon--active' : ''} />
          </button>
        </div>
        <div className="result-window-actions" data-no-drag>
          <span className="result-window-divider" aria-hidden="true" />
          <button
            className="icon-button result-minimize"
            type="button"
            aria-label="最小化结果窗口"
            title="最小化"
            onClick={() => void minimizeWindow()}
          >
            <Minus size={15} aria-hidden="true" />
          </button>
          <button
            className="icon-button result-maximize"
            type="button"
            aria-label={maximized ? '还原结果窗口' : '最大化结果窗口'}
            title={maximized ? '还原' : '最大化'}
            onClick={() => void toggleMaximizeWindow()}
          >
            {maximized ? <Copy size={13} aria-hidden="true" /> : <Square size={13} aria-hidden="true" />}
          </button>
          <button className="icon-button result-close" type="button" aria-label="关闭结果窗口"
            title="关闭" onClick={() => runDetached(closeWindow(), {
              scope: 'result',
              operation: 'close',
              onError: (error) => setCommandMessage(getErrorMessage(error, '无法关闭结果窗口'))
            })}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {!session && !bootstrapMessage && (
        <div className="result-skeleton" role="status" aria-busy="true" aria-label="正在载入结果">
          <div className="result-skeleton__title" />
          <div className="result-skeleton__line" />
          <div className="result-skeleton__line result-skeleton__line--short" />
          <div className="result-skeleton__line" />
          <div className="result-skeleton__line result-skeleton__line--mid" />
          <div className="result-skeleton__composer" />
        </div>
      )}

      <ResultContentFrame
        scrollRef={contentRef}
        observedRef={contentInnerRef}
        resetKey={requestId}
        hasConversationTurns={turns.length > 0}
        onPointerUp={showSelectionToolbar}
      >
        {({ hasContent, hasThinking }) => (
          <>
          {selection && hasSourceText && (
            <section className="result-original">
              <button type="button" onClick={() => setShowOriginal((current) => !current)} aria-expanded={showOriginal}>
                <span>{showOriginal ? '隐藏原文' : '显示原文'}</span>
                <ChevronDown size={14} className={showOriginal ? 'is-expanded' : ''} />
              </button>
              {!isAsk && !editingSource && (
                <button
                  className="result-original__edit"
                  type="button"
                  aria-label="编辑原文"
                  title="编辑原文并重新生成"
                  disabled={sourceSaving || status === 'streaming' || requestInFlight}
                  onClick={() => {
                    setSourceDraft(selection.text)
                    setShowOriginal(true)
                    setEditingSource(true)
                  }}
                >
                  <Pencil size={13} aria-hidden="true" />
                </button>
              )}
              {showOriginal && (
                editingSource ? (
                  <div className="result-source-editor">
                    <textarea
                      className="result-source-editor__input"
                      aria-label="编辑原文"
                      value={sourceDraft}
                      maxLength={20_000}
                      rows={4}
                      onChange={(event) => setSourceDraft(event.target.value)}
                    />
                    <div className="result-source-editor__actions">
                      <button
                        className="result-source-editor__save"
                        type="button"
                        disabled={sourceSaving || !sourceDraft.trim()}
                        onClick={() => void saveSourceEdit()}
                      >
                        {sourceSaving ? '重新生成中…' : '重新生成'}
                      </button>
                      <button
                        className="result-source-editor__cancel"
                        type="button"
                        disabled={sourceSaving}
                        onClick={() => setEditingSource(false)}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="result-original__content">{selection.text}</div>
                )
              )}
            </section>
          )}

          {isAsk ? (
            <>
              <AskStreamBridge enabled={isAsk} onStream={handleAskStream} />
              {turns.length === 0 && status !== 'streaming' && status !== 'error' && (
                hasSourceText ? (
                  <div className="result-placeholder">
                    <span>已载入选中文本。请在下方输入问题。</span>
                  </div>
                ) : (
                  <div className="ask-welcome">
                    <div className="ask-welcome__title">有什么可以帮你的？</div>
                    <p className="ask-welcome__hint">
                      直接输入问题，回车发送。也可先试试这些：
                    </p>
                    <div className="ask-welcome__examples">
                      {ASK_EXAMPLE_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          className="ask-welcome__example"
                          onClick={() => {
                            setFollowUpQuestion(prompt)
                            followUpRef.current?.focus()
                          }}
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                )
              )}
              <div className="ask-thread">
              {turns.map((turn, index) => {
                const isLatestAssistant =
                  turn.role === 'assistant' && index === turns.length - 1
                // Only the newest question can be edited: the native side
                // rewinds the conversation to just before it.
                const canEditQuestion =
                  isAsk &&
                  turn.role === 'user' &&
                  index === lastUserIndex &&
                  !retrying &&
                  !retracting &&
                  !followUpSubmitting &&
                  preparingRequestId === null &&
                  // A preparation failure restores its question into the
                  // composer; editing the previous exchange would discard that
                  // draft. Treat any composer content as a pending question.
                  followUpQuestion.trim().length === 0 &&
                  attachments.length === 0 &&
                  (status === 'completed' || status === 'cancelled' || status === 'error')
                return (
                  <div
                    key={turn.id}
                    className={`result-turn result-turn--${turn.role}`}
                    data-role={turn.role}
                  >
                    {turn.role === 'user' ? (
                      <>
                        <div className="result-turn__bubble">
                          <div className="result-turn__content">
                            {turn.content}
                            {turn.attachments && turn.attachments.length > 0 && (
                              <div className="result-turn__attachments">
                                {turn.attachments.join('、')}
                              </div>
                            )}
                          </div>
                        </div>
                        {canEditQuestion && (
                          <div className="result-turn__actions">
                            <button
                              className="result-turn__edit"
                              type="button"
                              aria-label="编辑这条问题"
                              title="编辑这条问题"
                              onClick={() => void editLastQuestion()}
                            >
                              <Pencil size={13} aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        {/* CoT attaches to the latest assistant bubble (Cherry-style). */}
                        {isLatestAssistant && <ThinkingPanel />}
                        {turn.awaitingStart ? (
                          <div className="result-turn__waiting">
                            <LoaderCircle className="result-spin" size={16} />
                            <span>正在等待模型响应…</span>
                          </div>
                        ) : turn.content || (isLatestAssistant && turn.streaming) ? (
                          <article className="markdown-body result-turn__content">
                            {isLatestAssistant && turn.streaming ? (
                              <LiveAssistantTurnOutput
                                requestKey={`${sessionId}:${turn.id}`}
                                revealCommitted={revealCommitted}
                                onOpenExternal={openExternal}
                              />
                            ) : (
                              <AssistantTurnOutput
                                requestKey={`${sessionId}:${turn.id}`}
                                streaming={turn.streaming}
                                content={turn.content}
                                scalarCount={turn.scalarCount}
                                revealCommitted={revealCommitted}
                                onOpenExternal={openExternal}
                              />
                            )}
                          </article>
                        ) : null}
                        {!turn.streaming && turn.content.trim().length > 0 && (
                          <div className="result-turn__actions result-turn__actions--assistant">
                            <button
                              className="result-turn__edit"
                              type="button"
                              aria-label="复制"
                              title="复制这条回答"
                              onClick={() => void copyTurn(turn)}
                            >
                              {copiedTurnId === turn.id ? (
                                <Check size={14} aria-hidden="true" />
                              ) : (
                                <Copy size={14} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
              </div>
            </>
          ) : (
            <>
              <ThinkingPanel />
              <ResultStreamBody
                revealCommitted={revealCommitted}
                onOpenExternal={openExternal}
              />
              {!hasContent && status !== 'error' && !hasThinking ? (
                <div
                  className={`result-placeholder ${
                    status === 'streaming' ? 'result-placeholder--waiting' : ''
                  }`}
                >
                  {status === 'streaming' ? (
                    <>
                      <span className="result-waiting-dots" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                      </span>
                      <span className="result-placeholder__label">正在等待模型响应…</span>
                    </>
                  ) : (
                    <span className="result-placeholder__label">正在准备结果…</span>
                  )}
                </div>
              ) : null}
            </>
          )}

          {status === 'error' && <div className="result-error" role="alert"><CircleAlert size={20} /><div>
            <strong>未能生成结果</strong><p>{errorMessage}</p></div>
            {isAsk && (
              <button
                className="result-error__retry"
                type="button"
                disabled={retryDisabled}
                onClick={() => void retry()}
              >
                {retrying ? '重试中…' : '重试'}
              </button>
            )}
          </div>}
          {generationNotice && (
            <div className="result-inline-notice" role="status">{generationNotice}</div>
          )}
          {status === 'cancelled' && <div className="result-inline-notice" role="status">本次生成已停止。已生成的内容仍可复制，也可以继续提问。</div>}
          {!isAsk && status !== 'streaming' && (hasContent || status === 'error') && (
            <div className="result-turn__actions result-turn__actions--assistant">
              {hasContent && (
                <button
                  className="result-turn__edit"
                  type="button"
                  aria-label={copyComplete ? '已复制' : '复制'}
                  title="复制结果到剪贴板"
                  onClick={() => void copy()}
                >
                  {copyComplete ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                </button>
              )}
              {status === 'error' && (
                <button
                  className="result-turn__edit"
                  type="button"
                  aria-label="重试"
                  title={settingsChangedSinceError ? '设置已更改，可重新发起' : '重新发送上一次请求'}
                  disabled={retryDisabled}
                  onClick={() => void retry()}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          </>
        )}
      </ResultContentFrame>

      <AnswerOutline
        scrollRef={contentRef}
        enabled={status === 'completed'}
        contentKey={requestId ?? ''}
      />

      <AnswerSearch
        scrollRef={contentRef}
        enabled={status === 'completed'}
        contentKey={requestId ?? ''}
      />

      {bootstrapMessage && (
        <div className="result-command-error" role="alert">
          <span>{bootstrapMessage}</span>
          <button type="button" disabled={bootstrapRetrying} onClick={retryBootstrap}>
            重新连接结果会话
          </button>
        </div>
      )}
      {commandMessage && <div className="result-command-error" role="alert">{commandMessage}</div>}

      <footer
        className={`result-footer ${isAiAction ? 'result-footer--ai' : ''} ${
          composerVisible ? '' : 'result-footer--actions-only'
        }`}
      >
        <div className="result-footer-row">
          {composerVisible && (
            // Every AI result window shares one footer: a composer with a send
            // button, then the same icon+label actions in the same order.
            <div
              className={`result-composer ${attachments.length > 0 ? 'result-composer--attached' : ''}`}
              data-disabled={followUpDisabled || undefined}
            >
              {attachments.length > 0 && (
                <div className="result-composer__attachments" aria-label="已附带的截图">
                  {attachments.map((draft) => (
                    <span
                      className="result-attachment"
                      key={draft.attachment.name}
                      title={describeAttachment(draft)}
                    >
                      {draft.attachment.name}
                      <button
                        className="result-attachment__remove"
                        type="button"
                        aria-label={`移除 ${draft.attachment.name}`}
                        onClick={() => removeAttachment(draft.attachment.name)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="result-composer__row">
              {isAsk && contextUsage && (
                <ContextRing
                  usedTokens={contextUsage.tokens}
                  limitTokens={contextWindowTokens}
                  source={contextUsage.source}
                />
              )}
              <textarea
                aria-label="继续提问"
                ref={followUpRef}
                className="result-composer__input"
                placeholder={
                  isAsk
                    ? hasSourceText
                      ? '基于选中文本提问… 可粘贴截图'
                      : '问点什么… 可粘贴截图'
                    : '继续提问… 可粘贴截图'
                }
                title="Enter 发送，Shift+Enter 换行"
                rows={1}
                maxLength={20_000}
                value={followUpQuestion}
                disabled={followUpDisabled}
                onChange={(event) => setFollowUpQuestion(event.target.value)}
                onPaste={(event) => {
                  // A pasted screenshot becomes an attachment; ordinary text
                  // paste keeps working untouched.
                  const files = Array.from(event.clipboardData?.files ?? [])
                  if (!files.some((file) => file.type.startsWith('image/'))) return
                  event.preventDefault()
                  // A rejected decode batch must not surface as an unhandled
                  // rejection with no feedback.
                  void addPastedImages(files).catch((error) => {
                    setCommandMessage(getErrorMessage(error, '无法读取粘贴的图片'))
                  })
                }}
                onCompositionStart={() => { followUpComposing.current = true }}
                onCompositionEnd={() => { followUpComposing.current = false }}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    !followUpComposing.current
                  ) {
                    event.preventDefault()
                    void submitFollowUp()
                  }
                }}
              />
              {requestInFlight ? (
                <button
                  className="result-composer__send result-composer__send--stop"
                  type="button"
                  aria-label="停止生成"
                  title="停止生成"
                  onClick={() => void cancel()}
                >
                  <Square size={12} fill="currentColor" aria-hidden="true" />
                </button>
              ) : (
                <button
                  className="result-composer__send"
                  type="button"
                  aria-label="发送问题"
                  title={
                    followUpQuestion.trim() || attachments.length > 0
                      ? '发送（Enter）'
                      : '先输入问题或粘贴截图'
                  }
                  disabled={(!followUpQuestion.trim() && attachments.length === 0) || followUpDisabled}
                  onClick={() => void submitFollowUp()}
                >
                  <ArrowUp size={15} />
                </button>
              )}
              </div>
            </div>
          )}
        </div>
      </footer>
    </main>
  )
}
