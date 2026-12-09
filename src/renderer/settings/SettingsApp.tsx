import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  Download,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  GripVertical,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'

import {
  APP_NAME,
  DEFAULT_DIAGRAM_PROMPT,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_SEARCH_ENGINE_ID,
  DIAGRAM_PROMPT_LIMIT,
  MAX_ENABLED_ACTIONS,
  PROVIDER_PROTOCOLS,
  RESULT_FONT_SIZE_MAX,
  RESULT_FONT_SIZE_MIN,
  THEME_OPTIONS,
  TRANSLATION_LANGUAGES,
  TRANSLATION_LANGUAGE_NAMES,
  actionDefinitionSchema,
  defaultThinkingLevel,
  inferThinkingLevels,
  inferredThinkingCapability,
  isAiActionDefinition,
  providerProtocolOption,
  searchEngineDisplayName,
  type AccessibilityStatus,
  type ActionDefinition,
  type PublicProviderSettings,
  type PublicSettings,
  type ProviderModel,
  type ProviderProtocol,
  type ResultHistoryEntry,
  type SettingsGuidance,
  type SupportedLocale,
  type TranslationLanguage
} from '../../shared'
import type { ProviderPreset } from '../../shared/providers'
import { ActionIcon } from '../components/ActionIcon'
import { Dialog } from '../components/Dialog'
import { runDetached } from '../lib/asyncEffects'
import { getErrorMessage } from '../lib/errors'
import { applyTheme } from '../lib/theme'
import { CustomActionDialog, type ActionEditorValue } from './CustomActionDialog'
import { ProviderPresetDialog } from './ProviderPresetDialog'
import { BallPanel } from './BallPanel'
import { RequestLogPanel } from './RequestLogPanel'
import { mergeProviderModelsOnPick } from './providerModels'
import {
  actionsBoundToModel,
  actionsUsingProvider,
  buildSettingsUpdate,
  moveActionToZone,
  removeProviderModelFromSettings,
  removeProviderFromSettings,
  sortAndNumberActions,
  type SettingsFieldError
} from './settingsForm'
import {
  formatKeyboardEventToTauriShortcut,
  SUGGESTED_CAPTURE_SHORTCUT
} from './shortcutCapture'
import {
  settingsGuidanceInbox,
  type SettingsGuidanceLease
} from './settingsGuidanceInbox'

type Operation = string | null
type Banner = { kind: 'success' | 'error'; text: string } | null
type ModelPickerState = {
  providerId: string
  providerName: string
  previous: ProviderModel[]
  remoteModels: ProviderModel[]
  checkedIds: Set<string>
}
type SettingsSectionId =
  | 'general'
  | 'permissions'
  | 'appearance'
  | 'ball'
  | 'providers'
  | 'actions'
  | 'diagram'
  | 'history'
  | 'requests'
  | 'language'
  | 'capture'

const SETTINGS_SECTIONS: ReadonlyArray<{
  id: SettingsSectionId
  label: string
  blurb: string
}> = [
  {
    id: 'general',
    label: '常规',
    blurb: '开关助手、选择划词或快捷键触发，并决定结果窗口的关闭方式。'
  },
  {
    id: 'permissions',
    label: '权限与诊断',
    blurb: '查看辅助功能授权状态，并检查全局快捷键是否可用。'
  },
  {
    id: 'appearance',
    label: '外观',
    blurb: '主题、工具栏显示方式，以及结果窗口的字号与透明度。'
  },
  {
    id: 'ball',
    label: '悬浮球',
    blurb: '大小、显隐、全屏时是否隐藏，以及它打开的 AI 动作。'
  },
  {
    id: 'providers',
    label: 'AI 服务商',
    blurb: '按顺序：填写 API → 测试连接 → 获取模型 → 保存设置。'
  },
  {
    id: 'actions',
    label: '工具栏动作',
    blurb: '决定工具栏显示哪些功能，可拖拽排序；启用的会出现在划词工具栏。'
  },
  {
    id: 'diagram',
    label: '图示规则',
    blurb: '控制「解释」和「问AI」是否自动插入 SVG 图示，以及绘图的规范；留空即关闭。'
  },
  {
    id: 'history',
    label: '历史记录',
    blurb: '本机保存的最近 200 条 AI 结果，可搜索、复制或删除。'
  },
  {
    id: 'requests',
    label: '请求日志',
    blurb: '每次请求的时间、动作、模型与 token 用量，只存在本机。'
  },
  {
    id: 'language',
    label: '语言与翻译',
    blurb: '设置 AI 回复语言，以及默认翻译方向与反向翻译。'
  },
  {
    id: 'capture',
    label: '捕获与过滤',
    blurb: '为个别程序选择抓取方式，并限制划词助手在哪些应用中生效。'
  }
]

/**
 * Words users search for that the section labels do not contain. Searching
 * "翻译方向" or "API Key" had no home before: both live under a section whose
 * name shares none of those characters.
 */
const SECTION_SEARCH_KEYWORDS: Readonly<Record<SettingsSectionId, string[]>> = {
  general: ['启动', '关闭', '托盘', '自动启动', '登入', '划词开关', '跟随鼠标', '置顶', '透明'],
  permissions: ['辅助功能', '授权', '快捷键', '检测', '诊断', '权限'],
  appearance: ['主题', '字号', '字体', '大小', '透明度', '颜色', '暗色', '亮色'],
  ball: ['悬浮球', '小球', '圆形按钮', '球', '尺寸', '全屏', '隐藏'],
  providers: ['api key', '密钥', '服务商', '模型', 'base url', '接口', '连接测试', 'deepseek', 'openai'],
  actions: ['动作', '工具条', '工具栏', '提示词', 'prompt', '问ai', '翻译', '总结', '解释', '润色', '顺序'],
  diagram: ['图示', '画图', '配图', 'svg', 'diagram', '流程图', '示意', 'prompt', '提示词'],
  history: ['历史', '记录', '复制', '删除', '搜索', '结果'],
  requests: ['请求', '日志', 'token', '用量', '失败', '审计'],
  language: ['语言', '翻译方向', '反向翻译', '中英', 'locale'],
  capture: ['捕获', '过滤', '黑名单', '白名单', '应用', 'pdf', 'ctrl+c', '选区']
}

const SETTINGS_ACTIVE_SECTION_STORAGE_KEY = 'textlens.settings.active-section'

const LEGACY_SECTION_ALIASES: Readonly<Record<string, SettingsSectionId>> = {
  result: 'appearance',
  filter: 'capture'
}

function restoredSettingsSection(): SettingsSectionId {
  try {
    const value = window.sessionStorage.getItem(SETTINGS_ACTIVE_SECTION_STORAGE_KEY)
    const migrated = value ? LEGACY_SECTION_ALIASES[value] ?? value : null
    return SETTINGS_SECTIONS.some((section) => section.id === migrated)
      ? migrated as SettingsSectionId
      : 'general'
  } catch {
    return 'general'
  }
}

function handleRadioGroupKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
  const { key } = event
  if (
    key !== 'ArrowRight' && key !== 'ArrowDown' &&
    key !== 'ArrowLeft' && key !== 'ArrowUp' &&
    key !== 'Home' && key !== 'End'
  ) return
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')
  )
  if (buttons.length === 0) return
  event.preventDefault()
  const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const nextIndex = key === 'Home'
    ? 0
    : key === 'End'
      ? buttons.length - 1
      : activeIndex < 0
        ? 0
        : (activeIndex + (key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1) + buttons.length) %
          buttons.length
  const next = buttons[nextIndex]
  next?.focus()
  next?.click()
}

const ACTION_KIND_NAMES: Readonly<Record<ActionDefinition['kind'], string>> = {
  copy: '复制',
  search: '搜索',
  translate: '翻译',
  summary: '总结',
  explain: '解释',
  refine: '润色',
  ask: '问AI',
  custom: '自定义 AI'
}

const ACTION_ZONE_IDS = {
  enabled: 'action-zone-enabled',
  disabled: 'action-zone-disabled'
} as const

function actionZoneId(enabled: boolean): string {
  return enabled ? ACTION_ZONE_IDS.enabled : ACTION_ZONE_IDS.disabled
}

function createId(prefix: string): string {
  if (typeof crypto.randomUUID === 'function') return `${prefix}-${crypto.randomUUID()}`
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** Stored timestamps are UTC; show them in the user's local zone. */
function formatHistoryTimestamp(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${
    pad(parsed.getHours())}:${pad(parsed.getMinutes())}`
}

/**
 * First readable line of an answer, used as the collapsed summary. Markdown
 * scaffolding (fences, headings, table rules, quotes) carries no meaning here.
 */
function historySummary(content: string): string {
  const line = content.split(/\r?\n/u).find((candidate) => {
    const trimmed = candidate.trim()
    return trimmed.length > 0 &&
      !trimmed.startsWith('```') &&
      !trimmed.startsWith('~~~') &&
      !/^#{1,6}\s/u.test(trimmed) &&
      !/^\|?[\s:|-]+$/u.test(trimmed) &&
      !trimmed.startsWith('>')
  })
  const cleaned = line
    ?.trim()
    .replace(/^#{1,6}\s+/u, '')
    .replace(/^\|\s*/u, '')
    .replace(/\s*\|$/u, '')
  return cleaned || '（空结果）'
}

function matchesHistoryQuery(entry: ResultHistoryEntry, query: string): boolean {
  const action = entry.actionName.toLocaleLowerCase()
  const content = entry.content.toLocaleLowerCase()
  const source = entry.sourceText.toLocaleLowerCase()
  return action.includes(query) || content.includes(query) || source.includes(query)
}


function normalizePublicSettings(settings: PublicSettings): PublicSettings {
  return { ...settings, actions: sortAndNumberActions(settings.actions) }
}

function normalizedModels(models: readonly ProviderModel[]): ProviderModel[] {
  const seen = new Set<string>()
  return models.flatMap((model) => {
    const id = model.id.trim()
    if (!id || seen.has(id)) return []
    seen.add(id)
    return [{
      id,
      name: model.name.trim() || id,
      thinkingLevels: model.thinkingLevels ?? [],
      thinkingCapability: model.thinkingCapability,
      thinkingEnabled: model.thinkingEnabled,
      thinkingDefault: model.thinkingDefault,
      contextWindow: model.contextWindow
    }]
  })
}

function providerProtocol(provider: Pick<PublicProviderSettings, 'protocol'>): ProviderProtocol {
  return provider.protocol ?? 'openAiChat'
}

function reseedModelThinking(
  model: ProviderModel,
  protocol: ProviderProtocol,
  baseUrl: string
): ProviderModel {
  // Wire capabilities belong to the selected protocol and endpoint.
  const levels = inferThinkingLevels(model.id, protocol, baseUrl)
  return {
    ...model,
    thinkingEnabled: model.thinkingEnabled ?? true,
    thinkingLevels: levels,
    thinkingCapability: inferredThinkingCapability(model.id, protocol, baseUrl) ?? undefined,
    thinkingDefault: defaultThinkingLevel(levels)
  }
}

function usesPlainHttp(value: string): boolean {
  try {
    return new URL(value.trim()).protocol === 'http:'
  } catch {
    return /^http:/iu.test(value.trim())
  }
}

function accessibilityPresentation(status: AccessibilityStatus | null): {
  heading: string
  description: string
  state: string
  detail: string
  button: string
} {
  const available = status?.available ?? status?.trusted ?? false
  const monitorError = status?.diagnostics?.selectionMonitorError
  if (status?.platform === 'windows') {
    return {
      heading: 'Windows 选区访问',
      description: '优先通过 Windows UI Automation、Legacy UIA 与 MSAA 读取选区；不会改动系统剪贴板，也不需要单独授权。',
      state: available ? '选区访问可用' : '选区访问不可用',
      detail: monitorError ?? (available
        ? `${APP_NAME} 可以响应新的文本选择。`
        : '当前系统无法读取其他应用的选区，请重新启动应用或检查系统策略。'),
      button: available ? '可用' : '不可用'
    }
  }
  if (status?.platform === 'unsupported') {
    return {
      heading: '选区访问',
      description: '当前操作系统尚未提供划词捕获支持。',
      state: '当前平台不受支持',
      detail: '复制、搜索和 AI 动作需要先支持此平台的原生选区接口。',
      button: '不受支持'
    }
  }
  return {
    heading: '辅助功能权限',
    description: 'macOS 需要此权限才能识别其他应用里的选中文字。',
    state: status?.trusted
      ? (available ? '已获得权限' : '划词监听不可用')
      : '尚未获得权限',
    detail: monitorError ?? (status?.trusted
      ? `${APP_NAME} 可以响应新的文本选择。`
      : `请在“隐私与安全性 → 辅助功能”中允许 ${APP_NAME}。`),
    button: status?.trusted ? (available ? '已启用' : '不可用') : '打开系统设置'
  }
}

export function SettingsApp(): JSX.Element {
  const [draft, setDraft] = useState<PublicSettings | null>(null)
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [keyBaselines, setKeyBaselines] = useState<Record<string, string>>({})
  const [keyVisible, setKeyVisible] = useState<Record<string, boolean>>({})
  const [newModelInputs, setNewModelInputs] = useState<Record<string, string>>({})
  const [draggingModelId, setDraggingModelId] = useState<string | null>(null)
  const [filterText, setFilterText] = useState('')
  const filterCommittedRef = useRef('')
  const [accessibility, setAccessibility] = useState<AccessibilityStatus | null>(null)
  const [operation, setOperation] = useState<Operation>(null)
  const [banner, setBanner] = useState<Banner>(null)
  const [bannerFading, setBannerFading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [fieldError, setFieldError] = useState<{
    field: SettingsFieldError
    message: string
  } | null>(null)
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    if (!draft) return
    const joined = draft.filter.applications.join('\n')
    if (joined !== filterCommittedRef.current) {
      filterCommittedRef.current = joined
      setFilterText(joined)
    }
  }, [draft?.filter.applications])

  const [editor, setEditor] = useState<ActionDefinition | 'new' | null>(null)
  const [providerPresetOpen, setProviderPresetOpen] = useState(false)
  const [providerPendingDelete, setProviderPendingDelete] = useState<PublicProviderSettings | null>(null)
  const [actionPendingDelete, setActionPendingDelete] = useState<ActionDefinition | null>(null)
  const [modelPendingDelete, setModelPendingDelete] = useState<{
    providerName: string
    providerId: string
    model: ProviderModel
    actionNames: string[]
  } | null>(null)
  const [modelPicker, setModelPicker] = useState<ModelPickerState | null>(null)
  const [providerActionPrompt, setProviderActionPrompt] = useState<{
    kind: 'test' | 'fetch'
    provider: PublicProviderSettings
  } | null>(null)
  const [quitConfirmationOpen, setQuitConfirmationOpen] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(restoredSettingsSection)
  const [navQuery, setNavQuery] = useState('')
  const activeSectionRef = useRef(activeSection)
  activeSectionRef.current = activeSection
  useLayoutEffect(() => {
    const scrollingElement = document.scrollingElement ?? document.documentElement
    scrollingElement.scrollTop = 0
  }, [activeSection])
  const dirtyRef = useRef(false)
  const unsavedChangesRef = useRef(false)
  const quittingRef = useRef(false)
  // Tracks in-flight lazy key reveals so re-entry is ignored and the eye can disable.
  const keyRevealInFlightRef = useRef(new Set<string>())
  const keyRevealTokensRef = useRef(new Map<string, symbol>())
  const draftRevisionRef = useRef(0)
  const savingRef = useRef(false)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const captureRuleKeysRef = useRef<string[]>([])
  while (captureRuleKeysRef.current.length < (draft?.selectionCapture.applications.length ?? 0)) {
    captureRuleKeysRef.current.push(createId('capture-rule'))
  }
  const [keyRevealInFlight, setKeyRevealInFlight] = useState<Record<string, boolean>>({})
  const keyInputsRef = useRef(keyInputs)
  keyInputsRef.current = keyInputs
  const keyBaselinesRef = useRef(keyBaselines)
  keyBaselinesRef.current = keyBaselines
  const updateKeyInputs = useCallback((update: (current: Record<string, string>) => Record<string, string>): void => {
    const next = update(keyInputsRef.current)
    keyInputsRef.current = next
    setKeyInputs(next)
  }, [])
  const updateKeyBaselines = useCallback((update: (current: Record<string, string>) => Record<string, string>): void => {
    const next = update(keyBaselinesRef.current)
    keyBaselinesRef.current = next
    setKeyBaselines(next)
  }, [])
  const invalidateKeyReveals = useCallback((providerId?: string): void => {
    if (providerId) {
      keyRevealTokensRef.current.delete(providerId)
      keyRevealInFlightRef.current.delete(providerId)
      setKeyRevealInFlight((current) => {
        const next = { ...current }
        delete next[providerId]
        return next
      })
    } else {
      keyRevealTokensRef.current.clear()
      keyRevealInFlightRef.current.clear()
      setKeyRevealInFlight({})
    }
  }, [])
  const hasUnsavedChanges = (): boolean => dirtyRef.current || [...new Set([
    ...Object.keys(keyInputsRef.current), ...Object.keys(keyBaselinesRef.current)
  ])].some(
    (id) => (keyInputsRef.current[id] ?? '') !== (keyBaselinesRef.current[id] ?? '')
  )
  const dragSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

  const pendingGuidanceLeaseRef = useRef<SettingsGuidanceLease | null>(null)
  const draftReadyRef = useRef(false)

  useEffect(() => {
    draftReadyRef.current = draft !== null
  }, [draft])

  useEffect(() => {
    // A hidden settings WebView normally stays mounted, preserving unsaved
    // form values (including API-key input). Keep only the active section as
    // a fallback for a later renderer recreation; never persist form data.
    const persistActiveSection = (): void => {
      if (document.visibilityState !== 'hidden') return
      try {
        window.sessionStorage.setItem(
          SETTINGS_ACTIVE_SECTION_STORAGE_KEY,
          activeSectionRef.current
        )
      } catch {
        // Storage may be unavailable in hardened WebView configurations.
      }
    }
    document.addEventListener('visibilitychange', persistActiveSection)
    window.addEventListener('pagehide', persistActiveSection)
    return () => {
      document.removeEventListener('visibilitychange', persistActiveSection)
      window.removeEventListener('pagehide', persistActiveSection)
    }
  }, [])

  const applySettingsGuidance = useCallback((lease: SettingsGuidanceLease): void => {
    if (!draftReadyRef.current) {
      if (!pendingGuidanceLeaseRef.current) pendingGuidanceLeaseRef.current = lease
      return
    }
    if (
      pendingGuidanceLeaseRef.current &&
      pendingGuidanceLeaseRef.current.id !== lease.id
    ) return

    pendingGuidanceLeaseRef.current = null
    const guidance: SettingsGuidance = lease.value
    const focus = guidance.focus?.trim()
    let targetId: string | null = null
    if (focus === 'providers') {
      setActiveSection('providers')
      targetId = 'providers-title'
    } else if (focus === 'actions') {
      setActiveSection('actions')
      targetId = 'actions-title'
    } else if (focus === 'ball') {
      setActiveSection('ball')
      targetId = 'ball-title'
    }
    if (targetId) {
      const scrollTargetId = targetId
      const scroll = (): void => {
        document.getElementById(scrollTargetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      // Wait a frame so the focused section has mounted after the switch.
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(scroll)
      })
    }
    const notice = guidance.notice?.trim()
    if (notice) {
      setBanner({ kind: 'success', text: notice })
    }
    settingsGuidanceInbox.acknowledge(lease.id)
    runDetached(settingsGuidanceInbox.acquire(async () => null).then((nextLease) => {
      if (nextLease && nextLease.id !== lease.id) applySettingsGuidance(nextLease)
    }), {
      scope: 'settings',
      operation: 'apply-guidance'
    })
  }, [])

  useEffect(() => {
    let disposed = false
    const take = window.textLens.takeSettingsGuidance
    if (take) {
      runDetached(settingsGuidanceInbox.acquire(take).then((lease) => {
        if (!disposed && lease) applySettingsGuidance(lease)
      }), {
        scope: 'settings',
        operation: 'take-guidance'
      })
    }
    const unsubscribe = window.textLens.onSettingsGuidance?.((guidance) => {
      const lease = settingsGuidanceInbox.push(guidance)
      if (!disposed) applySettingsGuidance(lease)
    })
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [applySettingsGuidance])

  useEffect(() => {
    const pendingLease = pendingGuidanceLeaseRef.current
    if (!draft || !pendingLease) return
    applySettingsGuidance(pendingLease)
  }, [draft, applySettingsGuidance])

  useEffect(() => {
    if (!banner) {
      setBannerFading(false)
      return
    }

    setBannerFading(false)
    // Only success toasts self-dismiss; errors stay until the user reads,
    // copies or closes them (they may explain why saving failed).
    if (banner.kind !== 'success') return
    // Shared toast lifetime: fade starts at 1.4s, remove at 2.0s.
    const fadeTimer = window.setTimeout(() => setBannerFading(true), 1_400)
    const removeTimer = window.setTimeout(() => {
      setBanner(null)
      setBannerFading(false)
    }, 2_000)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(removeTimer)
    }
  }, [banner])

  const keysDirty = useMemo(() => {
    const ids = new Set([...Object.keys(keyInputs), ...Object.keys(keyBaselines)])
    for (const id of ids) {
      if ((keyInputs[id] ?? '') !== (keyBaselines[id] ?? '')) return true
    }
    return false
  }, [keyInputs, keyBaselines])
  // An open action editor or model picker holds uncommitted work that neither
  // `dirty` nor the key fields can see; the quit guard has to count it too.
  unsavedChangesRef.current =
    dirty || keysDirty || editor !== null || modelPicker !== null

  // The settings window hides to the tray by default, so the backend has to
  // know when closing would drop edits: a tray quit is refused while dirty.
  // An open editor or model picker holds uncommitted work the form state cannot
  // see, so it must count as dirty for the tray-quit guard.
  const settingsDirtyForTray =
    dirty || keysDirty || editor !== null || modelPicker !== null
  useEffect(() => {
    void window.textLens.setSettingsDirty?.(settingsDirtyForTray).catch(() => undefined)
  }, [settingsDirtyForTray])

  const refreshRuntimeStatus = useCallback(async (): Promise<void> => {
    const status = await window.textLens.getAccessibilityStatus()
    setAccessibility(status)
  }, [])

  // Clear local key fields without fetching secrets. Saved keys stay in the
  // secret store; the form shows a placeholder until the user clicks show.
  const resetProviderKeyFields = useCallback((): void => {
    invalidateKeyReveals()
    updateKeyInputs(() => ({}))
    updateKeyBaselines(() => ({}))
    setKeyVisible({})
  }, [invalidateKeyReveals, updateKeyInputs, updateKeyBaselines])

  const revealProviderApiKey = useCallback(async (
    provider: PublicProviderSettings
  ): Promise<void> => {
    if (keyVisible[provider.id]) {
      // Hide only — never clear dirty user input.
      setKeyVisible((current) => ({ ...current, [provider.id]: false }))
      return
    }

    // Ignore re-entry while a reveal for this provider is already in flight.
    if (keyRevealInFlightRef.current.has(provider.id)) return

    const currentInput = keyInputs[provider.id] ?? ''
    if (
      currentInput === ''
      && provider.keyConfigured
      && window.textLens.getProviderApiKey
    ) {
      const token = Symbol(provider.id)
      keyRevealTokensRef.current.set(provider.id, token)
      keyRevealInFlightRef.current.add(provider.id)
      setKeyRevealInFlight((current) => ({ ...current, [provider.id]: true }))
      try {
        const key = await window.textLens.getProviderApiKey(provider.id)
        if (keyRevealTokensRef.current.get(provider.id) !== token || !draftRef.current?.providers.some((item) => item.id === provider.id)) return
        if (typeof key === 'string' && key.length > 0) {
          // Only fill fields that are still empty — concurrent typing must not be clobbered.
          updateKeyBaselines((current) => {
            // Same empty-guard as keyInputs (ref mirrors latest typed value across the await).
            if ((keyInputsRef.current[provider.id] ?? '') !== '') return current
            return { ...current, [provider.id]: key }
          })
          updateKeyInputs((current) => {
            if ((current[provider.id] ?? '') !== '') return current
            return { ...current, [provider.id]: key }
          })
        }
        setKeyVisible((current) => ({ ...current, [provider.id]: true }))
      } catch {
        // Only the still-current reveal may change the visibility affordance.
        if (keyRevealTokensRef.current.get(provider.id) === token) {
          setKeyVisible((current) => ({ ...current, [provider.id]: true }))
        }
      } finally {
        if (keyRevealTokensRef.current.get(provider.id) === token) {
          keyRevealTokensRef.current.delete(provider.id)
          keyRevealInFlightRef.current.delete(provider.id)
          setKeyRevealInFlight((current) => {
            const next = { ...current }
            delete next[provider.id]
            return next
          })
        }
      }
      return
    }
    setKeyVisible((current) => ({ ...current, [provider.id]: true }))
  }, [keyInputs, keyVisible, updateKeyInputs, updateKeyBaselines])

  useEffect(() => {
    let disposed = false
    void window.textLens.getSettings()
      .then((settings) => {
        if (disposed) return
        setLoadError(null)
        const normalized = normalizePublicSettings(settings)
        setDraft(normalized)
        applyTheme(normalized.appearance.theme)
        // Do not preload API keys — fetch only when the user clicks show.
        resetProviderKeyFields()
      })
      .catch((error: unknown) => {
        if (!disposed) setLoadError(getErrorMessage(error, '无法读取设置'))
      })
    void window.textLens.getAccessibilityStatus()
      .then((status) => {
        if (!disposed) setAccessibility(status)
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setBanner({ kind: 'error', text: getErrorMessage(error, '无法读取选区状态') })
        }
      })

    const unsubscribe = window.textLens.onSettingsChanged((settings) => {
      if (!savingRef.current && !dirtyRef.current && !unsavedChangesRef.current) {
        const normalized = normalizePublicSettings(settings)
        setDraft(normalized)
        applyTheme(normalized.appearance.theme)
        resetProviderKeyFields()
      }
      runDetached(refreshRuntimeStatus(), {
        scope: 'settings',
        operation: 'refresh-runtime-status'
      })
    })
    const refreshAccessibility = (): void => {
      runDetached(refreshRuntimeStatus(), {
        scope: 'settings',
        operation: 'refresh-runtime-status'
      })
    }
    window.addEventListener('focus', refreshAccessibility)
    return () => {
      disposed = true
      unsubscribe()
      window.removeEventListener('focus', refreshAccessibility)
    }
  }, [resetProviderKeyFields, refreshRuntimeStatus, loadAttempt])

  const [historyEntries, setHistoryEntries] = useState<ResultHistoryEntry[]>([])
  const [historyStatus, setHistoryStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [historyError, setHistoryError] = useState('')
  const [historyQuery, setHistoryQuery] = useState('')
  const [historyExpandedIds, setHistoryExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [historyClearOpen, setHistoryClearOpen] = useState(false)
  const [historyBusyId, setHistoryBusyId] = useState<string | null>(null)

  const loadHistory = useCallback(async (): Promise<void> => {
    if (!window.textLens.listResultHistory) {
      setHistoryStatus('error')
      setHistoryError('当前后端尚不支持历史记录')
      return
    }
    setHistoryStatus('loading')
    setHistoryError('')
    try {
      // Ask for the full ring so older entries stay searchable.
      const entries = (await window.textLens.listResultHistory?.(200)) ?? []
      setHistoryEntries(entries)
      setHistoryStatus('ready')
    } catch (error) {
      setHistoryStatus('error')
      setHistoryError(getErrorMessage(error, '无法读取历史记录'))
    }
  }, [])

  // Load when the section becomes active; the entry itself stays mounted while
  // another section is open, so leaving and returning refreshes the list.
  useEffect(() => {
    if (activeSection !== 'history') return
    void loadHistory()
  }, [activeSection, loadHistory])

  const filteredHistory = useMemo(() => {
    const query = historyQuery.trim().toLocaleLowerCase()
    return query
      ? historyEntries.filter((entry) => matchesHistoryQuery(entry, query))
      : historyEntries
  }, [historyEntries, historyQuery])

  const toggleHistoryEntry = (id: string): void => {
    setHistoryExpandedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const copyHistoryEntry = async (entry: ResultHistoryEntry): Promise<void> => {
    try {
      // `copy_text` is result-window-only; the settings window uses the
      // history-specific command and falls back during a hot reload against an
      // older backend.
      if (window.textLens.copyResultHistoryEntry) {
        await window.textLens.copyResultHistoryEntry(entry.id)
      } else {
        await window.textLens.copyText(entry.content)
      }
      setBanner({ kind: 'success', text: '已复制历史结果' })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法复制结果') })
    }
  }

  const openHistoryEntry = async (entry: ResultHistoryEntry): Promise<void> => {
    const open = window.textLens.openResultHistory
    if (!open) {
      setBanner({ kind: 'error', text: '当前版本不支持打开历史结果' })
      return
    }
    setHistoryBusyId(entry.id)
    try {
      await open(entry.id)
      setBanner({ kind: 'success', text: '已在新窗口打开历史结果' })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法打开历史结果') })
    } finally {
      setHistoryBusyId(null)
    }
  }

  const toggleHistoryPinned = async (entry: ResultHistoryEntry): Promise<void> => {
    const setPinned = window.textLens.setResultHistoryPinned
    if (!setPinned) {
      setBanner({ kind: 'error', text: '当前版本不支持置顶历史结果' })
      return
    }
    setHistoryBusyId(entry.id)
    try {
      const updated = await setPinned(entry.id, !entry.pinned)
      setHistoryEntries((current) =>
        current.map((item) => item.id === updated.id ? updated : item)
      )
      await loadHistory()
      setBanner({ kind: 'success', text: updated.pinned ? '已置顶历史结果' : '已取消置顶' })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法更新置顶状态') })
    } finally {
      setHistoryBusyId(null)
    }
  }

  const exportHistoryEntry = async (entry: ResultHistoryEntry): Promise<void> => {
    const exportEntry = window.textLens.exportResultHistoryEntry
    if (!exportEntry) {
      setBanner({ kind: 'error', text: '当前版本不支持导出历史结果' })
      return
    }
    setHistoryBusyId(entry.id)
    try {
      const path = await exportEntry(entry.id)
      setBanner({ kind: 'success', text: `已导出到 ${path}` })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法导出历史结果') })
    } finally {
      setHistoryBusyId(null)
    }
  }

  const deleteHistoryEntry = async (entry: ResultHistoryEntry): Promise<void> => {
    const remove = window.textLens.deleteResultHistoryEntry
    if (!remove) return
    setHistoryBusyId(entry.id)
    try {
      await remove(entry.id)
      setHistoryEntries((current) => current.filter((item) => item.id !== entry.id))
      setHistoryExpandedIds((current) => {
        if (!current.has(entry.id)) return current
        const next = new Set(current)
        next.delete(entry.id)
        return next
      })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法删除历史记录') })
    } finally {
      setHistoryBusyId(null)
    }
  }

  const clearHistory = async (): Promise<void> => {
    const clear = window.textLens.clearResultHistory
    setHistoryClearOpen(false)
    if (!clear) return
    try {
      await clear()
      setHistoryEntries([])
      setHistoryExpandedIds(new Set())
      setHistoryQuery('')
      setBanner({ kind: 'success', text: '历史记录已清空' })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法清空历史记录') })
    }
  }

  const changeDraft = useCallback((updater: (current: PublicSettings) => PublicSettings): void => {
    draftRevisionRef.current += 1
    setDraft((current) => (current ? updater(current) : current))
    dirtyRef.current = true
    setDirty(true)
    setBanner(null)
    setFieldError(null)
  }, [])

  // Preview the drafted theme on the settings window itself; cancelling or
  // resetting the draft reverts the attribute through the same effect.
  const draftTheme = draft?.appearance.theme
  useEffect(() => {
    if (draftTheme) applyTheme(draftTheme, false)
  }, [draftTheme])

  const enabledActions = useMemo(
    () => sortAndNumberActions(draft?.actions ?? []).filter((action) => action.enabled),
    [draft?.actions]
  )
  const disabledActions = useMemo(
    () => sortAndNumberActions(draft?.actions ?? []).filter((action) => !action.enabled),
    [draft?.actions]
  )
  const diagramPromptEnabled = (draft?.diagramPrompt.trim().length ?? 0) > 0
  const diagramPromptIsDefault = draft?.diagramPrompt === DEFAULT_DIAGRAM_PROMPT
  const applySavedSettings = (saved: PublicSettings, revision: number): void => {
    const normalized = normalizePublicSettings(saved)
    const newerDraft = draftRevisionRef.current !== revision
    setDraft((current) => {
      if (!current || !newerDraft) return normalized
      const configured = new Map(normalized.providers.map((provider) => [provider.id, provider.keyConfigured]))
      return { ...current, providers: current.providers.map((provider) => configured.has(provider.id)
        ? { ...provider, keyConfigured: configured.get(provider.id)! }
        : provider) }
    })
    dirtyRef.current = newerDraft
    setDirty(newerDraft)
    applyTheme(saved.appearance.theme)
    if (newerDraft && draftRef.current) applyTheme(draftRef.current.appearance.theme, false)
  }

  const acknowledgeKeyWrite = (providerId: string, submitted: string, savedKey: string): void => {
    if (!draftRef.current?.providers.some((provider) => provider.id === providerId)) return
    const unchanged = (keyInputsRef.current[providerId] ?? '') === submitted
    updateKeyBaselines((current) => {
      const next = { ...current }
      if (unchanged) delete next[providerId]
      else next[providerId] = savedKey
      return next
    })
    if (unchanged) {
      updateKeyInputs((current) => {
        const next = { ...current }
        delete next[providerId]
        return next
      })
      setKeyVisible((current) => ({ ...current, [providerId]: false }))
    }
  }

  useEffect(() => {
    if (!fieldError) return
    const target = document.querySelector<HTMLElement>(`[data-field-error="${fieldError.field}"]`)
    if (target) {
      target.focus({ preventScroll: true })
      target.scrollIntoView?.({ block: 'center', behavior: 'auto' })
    }
  }, [fieldError, activeSection])

  const persist = async (): Promise<PublicSettings | null> => {
    if (!draft || savingRef.current) return null
    const validation = buildSettingsUpdate(draft)
    if (!validation.valid) {
      setBanner({ kind: 'error', text: validation.message })
      if (validation.field) {
        setFieldError({ field: validation.field, message: validation.message })
        const section = validation.field === 'translation' ? 'language'
          : validation.field === 'captureShortcut' ? 'general'
            : validation.field === 'filter' || validation.field.startsWith('captureRule:')
              ? 'capture'
              : validation.field.startsWith('provider:') ? 'providers' : 'actions'
        setActiveSection(section)
      } else setFieldError(null)
      return null
    }
    setFieldError(null)
    const revision = draftRevisionRef.current
    const submittedInputs = { ...keyInputsRef.current }
    const submittedBaselines = { ...keyBaselinesRef.current }
    savingRef.current = true
    invalidateKeyReveals()
    try {
      let saved: PublicSettings
      try {
        // Keep provider metadata and orphaned secret removal in one native transaction.
        saved = await window.textLens.updateSettings(validation.value)
      } catch (error) {
        await refreshRuntimeStatus().catch(() => undefined)
        setBanner({ kind: 'error', text: getErrorMessage(error, '保存设置失败') })
        return null
      }
      applySavedSettings(saved, revision)
      runDetached(refreshRuntimeStatus(), { scope: 'settings', operation: 'refresh-runtime-status' })
      const existingProviderIds = new Set(saved.providers.map((provider) => provider.id))
      for (const [providerId, rawKey] of Object.entries(submittedInputs)) {
        if (!existingProviderIds.has(providerId)) continue
        const apiKey = rawKey.trim()
        const baseline = (submittedBaselines[providerId] ?? '').trim()
        if (apiKey === '' || apiKey === baseline) {
          acknowledgeKeyWrite(providerId, rawKey, baseline)
          continue
        }
        try {
          if (window.textLens.setProviderApiKey) saved = await window.textLens.setProviderApiKey(providerId, apiKey)
          else if (providerId === saved.providers[0]?.id && window.textLens.setApiKey) saved = await window.textLens.setApiKey(apiKey)
          else throw new Error('当前后端尚不支持为多个服务商保存密钥')
          acknowledgeKeyWrite(providerId, rawKey, apiKey)
          applySavedSettings(saved, revision)
        } catch (error) {
          const refreshed = await window.textLens.getSettings().catch(() => saved)
          applySavedSettings(refreshed, revision)
          setBanner({ kind: 'error', text: `普通设置已保存，但 API Key 保存失败：${getErrorMessage(error, '无法保存密钥')}` })
          return null
        }
      }
      // Fields changed after submission remain in the form with their own baseline.
      applySavedSettings(saved, revision)
      return saved
    } finally {
      savingRef.current = false
      unsavedChangesRef.current = hasUnsavedChanges()
    }
  }

  const save = async (): Promise<void> => {
    if (savingRef.current) return
    setOperation('save')
    setBanner(null)
    const saved = await persist()
    if (saved) setBanner({ kind: 'success', text: hasUnsavedChanges() ? '提交的更改已保存；仍有新的修改待保存' : '设置已保存' })
    setOperation(null)
  }

  const quitNow = useCallback(async (operationName = 'quit'): Promise<void> => {
    if (quittingRef.current) return
    quittingRef.current = true
    setOperation(operationName)
    setBanner(null)
    try {
      if (!window.textLens.quitApp) {
        throw new Error('当前后端尚不支持安全退出')
      }
      await window.textLens.quitApp()
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法退出 TextLens') })
    } finally {
      quittingRef.current = false
      setOperation(null)
    }
  }, [])

  const requestQuit = useCallback((): void => {
    if (unsavedChangesRef.current || savingRef.current) {
      setQuitConfirmationOpen(true)
      return
    }
    void quitNow()
  }, [quitNow])

  const saveAndQuit = async (): Promise<void> => {
    if (savingRef.current) return
    setOperation('save-and-quit')
    setBanner(null)
    const saved = await persist()
    if (!saved) {
      setQuitConfirmationOpen(false)
      setOperation(null)
      return
    }
    // `persist()` cannot save an open action editor or model picker, so the
    // form check alone would quit and silently discard their contents.
    if (hasUnsavedChanges() || editor !== null || modelPicker !== null) {
      setOperation(null)
      setQuitConfirmationOpen(false)
      setBanner({
        kind: 'error',
        text: editor !== null || modelPicker !== null
          ? '动作编辑器或模型选择器里还有未保存的内容，请先完成或取消，再退出'
          : '新的修改尚未保存，请再次确认退出'
      })
      return
    }
    setQuitConfirmationOpen(false)
    await quitNow('save-and-quit')
  }

  useEffect(() => {
    const unsubscribe = window.textLens.onSettingsCloseRequested?.(requestQuit)
    void window.textLens.settingsReady?.().catch((error: unknown) => {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法初始化窗口关闭处理') })
    })
    return unsubscribe ?? (() => undefined)
  }, [requestQuit])

  const resetResultSize = async (): Promise<void> => {
    setOperation('reset-result-size')
    setBanner(null)
    try {
      if (!window.textLens.resetResultSize) {
        throw new Error('当前后端尚不支持安全重置结果框尺寸')
      }
      await window.textLens.resetResultSize()
      setDraft((current) => current
        ? { ...current, result: { ...current.result, lastSize: null } }
        : current)
      setBanner({ kind: 'success', text: '已重置结果框尺寸' })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法重置结果框尺寸') })
    } finally {
      setOperation(null)
    }
  }

  const requestAccessibility = async (): Promise<void> => {
    setOperation('accessibility')
    setBanner(null)
    try {
      const status = await window.textLens.requestAccessibility()
      setAccessibility(status)
      setBanner(
        status.trusted
          ? { kind: 'success', text: '辅助功能权限已启用' }
          : { kind: 'error', text: `请在系统设置中允许 ${APP_NAME}；授权后可能需要重新启动应用` }
      )
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法请求辅助功能权限') })
    } finally {
      setOperation(null)
    }
  }

  const addProvider = (preset?: ProviderPreset): void => {
    const id = createId('provider')
    const provider: PublicProviderSettings = {
      id,
      name: preset?.name ?? `服务商 ${(draft?.providers.length ?? 0) + 1}`,
      enabled: true,
      protocol: preset?.protocol ?? 'openAiChat',
      baseUrl: preset?.baseUrl ?? DEFAULT_OPENAI_BASE_URL,
      keyConfigured: false,
      models: []
    }
    changeDraft((current) => ({ ...current, providers: [...current.providers, provider] }))
  }

  const changeProvider = (
    providerId: string,
    updater: (provider: PublicProviderSettings) => PublicProviderSettings
  ): void => {
    changeDraft((current) => ({
      ...current,
      providers: current.providers.map((provider) =>
        provider.id === providerId ? updater(provider) : provider
      )
    }))
  }

  const changeModelContextWindow = (
    providerId: string,
    modelId: string,
    contextWindow: number | undefined
  ): void => {
    changeProvider(providerId, (provider) => ({
      ...provider,
      models: provider.models.map((model) =>
        model.id === modelId ? { ...model, contextWindow } : model
      )
    }))
  }

  const changeProviderProtocol = (
    provider: PublicProviderSettings,
    next: ProviderProtocol
  ): void => {
    const previous = providerProtocol(provider)
    const currentBase = provider.baseUrl.trim().replace(/\/+$/u, '')
    const replaceBase =
      currentBase === '' || currentBase === providerProtocolOption(previous).defaultBaseUrl
    changeProvider(provider.id, (current) => {
      const baseUrl = replaceBase ? providerProtocolOption(next).defaultBaseUrl : current.baseUrl
      return {
        ...current,
        protocol: next,
        baseUrl,
        models: current.models.map((model) => reseedModelThinking(model, next, baseUrl))
      }
    })
  }

  const deleteProvider = (provider: PublicProviderSettings): void => {
    invalidateKeyReveals(provider.id)
    changeDraft((current) => removeProviderFromSettings(current, provider.id))
    updateKeyInputs((current) => {
      const next = { ...current }
      delete next[provider.id]
      return next
    })
    updateKeyBaselines((current) => {
      const next = { ...current }
      delete next[provider.id]
      return next
    })
    setProviderPendingDelete(null)
    setBanner({ kind: 'success', text: `已移除“${provider.name}”；保存设置后生效` })
  }

  const clearProviderKey = async (provider: PublicProviderSettings): Promise<void> => {
    const submittedInput = keyInputsRef.current[provider.id] ?? ''
    invalidateKeyReveals(provider.id)
    setOperation(`key:${provider.id}`)
    setBanner(null)
    try {
      if (window.textLens.clearProviderApiKey) {
        await window.textLens.clearProviderApiKey(provider.id)
      } else if (draft?.providers[0]?.id === provider.id && window.textLens.clearApiKey) {
        await window.textLens.clearApiKey()
      } else {
        throw new Error('当前后端尚不支持清除该服务商密钥')
      }
      invalidateKeyReveals(provider.id)
      setDraft((current) => current
        ? {
            ...current,
            providers: current.providers.map((candidate) =>
              candidate.id === provider.id
                ? { ...candidate, keyConfigured: false }
                : candidate
            )
          }
        : current)
      updateKeyInputs((current) => {
        if ((current[provider.id] ?? '') !== submittedInput) return current
        const next = { ...current }
        delete next[provider.id]
        return next
      })
      updateKeyBaselines((current) => {
        const next = { ...current }
        delete next[provider.id]
        return next
      })
      setKeyVisible((current) => ({ ...current, [provider.id]: false }))
      setBanner({ kind: 'success', text: `已清除“${provider.name}”的密钥` })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '无法清除 API Key') })
    } finally {
      setOperation(null)
    }
  }

  const runTestProvider = async (
    provider: PublicProviderSettings,
    saveFirst: boolean
  ): Promise<void> => {
    setOperation(`test:${provider.id}`)
    setBanner(null)
    if (saveFirst) {
      const saved = await persist()
      if (!saved) {
        setOperation(null)
        return
      }
    }
    try {
      const result = window.textLens.testProviderConnection
        ? await window.textLens.testProviderConnection(provider.id)
        : window.textLens.testConnection
          ? await window.textLens.testConnection()
          : { ok: false as const, message: '当前后端尚未提供连接测试接口' }
      if (result.ok) {
        const suffix = result.models.length ? `，发现 ${result.models.length} 个模型` : ''
        setBanner({ kind: 'success', text: `“${provider.name}”连接成功${suffix}` })
      } else {
        setBanner({ kind: 'error', text: result.message })
      }
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '连接测试失败') })
    } finally {
      setOperation(null)
    }
  }

  const runOpenModelPicker = async (
    provider: PublicProviderSettings,
    saveFirst: boolean
  ): Promise<void> => {
    setOperation(`fetch:${provider.id}`)
    setBanner(null)
    const saved = saveFirst ? await persist() : null
    if (saveFirst && !saved) {
      setOperation(null)
      return
    }
    try {
      const result = window.textLens.listProviderModels
        ? await window.textLens.listProviderModels(provider.id)
        : window.textLens.testProviderConnection
          ? await window.textLens.testProviderConnection(provider.id)
          : window.textLens.testConnection
            ? await window.textLens.testConnection()
            : { ok: false as const, message: '当前后端尚未提供模型列表接口' }
      if (!result.ok) {
        setBanner({ kind: 'error', text: result.message })
        return
      }
      const remoteModels = normalizedModels(result.models)
      const current = draft?.providers.find((candidate) => candidate.id === provider.id)
        ?? saved?.providers.find((candidate) => candidate.id === provider.id)
      if (!current) throw new Error('服务商已不存在')
      setModelPicker({
        providerId: provider.id,
        providerName: provider.name,
        previous: current.models.map((model) => ({ ...model })),
        remoteModels,
        checkedIds: new Set(current.models.map((model) => model.id))
      })
    } catch (error) {
      setBanner({ kind: 'error', text: getErrorMessage(error, '获取模型失败') })
    } finally {
      setOperation(null)
    }
  }

  const requestProviderAction = (
    kind: 'test' | 'fetch',
    provider: PublicProviderSettings
  ): void => {
    // The backend reads the persisted provider; never persist a dirty draft
    // silently just because the user asked for a connection test.
    if (dirtyRef.current || keysDirty) {
      setProviderActionPrompt({ kind, provider })
      return
    }
    if (kind === 'test') {
      void runTestProvider(provider, false)
    } else {
      void runOpenModelPicker(provider, false)
    }
  }

  const confirmProviderAction = (): void => {
    const pending = providerActionPrompt
    if (!pending) return
    setProviderActionPrompt(null)
    if (pending.kind === 'test') {
      void runTestProvider(pending.provider, true)
    } else {
      void runOpenModelPicker(pending.provider, true)
    }
  }

  const testProvider = (provider: PublicProviderSettings): void =>
    requestProviderAction('test', provider)

  const openModelPicker = (provider: PublicProviderSettings): void =>
    requestProviderAction('fetch', provider)

  const applyModelPicker = (checkedIds: ReadonlySet<string>): void => {
    if (!modelPicker) return
    const { providerId, previous, remoteModels } = modelPicker
    const nextModels = mergeProviderModelsOnPick({
      previous,
      remote: remoteModels,
      checkedIds
    })
    const removedIds = previous
      .map((model) => model.id)
      .filter((id) => !nextModels.some((model) => model.id === id))
    const lostActionNames = (draft?.actions ?? [])
      .filter((action) =>
        isAiActionDefinition(action) &&
        action.providerId === providerId &&
        removedIds.includes(action.modelId)
      )
      .map((action) => action.name)
    changeDraft((current) => {
      let next = current
      for (const modelId of removedIds) {
        next = removeProviderModelFromSettings(next, providerId, modelId)
      }
      return {
        ...next,
        providers: next.providers.map((provider) =>
          provider.id === providerId ? { ...provider, models: nextModels } : provider
        )
      }
    })
    setModelPicker(null)
    const lostText = lostActionNames.length > 0
      ? `；${lostActionNames.length} 个动作已失去模型（${lostActionNames.join('、')}），请重新选择`
      : ''
    setBanner({
      kind: lostActionNames.length > 0 ? 'error' : 'success',
      text: `已选择 ${nextModels.length} 个模型，请保存设置${lostText}`
    })
  }

  const removeProviderModel = (provider: PublicProviderSettings, model: ProviderModel): void => {
    const affected = actionsBoundToModel(draftRef.current?.actions ?? [], provider.id, model.id)
    changeDraft((current) => removeProviderModelFromSettings(current, provider.id, model.id))
    setModelPendingDelete(null)
    setBanner(affected.length > 0
      ? {
          kind: 'error',
          text: `已删除模型“${model.name}”；${affected.length} 个动作已失去模型（${affected
            .map((action) => action.name)
            .join('、')}），请在「工具栏动作」中重新选择`
        }
      : { kind: 'success', text: `已删除模型“${model.name}”；保存设置后生效` })
  }

  const requestRemoveProviderModel = (
    provider: PublicProviderSettings,
    model: ProviderModel
  ): void => {
    const affected = actionsBoundToModel(draft?.actions ?? [], provider.id, model.id)
    if (affected.length === 0) {
      removeProviderModel(provider, model)
      return
    }
    setModelPendingDelete({
      providerId: provider.id,
      providerName: provider.name,
      model,
      actionNames: affected.map((action) => action.name)
    })
  }

  const toggleProviderEnabled = (provider: PublicProviderSettings, enabled: boolean): void => {
    changeProvider(provider.id, (current) => ({ ...current, enabled }))
    if (enabled) return
    const affected = actionsUsingProvider(draftRef.current?.actions ?? [], provider.id)
    if (affected.length === 0) return
    setBanner({
      kind: 'error',
      text: `已停用“${provider.name}”；${affected.length} 个动作（${affected
        .map((action) => action.name)
        .join('、')}）在使用该服务商，启用前运行会失败`
    })
  }

  const reorderProviderModels = (
    providerId: string,
    activeId: string,
    overId: string
  ): void => {
    if (activeId === overId) return
    changeProvider(providerId, (provider) => {
      const oldIndex = provider.models.findIndex((model) => model.id === activeId)
      const newIndex = provider.models.findIndex((model) => model.id === overId)
      if (oldIndex < 0 || newIndex < 0) return provider
      const models = [...provider.models]
      const [moved] = models.splice(oldIndex, 1)
      if (!moved) return provider
      models.splice(newIndex, 0, moved)
      return { ...provider, models }
    })
  }

  const addManualModel = (provider: PublicProviderSettings): void => {
    const id = (newModelInputs[provider.id] ?? '').trim()
    if (!id) return
    if (provider.models.some((model) => model.id === id)) {
      setBanner({ kind: 'error', text: `模型“${id}”已存在` })
      return
    }
    changeProvider(provider.id, (current) => {
      const protocol = providerProtocol(current)
      const levels = inferThinkingLevels(id, protocol, current.baseUrl)
      return {
        ...current,
        models: [
          ...current.models,
          {
            id,
            name: id,
            thinkingLevels: levels,
            thinkingCapability: inferredThinkingCapability(id, protocol, current.baseUrl) ?? undefined,
            thinkingEnabled: true,
            thinkingDefault: defaultThinkingLevel(levels)
          }
        ]
      }
    })
    setNewModelInputs((current) => ({ ...current, [provider.id]: '' }))
  }

  const saveAction = (value: ActionEditorValue): void => {
    changeDraft((current) => {
      const existing = editor !== 'new' && editor ? editor : null
      const base = {
        id: existing?.id ?? createId(value.kind),
        name: value.name,
        icon: value.icon,
        kind: value.kind,
        enabled: existing?.enabled ?? false,
        order: existing?.order ?? current.actions.length
      }
      let candidate: ActionDefinition
      if (isAiActionDefinition({
        ...base,
        providerId: value.providerId ?? '',
        modelId: value.modelId ?? '',
        prompt: value.prompt ?? '',
        thinkingMode: value.thinkingMode ?? 'off',
        diagramEnabled: value.diagramEnabled
      } as ActionDefinition)) {
        candidate = {
          ...base,
          providerId: value.providerId ?? '',
          modelId: value.modelId ?? '',
          prompt: value.prompt ?? '',
          thinkingMode: value.thinkingMode ?? 'off',
          diagramEnabled: value.diagramEnabled
        } as ActionDefinition
      } else if (value.kind === 'search') {
        candidate = {
          ...base,
          kind: 'search',
          searchEngineId: value.searchEngineId ?? DEFAULT_SEARCH_ENGINE_ID
        } as ActionDefinition
      } else {
        candidate = base as ActionDefinition
      }
      const thinkingModel = value.thinkingModel
      const action = actionDefinitionSchema.parse(candidate)
      const actions = existing
        ? current.actions.map((item) => (item.id === existing.id ? action : item))
        : [...current.actions, action]
      return {
        ...current,
        actions: sortAndNumberActions(actions),
        providers: thinkingModel
          ? current.providers.map((provider) => provider.id === value.providerId
            ? { ...provider, models: provider.models.map((model) => model.id === value.modelId
              ? {
                  ...thinkingModel,
                  // The remote catalog has no context window; keep the value
                  // the user set for this model.
                  contextWindow: thinkingModel.contextWindow ?? model.contextWindow
                }
              : model) }
            : provider)
          : current.providers
      }
    })
    setEditor(null)
  }

  const removeAction = (action: ActionDefinition): void => {
    if (draft && draft.actions.length <= 1) {
      setBanner({ kind: 'error', text: '至少需要保留一个动作' })
      return
    }
    setActionPendingDelete(action)
  }

  const deleteAction = (action: ActionDefinition): void => {
    changeDraft((current) => ({
      ...current,
      actions: sortAndNumberActions(current.actions.filter((item) => item.id !== action.id))
    }))
    setActionPendingDelete(null)
    setBanner({ kind: 'success', text: `已移除动作“${action.name}”；保存设置后生效` })
  }

  const moveToZone = (actionId: string, enabled: boolean, index: number): void => {
    if (!draft) return
    const action = draft.actions.find((candidate) => candidate.id === actionId)
    if (!action) return
    if (enabled && !action.enabled && enabledActions.length >= MAX_ENABLED_ACTIONS) {
      setBanner({ kind: 'error', text: `工具栏最多显示 ${MAX_ENABLED_ACTIONS} 个动作` })
      return
    }
    if (!enabled && action.enabled && enabledActions.length <= 1) {
      setBanner({ kind: 'error', text: '至少需要启用一个工具栏动作' })
      return
    }
    changeDraft((current) => ({
      ...current,
      actions: moveActionToZone(current.actions, actionId, enabled, index)
    }))
  }

  const handleDragStart = (event: DragStartEvent): void => {
    setDraggingId(String(event.active.id))
  }

  const handleDragEnd = (event: DragEndEvent): void => {
    setDraggingId(null)
    if (!draft || !event.over) return

    const actionId = String(event.active.id)
    const overId = String(event.over.id)
    if (overId === ACTION_ZONE_IDS.enabled || overId === ACTION_ZONE_IDS.disabled) {
      const enabled = overId === ACTION_ZONE_IDS.enabled
      const targetLength = enabled ? enabledActions.length : disabledActions.length
      moveToZone(actionId, enabled, targetLength)
      return
    }

    const overAction = draft.actions.find((action) => action.id === overId)
    if (!overAction) return
    const targetActions = overAction.enabled ? enabledActions : disabledActions
    const targetIndex = targetActions.findIndex((action) => action.id === overAction.id)
    if (targetIndex >= 0) moveToZone(actionId, overAction.enabled, targetIndex)
  }

  if (!draft) {
    if (loadError) {
      return (
        <main className="settings-loading">
          <div className="settings-load-error" role="alert">
            <CircleAlert size={26} aria-hidden="true" />
            <strong>无法载入设置</strong>
            <p>{loadError}</p>
            <button
              className="button"
              type="button"
              onClick={() => {
                setLoadError(null)
                setLoadAttempt((current) => current + 1)
              }}
            >
              重试
            </button>
          </div>
        </main>
      )
    }
    return (
      <main className="settings-loading">
        <LoaderCircle className="settings-spin" size={24} aria-hidden="true" />
        <span>正在载入设置…</span>
      </main>
    )
  }

  const busy = operation !== null
  const permission = accessibilityPresentation(accessibility)
  const selectionAvailable = accessibility?.available ?? accessibility?.trusted ?? false
  const navNeedle = navQuery.trim().toLowerCase()
  const visibleSections = SETTINGS_SECTIONS.filter((section) => {
    if (!navNeedle) return true
    const haystack = [section.label, section.blurb, ...SECTION_SEARCH_KEYWORDS[section.id]]
      .join(' ')
      .toLowerCase()
    return haystack.includes(navNeedle)
  })
  const activeSectionId = visibleSections.some((section) => section.id === activeSection)
    ? activeSection
    // No match means "nothing to jump to", not "there is no section": falling
    // back to the first match keeps the pane where the user was while the nav
    // shows the empty message.
    : visibleSections[0]?.id ?? activeSection
  const activeMeta = SETTINGS_SECTIONS.find((section) => section.id === activeSectionId)
    ?? SETTINGS_SECTIONS[0]!

  return (
    <main className="settings-page settings-page--shell">
      <aside className="settings-shell__nav">
        <header className="settings-hero">
          <div className="settings-logo" aria-hidden="true"><Sparkles size={22} /></div>
          <div>
            <h1>{APP_NAME} 设置</h1>
            <p>划词后快速复制、搜索或交给 AI。</p>
          </div>
        </header>
        <div className="settings-nav-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索设置"
            placeholder="搜索设置…"
            value={navQuery}
            onChange={(event) => setNavQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && visibleSections.length > 0) {
                setActiveSection(visibleSections[0]!.id)
              }
              if (event.key === 'Escape') setNavQuery('')
            }}
          />
        </div>
        <nav className="settings-nav" aria-label="设置分区">
          {visibleSections.length === 0 && (
            <p className="settings-nav-empty">没有匹配的设置页</p>
          )}
          {visibleSections.map((section) => (
            <button
              key={section.id}
              type="button"
              className={`settings-nav__item ${activeSectionId === section.id ? 'is-selected' : ''}`}
              aria-current={activeSectionId === section.id ? 'page' : undefined}
              onClick={() => setActiveSection(section.id)}
            >
              {section.label}
            </button>
          ))}
        </nav>
      </aside>

      <div className="settings-shell__main">
        {banner && (
          <div
            className={`notice notice--${banner.kind} settings-banner ${
              banner.kind === 'error' ? 'settings-banner--error' : ''
            } ${bannerFading ? 'settings-banner--fading' : ''}`}
            role={banner.kind === 'error' ? 'alert' : 'status'}
          >
            {banner.kind === 'success' ? <Check size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
            <span>{banner.text}</span>
            {banner.kind === 'error' && (
              <button
                className="settings-banner__close"
                type="button"
                aria-label="关闭错误提示"
                onClick={() => {
                  setBanner(null)
                  setBannerFading(false)
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        <div className="settings-shell__content" key={activeSectionId}>
          {activeSectionId === 'general' && (
            <>
              <section className="settings-section settings-section--enter" aria-labelledby="general-title">
                <div className="section-heading">
                  <div>
                    <h2 id="general-title">{activeMeta.label}</h2>
                    <p>{activeMeta.blurb}</p>
                  </div>
                </div>
                <div className="settings-tip" role="note">
                  <span className="settings-tip__label">使用提示</span>
                  <p>
                    推荐先保持「划词后」触发；若与其他软件冲突，可改用快捷键。改完后点右下角
                    <strong>保存设置</strong>才会生效。
                  </p>
                </div>
                <div className="settings-card settings-card--rows">
                  <SettingSwitch
                    title="启用划词助手"
                    description="关闭后不再监听新的文本选择，复制与搜索等动作也会暂停。"
                    checked={draft.enabled}
                    onChange={(enabled) => changeDraft((current) => ({ ...current, enabled }))}
                  />
                  <div className="setting-row setting-row--stackable">
                    <div><strong>触发方式</strong><p>「划词后」自动弹出工具栏；「快捷键」仅在按下组合键时捕获选区。</p></div>
                    <div
                      className="segmented-control"
                      role="radiogroup"
                      aria-label="触发方式"
                      onKeyDown={handleRadioGroupKeyDown}
                    >
                      {(['selected', 'shortcut'] as const).map((mode) => (
                        <button type="button" role="radio" aria-checked={draft.trigger.mode === mode}
                          className={draft.trigger.mode === mode ? 'is-selected' : ''} key={mode}
                          tabIndex={draft.trigger.mode === mode ? 0 : -1}
                          onClick={() => changeDraft((current) => ({
                            ...current,
                            trigger: { mode },
                            captureShortcut:
                              mode === 'shortcut' && current.captureShortcut.trim() === ''
                                ? SUGGESTED_CAPTURE_SHORTCUT
                                : current.captureShortcut
                          }))}>
                          {mode === 'selected' ? '划词后' : '快捷键'}
                        </button>
                      ))}
                    </div>
                  </div>
                  {draft.trigger.mode === 'shortcut' && (
                    <div className="setting-row setting-row--stackable">
                      <div>
                        <strong>捕获当前选区快捷键</strong>
                        <p>点击输入框后按下组合键即可录制；Backspace 可清除。</p>
                      </div>
                      <div className="shortcut-capture">
                        <input
                          className="control shortcut-control"
                          value={draft.captureShortcut}
                          maxLength={128}
                          spellCheck={false}
                          readOnly
                          aria-label="捕获当前选区快捷键"
                          data-field-error="captureShortcut"
                          placeholder="点击后按下组合键"
                          onKeyDown={(event) => {
                            if (event.key === 'Tab') return
                            event.preventDefault()
                            event.stopPropagation()
                            if (event.key === 'Backspace' || event.key === 'Delete') {
                              changeDraft((current) => ({ ...current, captureShortcut: '' }))
                              return
                            }
                            if (event.key === 'Escape') {
                              event.currentTarget.blur()
                              return
                            }
                            const shortcut = formatKeyboardEventToTauriShortcut(event)
                            if (!shortcut) return
                            changeDraft((current) => ({ ...current, captureShortcut: shortcut }))
                          }}
                        />
                        {draft.captureShortcut.trim() !== '' && (
                          <button
                            className="button button--ghost shortcut-clear"
                            type="button"
                            onClick={() => changeDraft((current) => ({ ...current, captureShortcut: '' }))}
                          >
                            清除
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {fieldError?.field === 'captureShortcut' && (
                    <p className="field-error" role="alert">{fieldError.message}</p>
                  )}
                  {accessibility?.platform === 'windows' && (
                    <div className="setting-row">
                      <div>
                        <strong>关闭主窗口时</strong>
                        <p>隐藏后划词功能继续运行，也可选择直接退出 TextLens。</p>
                      </div>
                      <select
                        className="control compact-control"
                        aria-label="关闭主窗口时"
                        value={draft.application.closeBehavior}
                        onChange={(event) => changeDraft((current) => ({
                          ...current,
                          application: {
                            ...current.application,
                            closeBehavior: event.target.value as PublicSettings['application']['closeBehavior']
                          }
                        }))}
                      >
                        <option value="hide-to-tray">隐藏到通知区域（默认）</option>
                        <option value="quit">退出 TextLens</option>
                      </select>
                    </div>
                  )}
                  {accessibility?.platform === 'windows' && (
                    <SettingSwitch
                      title="登录时自动启动"
                      description="登录 Windows 后自动运行并常驻通知区域，否则需要手动打开 TextLens。"
                      checked={draft.application.launchAtLogin}
                      onChange={(launchAtLogin) => changeDraft((current) => ({
                        ...current,
                        application: { ...current.application, launchAtLogin }
                      }))}
                    />
                  )}
                </div>
                <div className="settings-card settings-card--rows">
                  <SettingSwitch title="跟随鼠标位置" description="在点击动作时的鼠标附近打开结果，空间不足时自动翻转。"
                    checked={draft.result.followCursor} onChange={(followCursor) => changeDraft((current) => ({ ...current, result: { ...current.result, followCursor } }))} />
                  <SettingSwitch title="记住结果框尺寸" description={draft.result.lastSize ? `当前记忆：${Math.round(draft.result.lastSize.width)} × ${Math.round(draft.result.lastSize.height)}` : '用户调整后，下次沿用相同逻辑尺寸。'}
                    checked={draft.result.rememberSize} onChange={(rememberSize) => changeDraft((current) => ({ ...current, result: { ...current.result, rememberSize } }))}
                    extra={draft.result.lastSize ? <button className="button button--quiet" type="button" disabled={busy} onClick={() => void resetResultSize()}>重置尺寸</button> : undefined} />
                  <SettingSwitch title="默认置顶" description="新打开的结果窗口保持在其他窗口上方；也可在窗口标题栏临时切换。"
                    checked={draft.result.defaultPinned} onChange={(defaultPinned) => changeDraft((current) => ({ ...current, result: { ...current.result, defaultPinned } }))} />
                  <div className="setting-row"><div><strong>关闭方式</strong><p>「手动」时窗口只在你点关闭时消失，即使没有置顶；自动关闭只作用于未置顶窗口。</p></div>
                    <select className="control result-mode-control" aria-label="关闭方式" value={draft.result.dismissMode}
                      onChange={(event) => changeDraft((current) => ({ ...current, result: { ...current.result, dismissMode: event.target.value as PublicSettings['result']['dismissMode'] } }))}>
                      <option value="blur">失去焦点时关闭（推荐）</option><option value="pointer-leave">鼠标移出后关闭</option><option value="manual">手动关闭</option>
                    </select></div>
                  {draft.result.dismissMode === 'pointer-leave' && <div className="setting-row"><div><strong>移出延迟</strong><p>短暂移出不会误关窗口。</p></div>
                    <div className="range-control"><input type="range" min={100} max={2000} step={50} aria-label="移出延迟"
                      aria-valuetext={`${draft.result.dismissDelayMs} 毫秒`}
                      value={draft.result.dismissDelayMs}
                      onChange={(event) => changeDraft((current) => ({ ...current, result: { ...current.result, dismissDelayMs: Number(event.target.value) } }))} /><span>{draft.result.dismissDelayMs} ms</span></div></div>}
                </div>
              </section>
            </>
          )}

          {activeSectionId === 'permissions' && (
              <section className="settings-section settings-section--enter" aria-labelledby="permission-title">
                <div className="section-heading">
                  <div>
                    <h2 id="permission-title">{permission.heading}</h2>
                    <p>{permission.description}</p>
                  </div>
                </div>
                <div className="settings-card permission-card">
                  <div className={`permission-icon ${selectionAvailable ? 'permission-icon--ok' : ''}`}>
                    {selectionAvailable ? <ShieldCheck size={21} /> : <LockKeyhole size={21} />}
                  </div>
                  <div className="permission-copy"><strong>{permission.state}</strong>
                    <p>{permission.detail}</p></div>
                  <button
                    className={`button ${accessibility?.trusted ? 'button--status' : ''}`}
                    type="button"
                    disabled={busy || accessibility?.trusted || !accessibility?.canRequest}
                    onClick={() => void requestAccessibility()}
                  >
                    {operation === 'accessibility' && <LoaderCircle className="settings-spin" size={15} />}
                    {permission.button}
                  </button>
                </div>
                {accessibility?.diagnostics?.shortcutError && (
                  <div className="notice notice--error runtime-diagnostic" role="status">
                    <CircleAlert size={16} aria-hidden="true" />
                    <div><strong>全局快捷键不可用</strong><p>{accessibility.diagnostics.shortcutError}</p></div>
                  </div>
                )}
              </section>
          )}

          {activeSectionId === 'providers' && (
          <section className="settings-section settings-section--enter" aria-labelledby="providers-title">
        <div className="section-heading section-heading--actions">
          <div><h2 id="providers-title">AI 服务商与模型</h2><p>{activeMeta.blurb}</p></div>
          <button className="button" type="button" onClick={() => setProviderPresetOpen(true)}><Plus size={15} />添加服务商</button>
        </div>
        <div className="settings-tip" role="note">
          <span className="settings-tip__label">配置顺序</span>
          <ol className="settings-tip__steps">
            <li>填写 API 地址与 Key</li>
            <li>测试连接确认可用</li>
            <li>获取模型并勾选常用项</li>
            <li>保存设置，再到「动作」里绑定模型</li>
          </ol>
        </div>
        <div className="provider-stack">
          {draft.providers.map((provider) => (
            <article
              className={`settings-card provider-card ${provider.enabled === false ? 'provider-card--disabled' : ''}`}
              key={provider.id}
            >
              <header className="provider-card__header">
                <div className="provider-card__identity"><span className="provider-avatar"><Sparkles size={17} /></span>
                  <input className="provider-name-input" value={provider.name} maxLength={80} aria-label="服务商名称"
                    data-field-error={`provider:${provider.id}:name`}
                    onChange={(event) => changeProvider(provider.id, (current) => ({ ...current, name: event.target.value }))} /></div>
                <div className="provider-card__header-actions">
                  <label className="provider-enabled-toggle" title={provider.enabled === false ? '已停用：使用该服务商的动作会失败，直到重新启用' : '已启用'}>
                    <span className="provider-enabled-toggle__label">
                      {provider.enabled === false ? '已关闭' : '已启用'}
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`${provider.name}：${provider.enabled === false ? '启用' : '关闭'}服务商`}
                      checked={provider.enabled !== false}
                      onChange={(event) => toggleProviderEnabled(provider, event.target.checked)}
                    />
                  </label>
                  <button className="icon-button action-delete" type="button" title="删除服务商" aria-label={`删除${provider.name}`}
                    onClick={() => setProviderPendingDelete(provider)}><Trash2 size={16} /></button>
                </div>
              </header>
              {provider.enabled === false && (
                <p className="provider-disabled-note" role="note">
                  该服务商已停用：使用它的动作在运行时会失败，动作编辑器也不会列出其模型。重新启用后才会恢复可用。
                </p>
              )}
              {(fieldError?.field === `provider:${provider.id}:name`
                || fieldError?.field === `provider:${provider.id}:models`) && (
                <p className="field-error provider-field-error" role="alert">{fieldError.message}</p>
              )}
              <div className="provider-grid">
                <label className="field field--wide"><span className="field__label">接口协议</span>
                  <select
                    className="control"
                    aria-label={`${provider.name}：接口协议`}
                    value={providerProtocol(provider)}
                    onChange={(event) => changeProviderProtocol(
                      provider,
                      event.target.value as ProviderProtocol
                    )}
                  >
                    {PROVIDER_PROTOCOLS.map((option) => (
                      <option value={option.id} key={option.id}>{option.name}</option>
                    ))}
                  </select>
                  <span className="field__hint">
                    {providerProtocolOption(providerProtocol(provider)).hint}
                  </span>
                </label>
                <label className="field field--wide"><span className="field__label">API 地址（HTTP / HTTPS）</span>
                  <input className="control" type="url" value={provider.baseUrl} spellCheck={false}
                    aria-label="API 地址"
                    data-field-error={`provider:${provider.id}:baseUrl`}
                    placeholder={providerProtocolOption(providerProtocol(provider)).defaultBaseUrl}
                    onChange={(event) => changeProvider(provider.id, (current) => ({ ...current, baseUrl: event.target.value }))} />
                  <span className="field__hint">
                    填写到版本前缀即可，例如 <code>…/v1</code>；不要带{' '}
                    <code>{providerProtocolOption(providerProtocol(provider)).basePath}</code>。本地 Ollama 可用 HTTP。
                  </span>
                  {usesPlainHttp(provider.baseUrl) && <span className="provider-http-warning" role="alert">
                    <CircleAlert size={15} aria-hidden="true" />当前服务使用 HTTP，API Key 将通过网络明文传输。仅在你信任的网络和服务中使用。
                  </span>}
                  {fieldError?.field === `provider:${provider.id}:baseUrl` && (
                    <span className="field-error" role="alert">{fieldError.message}</span>
                  )}
                </label>
                <label className="field"><span className="field__label">API Key</span>
                  <div className="key-control">
                    <KeyRound size={16} aria-hidden="true" />
                    <input
                      type={keyVisible[provider.id] ? 'text' : 'password'}
                      value={keyInputs[provider.id] ?? ''}
                      maxLength={16_384}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={provider.keyConfigured || (keyBaselines[provider.id] ?? '') ? '已保存的 API Key' : '输入 API Key'}
                      onChange={(event) => {
                        const value = event.target.value
                        invalidateKeyReveals(provider.id)
                        updateKeyInputs((current) => ({ ...current, [provider.id]: value }))
                      }}
                    />
                    <button
                      className="key-visibility-toggle"
                      type="button"
                      disabled={Boolean(keyRevealInFlight[provider.id])}
                      aria-label={keyVisible[provider.id] ? '隐藏 API Key' : '显示 API Key'}
                      title={keyVisible[provider.id] ? '隐藏' : '显示'}
                      onClick={() => void revealProviderApiKey(provider)}
                    >
                      {keyVisible[provider.id]
                        ? <EyeOff size={16} aria-hidden="true" />
                        : <Eye size={16} aria-hidden="true" />}
                    </button>
                  </div>
                </label>
                <div className="provider-actions">
                  <button className="button" type="button" disabled={busy} onClick={() => void testProvider(provider)}>
                    {operation === `test:${provider.id}` && <LoaderCircle className="settings-spin" size={15} />}测试连接</button>
                  <button className="button" type="button" disabled={busy} onClick={() => void openModelPicker(provider)}>
                    {operation === `fetch:${provider.id}` ? <LoaderCircle className="settings-spin" size={15} /> : <RefreshCw size={15} />}获取模型</button>
                  <button className="button button--danger" type="button" disabled={busy || !provider.keyConfigured}
                    onClick={() => void clearProviderKey(provider)}>清除密钥</button>
                </div>
                <div className="field field--wide"><span className="field__label">模型（{provider.models.length}）</span>
                  <div className="model-add-row"><input className="control" value={newModelInputs[provider.id] ?? ''}
                    placeholder="手动添加模型 ID" spellCheck={false}
                    data-field-error={`provider:${provider.id}:models`}
                    onChange={(event) => setNewModelInputs((current) => ({ ...current, [provider.id]: event.target.value }))}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addManualModel(provider) } }} />
                    <button className="button" type="button" onClick={() => addManualModel(provider)}>添加</button></div>
                  <DndContext
                    sensors={dragSensors}
                    collisionDetection={closestCenter}
                    onDragStart={(event) => setDraggingModelId(String(event.active.id))}
                    onDragCancel={() => setDraggingModelId(null)}
                    onDragEnd={(event) => {
                      setDraggingModelId(null)
                      const { active, over } = event
                      if (!over) return
                      reorderProviderModels(provider.id, String(active.id), String(over.id))
                    }}
                  >
                    <SortableContext
                      items={provider.models.map((model) => model.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      <div className="model-row-list" role="list">
                        {provider.models.map((model) => (
                          <SortableModelRow
                            key={model.id}
                            model={model}
                            dragging={draggingModelId === model.id}
                            onContextWindowChange={(contextWindow) => (
                              changeModelContextWindow(provider.id, model.id, contextWindow)
                            )}
                            onRemove={() => requestRemoveProviderModel(provider, model)}
                          />
                        ))}
                        {provider.models.length === 0 && (
                          <span className="model-empty">
                            尚无模型。可点「获取模型」多选添加，或在上方手动输入模型 ID。
                          </span>
                        )}
                      </div>
                    </SortableContext>
                  </DndContext>
                </div>
              </div>
            </article>
          ))}
          {draft.providers.length === 0 && (
            <div className="settings-card">
              <div className="empty-state">
                <p className="empty-state__title">尚未配置服务商</p>
                <p className="empty-state__hint">
                  本地「复制」「搜索」仍可使用。需要翻译、总结等 AI 功能时，点右上角「添加服务商」开始。
                </p>
              </div>
            </div>
          )}
        </div>
      </section>
          )}

          {activeSectionId === 'actions' && (
      <section className="settings-section settings-section--enter" aria-labelledby="actions-title">
        <div className="section-heading section-heading--actions">
          <div>
            <h2 id="actions-title">工具栏动作</h2>
            <p>{activeMeta.blurb}</p>
          </div>
          <button className="button" type="button" onClick={() => setEditor('new')}>
            <Plus size={15} />添加动作
          </button>
        </div>
        <div className="settings-card toolbar-preview-card">
          <span className="toolbar-preview-label">实时预览</span>
          <div className={`toolbar-preview ${draft.toolbar.displayMode === 'icon-only' ? 'toolbar-preview--icons' : ''}`}>
            <span className="toolbar-preview__logo"><Sparkles size={14} /></span>
            {enabledActions.map((action) => <span className="toolbar-preview__action" key={action.id} title={action.name}>
              <ActionIcon name={action.icon} size={14} />{draft.toolbar.displayMode !== 'icon-only' && <span>{action.name}</span>}</span>)}
          </div>
          <p className="search-behavior-note">搜索动作：选中 HTTP(S) URL、域名或 IP 时直接打开；其他文字使用该动作所选的搜索引擎。</p>
        </div>
        <DndContext
          sensors={dragSensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragCancel={() => setDraggingId(null)}
          onDragEnd={handleDragEnd}
        >
          {(draft?.actions.length ?? 0) === 0 ? (
            <div className="settings-card">
              <div className="empty-state">
                <p className="empty-state__title">还没有动作</p>
                <p className="empty-state__hint">点右上角「添加动作」新建一个，就能在工具栏上使用。</p>
              </div>
            </div>
          ) : (
            <div className="action-zones">
              <ActionZone title="显示在工具栏" count={`${enabledActions.length} / ${MAX_ENABLED_ACTIONS}`} actions={enabledActions}
                enabled draggingId={draggingId} fieldError={fieldError}
                onEdit={setEditor} onDelete={removeAction} onToggle={(action) => moveToZone(action.id, false, disabledActions.length)} />
              <ActionZone title="未显示" count={`${disabledActions.length}`} actions={disabledActions}
                enabled={false} draggingId={draggingId} fieldError={fieldError}
                onEdit={setEditor} onDelete={removeAction} onToggle={(action) => moveToZone(action.id, true, enabledActions.length)} />
            </div>
          )}
        </DndContext>
      </section>
          )}

          {activeSectionId === 'diagram' && (
      <section className="settings-section settings-section--enter" aria-labelledby="diagram-title">
        <div className="section-heading">
          <div>
            <h2 id="diagram-title">{activeMeta.label}</h2>
            <p>{activeMeta.blurb}</p>
          </div>
          <span className="settings-tip__label">保存后生效</span>
        </div>
        <div className="settings-card diagram-prompt-card">
          <div className="diagram-prompt-head">
            <div>
              <label className="diagram-prompt-title" htmlFor="diagram-prompt">图示规则</label>
              <p className="diagram-prompt-subtitle">
                追加到「解释」和「问AI」的请求；留空即关闭。规则越具体，图形越稳定。
              </p>
            </div>
            <span className={`diagram-status ${diagramPromptEnabled ? 'is-on' : 'is-off'}`}>
              {diagramPromptEnabled ? '已启用' : '已关闭'}
            </span>
          </div>
          <textarea
            id="diagram-prompt"
            className="control diagram-prompt-input"
            aria-label="图示规则"
            data-field-error="diagramPrompt"
            value={draft.diagramPrompt}
            rows={16}
            maxLength={DIAGRAM_PROMPT_LIMIT}
            spellCheck={false}
            onChange={(event) => changeDraft((current) => ({
              ...current,
              diagramPrompt: event.target.value
            }))}
          />
          {fieldError?.field === 'diagramPrompt' && (
            <span className="field-error" role="alert">{fieldError.message}</span>
          )}
          <div className="diagram-prompt-footer">
            <span className="field__hint">修改只改草稿，保存后生效。</span>
            <div className="diagram-prompt-actions">
              <span className="field__hint">
                {draft.diagramPrompt.length} / {DIAGRAM_PROMPT_LIMIT}
              </span>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => changeDraft((current) => ({
                  ...current,
                  diagramPrompt: ''
                }))}
                disabled={!diagramPromptEnabled}
              >
                <Eraser size={14} />清空
              </button>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => changeDraft((current) => ({
                  ...current,
                  diagramPrompt: DEFAULT_DIAGRAM_PROMPT
                }))}
                disabled={diagramPromptIsDefault}
              >
                <RotateCcw size={14} />恢复默认
              </button>
            </div>
          </div>
        </div>
      </section>
          )}

          {activeSectionId === 'ball' && (
      <section className="settings-section settings-section--enter" aria-labelledby="ball-title">
        <div className="section-heading">
          <div>
            <h2 id="ball-title">{activeMeta.label}</h2>
            <p>{activeMeta.blurb}</p>
          </div>
          <span className="settings-tip__label">改动即时生效</span>
        </div>
        <BallPanel
          askActions={draft.actions
            .filter((action) => action.kind === 'ask')
            .map((action) => ({ id: action.id, name: action.name, enabled: action.enabled }))}
          onConfigureActions={() => setActiveSection('actions')}
        />
      </section>
          )}

          {activeSectionId === 'requests' && (
      <section className="settings-section settings-section--enter" aria-labelledby="requests-title">
        <div className="section-heading">
          <div>
            <h2 id="requests-title">{activeMeta.label}</h2>
            <p>{activeMeta.blurb}</p>
          </div>
        </div>
        <RequestLogPanel />
      </section>
          )}

          {activeSectionId === 'history' && (
      <section className="settings-section settings-section--enter" aria-labelledby="history-title">
        <div className="section-heading">
          <div>
            <h2 id="history-title">{activeMeta.label}</h2>
            <p>{activeMeta.blurb}</p>
          </div>
        </div>
        <div className="settings-tip" role="note">
          <span className="settings-tip__label">隐私</span>
          <p>结果只保存在本机，不会上传；可在下方随时删除或清空。</p>
        </div>
        <div className="settings-card history-panel">
          <div className="history-search">
            <Search size={15} aria-hidden="true" />
            <input
              className="control"
              type="search"
              value={historyQuery}
              aria-label="搜索历史记录"
              placeholder="搜索动作名、原文或结果内容"
              onChange={(event) => setHistoryQuery(event.target.value)}
            />
            {/* List actions stay with the list, not in the page title: the
                request log keeps its refresh and clear in the same place, so
                switching sections no longer moves them across the window. */}
            <div className="history-toolbar">
              <button
                className="button"
                type="button"
                disabled={historyStatus === 'loading'}
                onClick={() => void loadHistory()}
              >
                <RefreshCw size={15} className={historyStatus === 'loading' ? 'settings-spin' : undefined} />
                刷新
              </button>
              <button
                className="button button--danger"
                type="button"
                disabled={historyEntries.length === 0}
                onClick={() => setHistoryClearOpen(true)}
              >
                清空全部
              </button>
            </div>
          </div>
          {historyStatus === 'error' && (
            <p className="field-error history-status" role="alert">{historyError}</p>
          )}
          {(historyStatus === 'idle' || historyStatus === 'loading') && historyEntries.length === 0 && (
            <p className="history-status">正在读取历史记录…</p>
          )}
          {historyStatus === 'ready' && historyEntries.length === 0 && (
            <div className="empty-state">
              <p className="empty-state__title">还没有记录</p>
              <p className="empty-state__hint">完成一次 AI 动作后会出现在这里。</p>
            </div>
          )}
          {historyEntries.length > 0 && filteredHistory.length === 0 && (
            <div className="empty-state">
              <p className="empty-state__title">没有匹配的记录</p>
              <p className="empty-state__hint">换个关键词再试，或清空搜索框。</p>
            </div>
          )}
          {filteredHistory.length > 0 && (
            <ul className="history-list">
              {filteredHistory.map((entry) => {
                const expanded = historyExpandedIds.has(entry.id)
                const actionKind = draft?.actions.find((action) => action.id === entry.actionId)?.kind
                const askWithoutQuestion = actionKind === 'ask' && !entry.question
                return (
                  <li className="history-item" key={entry.id}>
                    <div className="history-item__header">
                      <button
                        className="history-item__toggle"
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleHistoryEntry(entry.id)}
                      >
                        <span className="history-item__meta">
                          <time dateTime={entry.createdAt}>{formatHistoryTimestamp(entry.createdAt)}</time>
                          <strong>{entry.actionName || '未命名动作'}</strong>
                          <span className="history-item__model">{entry.modelId || '默认模型'}</span>
                          <ChevronDown
                            className={`history-item__chevron ${expanded ? 'is-expanded' : ''}`}
                            size={14}
                            aria-hidden="true"
                          />
                        </span>
                        <span className="history-item__summary">{historySummary(entry.content)}</span>
                      </button>
                      <div className="history-item__actions">
                        <button
                          className={`icon-button ${entry.pinned ? 'is-pinned' : ''}`}
                          type="button"
                          aria-label={entry.pinned
                            ? `取消置顶记录：${entry.actionName || '未命名动作'}`
                            : `置顶记录：${entry.actionName || '未命名动作'}`}
                          title={entry.pinned ? '取消置顶' : '置顶（不参与 200 条淘汰）'}
                          disabled={historyBusyId === entry.id}
                          onClick={() => void toggleHistoryPinned(entry)}
                        >
                          <Pin size={15} aria-hidden="true" />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={`打开记录：${entry.actionName || '未命名动作'}`}
                          title={
                            askWithoutQuestion
                              ? '这条早期问AI 记录缺少原始问题，无法继续对话'
                              : '在新窗口打开，可继续追问或换模型'
                          }
                          disabled={historyBusyId === entry.id || askWithoutQuestion}
                          onClick={() => void openHistoryEntry(entry)}
                        >
                          <ExternalLink size={15} aria-hidden="true" />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={`复制记录：${entry.actionName || '未命名动作'}`}
                          onClick={() => void copyHistoryEntry(entry)}
                        >
                          <Copy size={15} aria-hidden="true" />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={`导出记录：${entry.actionName || '未命名动作'}`}
                          title="导出为 Markdown"
                          disabled={historyBusyId === entry.id}
                          onClick={() => void exportHistoryEntry(entry)}
                        >
                          <Download size={15} aria-hidden="true" />
                        </button>
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={`删除记录：${entry.actionName || '未命名动作'}`}
                          disabled={historyBusyId === entry.id}
                          onClick={() => void deleteHistoryEntry(entry)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    {expanded && (
                      <div className="history-item__detail">
                        <pre className="history-item__content">{entry.content}</pre>
                        {entry.truncated && (
                          <p className="history-item__truncated">内容过长，已截断保存。</p>
                        )}
                        {entry.sourceText && (
                          <div className="history-item__source">
                            <span>原文</span>
                            <p>{entry.sourceText}</p>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </section>
          )}

          {activeSectionId === 'language' && (
      <section className="settings-section settings-section--enter" aria-labelledby="language-title">
        <div className="section-heading">
          <div>
            <h2 id="language-title">{activeMeta.label}</h2>
            <p>{activeMeta.blurb}</p>
          </div>
        </div>
        <div className="settings-card settings-card--rows">
          <div className="setting-row">
            <div>
              <strong>AI 默认回复语言</strong>
              <p>仅影响使用 {'{{language}}'} 的动作（如总结、解释），不改变设置界面语言。</p>
            </div>
            <select
              className="control compact-control"
              aria-label="AI 默认回复语言"
              value={draft.locale}
              onChange={(event) =>
                changeDraft((current) => ({ ...current, locale: event.target.value as SupportedLocale }))
              }
            >
              <option value="zh-CN">简体中文</option>
              <option value="en-US">English</option>
            </select>
          </div>
        </div>
        <div className="settings-card form-grid settings-card--follow">
          <label className="field">
            <span className="field__label">翻译成</span>
            <select
              className="control"
              aria-label="翻译目标语言"
              data-field-error="translation"
              value={draft.translate.targetLanguage}
              onChange={(event) => {
                const targetLanguage = event.target.value as TranslationLanguage
                changeDraft((current) => ({
                  ...current,
                  translate: { ...current.translate, targetLanguage }
                }))
              }}
            >
              {TRANSLATION_LANGUAGES.map((code) => (
                <option value={code} key={code} disabled={code === draft.translate.defaultLanguage}>
                  {TRANSLATION_LANGUAGE_NAMES[code]}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button button--quiet translation-swap"
            type="button"
            aria-label="交换翻译方向"
            onClick={() => changeDraft((current) => ({
              ...current,
              translate: {
                defaultLanguage: current.translate.targetLanguage,
                targetLanguage: current.translate.defaultLanguage
              }
            }))}
          >
            <ArrowLeftRight size={15} />交换
          </button>
          <label className="field">
            <span className="field__label">反向翻译成</span>
            <select
              className="control"
              aria-label="翻译默认语言"
              value={draft.translate.defaultLanguage}
              onChange={(event) => {
                const defaultLanguage = event.target.value as TranslationLanguage
                changeDraft((current) => ({
                  ...current,
                  translate: { ...current.translate, defaultLanguage }
                }))
              }}
            >
              {TRANSLATION_LANGUAGES.map((code) => (
                <option value={code} key={code} disabled={code === draft.translate.targetLanguage}>
                  {TRANSLATION_LANGUAGE_NAMES[code]}
                </option>
              ))}
            </select>
          </label>
          <p className="translation-summary field--wide">
            检测到 {TRANSLATION_LANGUAGE_NAMES[draft.translate.targetLanguage]} 时反向译为{' '}
            {TRANSLATION_LANGUAGE_NAMES[draft.translate.defaultLanguage]}；其他语种译为{' '}
            {TRANSLATION_LANGUAGE_NAMES[draft.translate.targetLanguage]}。结果框仍可临时切换目标语言。
          </p>
          {fieldError?.field === 'translation' && (
            <p className="field-error field--wide" role="alert">{fieldError.message}</p>
          )}
        </div>
      </section>
          )}

          {activeSectionId === 'appearance' && (
      <section className="settings-section settings-section--enter" aria-labelledby="appearance-title">
        <div className="section-heading"><div><h2 id="appearance-title">{activeMeta.label}</h2><p>{activeMeta.blurb}</p></div></div>
        <div className="settings-card settings-card--rows">
          <div className="setting-row">
            <div><strong>工具条显示</strong><p>仅显示图标时仍保留悬浮提示和辅助功能名称。</p></div>
            <select className="control compact-control" aria-label="工具条显示" value={draft.toolbar.displayMode}
              onChange={(event) => changeDraft((current) => ({
                ...current,
                toolbar: { displayMode: event.target.value as PublicSettings['toolbar']['displayMode'] }
              }))}>
              <option value="icon-label">图标和文字</option><option value="icon-only">仅图标</option>
            </select>
          </div>
          <div className="setting-row"><div><strong>结果文字大小</strong><p>调整翻译、总结、解释等结果正文的字号。</p></div>
            <div className="range-control"><input type="range" aria-label="结果文字大小"
              min={RESULT_FONT_SIZE_MIN} max={RESULT_FONT_SIZE_MAX} step={1} value={draft.result.fontSize}
              aria-valuetext={`${draft.result.fontSize} 像素`}
              onChange={(event) => changeDraft((current) => ({ ...current, result: { ...current.result, fontSize: Number(event.target.value) } }))} />
              <span>{draft.result.fontSize} px</span></div></div>
          <div className="setting-row setting-row--stackable setting-row--theme">
            <div><strong>界面主题</strong><p>工具栏、结果框与设置窗口同时换装；预览按当前系统明暗外观渲染。</p></div>
            <div
              className="theme-options"
              role="radiogroup"
              aria-label="界面主题"
              onKeyDown={handleRadioGroupKeyDown}
            >
              {THEME_OPTIONS.map((option) => {
                const selected = draft.appearance.theme === option.id
                return (
                  <button key={option.id} type="button" role="radio" aria-checked={selected}
                    className={`theme-option${selected ? ' theme-option--selected' : ''}`} data-theme={option.id}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => changeDraft((current) => ({ ...current, appearance: { theme: option.id } }))}>
                    <span className="theme-preview" aria-hidden="true">
                      <span className="theme-preview__toolbar">
                        <i className="theme-preview__chip" />
                        <i className="theme-preview__chip theme-preview__chip--accent" />
                        <i className="theme-preview__chip" />
                      </span>
                      <span className="theme-preview__window">
                        <span className="theme-preview__header">
                          <i className="theme-preview__badge" />
                          <i className="theme-preview__line theme-preview__line--meta" />
                        </span>
                        <i className="theme-preview__line" />
                        <i className="theme-preview__line theme-preview__line--short" />
                        <i className="theme-preview__button" />
                      </span>
                    </span>
                    <span className="theme-option__name">{option.name}</span>
                    {selected && <Check className="theme-option__check" size={13} aria-hidden="true" />}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="setting-row"><div><strong>窗口透明度</strong><p>内容和控件会保持统一透明度。</p></div>
            <div className="range-control"><input type="range" min={20} max={100} aria-label="窗口透明度"
              aria-valuetext={`${Math.round(draft.result.opacity * 100)}%`}
              value={Math.round(draft.result.opacity * 100)}
              onChange={(event) => changeDraft((current) => ({ ...current, result: { ...current.result, opacity: Number(event.target.value) / 100 } }))} /><span>{Math.round(draft.result.opacity * 100)}%</span></div></div>
        </div>
      </section>
          )}

          {activeSectionId === 'capture' && (
      <section className="settings-section settings-section--enter" aria-labelledby="capture-title">
        <div className="section-heading"><div><h2 id="capture-title">{activeMeta.label}</h2><p>{activeMeta.blurb}</p></div></div>
        {accessibility?.platform === 'windows' && (
        <div className="settings-card settings-card--rows">
          <div className="setting-row setting-row--stackable">
            <div><strong>默认方式</strong><p>优先使用 Selection Hook；已知 PDF 和画布程序仅在安全校验通过时使用受控复制回退。</p></div>
            <select className="control compact-control" aria-label="默认划词获取方式" value={draft.selectionCapture.defaultStrategy}
              onChange={(event) => changeDraft((current) => ({
                ...current,
                selectionCapture: {
                  ...current.selectionCapture,
                  defaultStrategy: event.target.value as PublicSettings['selectionCapture']['defaultStrategy']
                }
              }))}>
              <option value="selection-hook">Selection Hook</option>
              <option value="auto">自动回退</option>
              <option value="clipboard">受控 Ctrl+C</option>
            </select>
          </div>
          <div className="setting-row setting-row--column">
            <div><strong>程序规则</strong><p>填写可执行文件名或完整路径。受控 Ctrl+C 仅在已完成的划词手势后运行。</p></div>
            <div className="capture-rule-list" role="list">
              {draft.selectionCapture.applications.map((rule, index) => (
                <div className="capture-rule" key={captureRuleKeysRef.current[index]} role="listitem">
                  <input
                    className="control"
                    aria-label={`程序规则 ${index + 1}`}
                    data-field-error={`captureRule:${index}`}
                    value={rule.application}
                    placeholder="acrobat.exe"
                    spellCheck={false}
                    onChange={(event) => changeDraft((current) => ({
                      ...current,
                      selectionCapture: {
                        ...current.selectionCapture,
                        applications: current.selectionCapture.applications.map((candidate, candidateIndex) =>
                          candidateIndex === index ? { ...candidate, application: event.target.value } : candidate
                        )
                      }
                    }))}
                  />
                  <select
                    className="control"
                    aria-label={`${rule.application || '程序'} 的划词获取方式`}
                    value={rule.strategy}
                    onChange={(event) => changeDraft((current) => ({
                      ...current,
                      selectionCapture: {
                        ...current.selectionCapture,
                        applications: current.selectionCapture.applications.map((candidate, candidateIndex) =>
                          candidateIndex === index
                            ? { ...candidate, strategy: event.target.value as typeof candidate.strategy }
                            : candidate
                        )
                      }
                    }))}
                  >
                    <option value="selection-hook">Selection Hook</option>
                    <option value="auto">自动回退</option>
                    <option value="clipboard">受控 Ctrl+C</option>
                  </select>
                  <button
                    className="icon-button action-delete"
                    type="button"
                    title="移除程序规则"
                    aria-label={`移除 ${rule.application || '程序'} 规则`}
                    onClick={() => {
                      captureRuleKeysRef.current.splice(index, 1)
                      changeDraft((current) => ({ ...current, selectionCapture: {
                        ...current.selectionCapture,
                        applications: current.selectionCapture.applications.filter((_, candidateIndex) => candidateIndex !== index)
                      } }))
                    }}
                  ><Trash2 size={16} /></button>
                </div>
              ))}
            </div>
            {fieldError?.field.startsWith('captureRule:') && (
              <p className="field-error" role="alert">{fieldError.message}</p>
            )}
            <div className="setting-row__end">
              <button
                className="button button--quiet"
                type="button"
                onClick={() => changeDraft((current) => ({
                  ...current,
                  selectionCapture: {
                    ...current.selectionCapture,
                    applications: [...current.selectionCapture.applications, {
                      application: '',
                      strategy: 'clipboard'
                    }]
                  }
                }))}
              ><Plus size={15} />添加程序</button>
            </div>
          </div>
        </div>
        )}
        <div className="settings-card settings-card--rows">
          <div className="setting-row setting-row--stackable">
            <div><strong>过滤模式</strong><p>选择全部应用、仅列表应用或排除列表应用。</p></div>
            <select className="control compact-control" aria-label="过滤模式" value={draft.filter.mode}
              onChange={(event) => changeDraft((current) => ({
                ...current,
                filter: { ...current.filter, mode: event.target.value as PublicSettings['filter']['mode'] }
              }))}>
              <option value="default">所有应用</option><option value="whitelist">仅列表应用</option><option value="blacklist">排除列表应用</option>
            </select>
          </div>
          {draft.filter.mode !== 'default' && (
            <label className="setting-row setting-row--column">
              <div><strong>应用列表</strong><p>每行填写一个应用名称、Bundle ID 或可执行文件名。</p></div>
              {draft.filter.applications.length > 0 && (
                <div className="filter-tags" aria-label="过滤应用标签">
                  {draft.filter.applications.map((application, index) => (
                    <span className="filter-tag" key={`${application}-${index}`}>
                      {application}
                      <button
                        type="button"
                        aria-label={`移除 ${application}`}
                        onClick={() => changeDraft((current) => ({
                          ...current,
                          filter: {
                            ...current.filter,
                            applications: current.filter.applications.filter(
                              (candidate) => candidate !== application
                            )
                          }
                        }))}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <textarea className="control filter-list-input" aria-label="应用过滤列表" value={filterText}
                data-field-error="filter"
                onChange={(event) => {
                  const nextText = event.target.value
                  const applications = nextText
                    .split(/\r?\n/u)
                    .map((line) => line.trim())
                    .filter(Boolean)
                  filterCommittedRef.current = applications.join('\n')
                  setFilterText(nextText)
                  changeDraft((current) => ({
                    ...current,
                    filter: { ...current.filter, applications }
                  }))
                }} />
              {fieldError?.field === 'filter' && (
                <p className="field-error" role="alert">{fieldError.message}</p>
              )}
            </label>
          )}
        </div>
      </section>
          )}
        </div>

        <footer
          className={`settings-footer ${dirty || keysDirty ? 'settings-footer--dirty' : ''}`}
          aria-live="polite"
        >
          <span className="settings-footer__status">
            {dirty || keysDirty ? (
              <>
                <span className="settings-footer__dot" aria-hidden="true" />
                有尚未保存的更改
              </>
            ) : (
              '所有更改均已保存'
            )}
          </span>
          <button
            className="button button--primary settings-save"
            type="button"
            disabled={busy}
            onClick={() => void save()}
            title={
              dirty || keysDirty
                ? '将当前更改写入并立即生效'
                : '当前内容与已保存设置一致，仍可再次保存'
            }
          >
            {operation === 'save' && <LoaderCircle className="settings-spin" size={15} />}
            保存设置
          </button>
        </footer>
      </div>

      {editor && <CustomActionDialog action={editor === 'new' ? null : editor} providers={draft.providers}
        onCancel={() => setEditor(null)} onSave={saveAction} />}
      {providerPresetOpen && (
        <ProviderPresetDialog
          onCancel={() => setProviderPresetOpen(false)}
          onSelect={(preset) => {
            setProviderPresetOpen(false)
            addProvider(preset)
          }}
        />
      )}
      {providerPendingDelete && (
        <ProviderDeleteDialog
          provider={providerPendingDelete}
          onCancel={() => setProviderPendingDelete(null)}
          onConfirm={() => deleteProvider(providerPendingDelete)}
        />
      )}
      {providerActionPrompt && (
        <DeleteConfirmationDialog
          title={providerActionPrompt.kind === 'test' ? '测试连接前先保存？' : '获取模型前先保存？'}
          description="当前有未保存的修改。保存后继续；取消不会更改本地设置。"
          confirmLabel="保存并继续"
          closeLabel="关闭保存确认"
          onCancel={() => setProviderActionPrompt(null)}
          onConfirm={confirmProviderAction}
        />
      )}
      {actionPendingDelete && (
        <ActionDeleteDialog
          action={actionPendingDelete}
          onCancel={() => setActionPendingDelete(null)}
          onConfirm={() => deleteAction(actionPendingDelete)}
        />
      )}
      {modelPendingDelete && (
        <ModelDeleteDialog
          providerName={modelPendingDelete.providerName}
          modelName={modelPendingDelete.model.name}
          actionNames={modelPendingDelete.actionNames}
          onCancel={() => setModelPendingDelete(null)}
          onConfirm={() => {
            const pending = modelPendingDelete
            const provider = draft.providers.find((candidate) => candidate.id === pending.providerId)
            if (provider) removeProviderModel(provider, pending.model)
            else setModelPendingDelete(null)
          }}
        />
      )}
      {quitConfirmationOpen && (
        <QuitConfirmationDialog
          busy={busy}
          onCancel={() => setQuitConfirmationOpen(false)}
          onDiscard={() => {
            setQuitConfirmationOpen(false)
            void quitNow()
          }}
          onSave={() => void saveAndQuit()}
        />
      )}
      {historyClearOpen && (
        <DeleteConfirmationDialog
          title="清空全部历史记录？"
          description="将删除本机保存的全部 AI 结果，此操作无法撤销。设置和其它数据不受影响。"
          confirmLabel="清空全部"
          closeLabel="关闭清空确认"
          onCancel={() => setHistoryClearOpen(false)}
          onConfirm={() => void clearHistory()}
        />
      )}
      {modelPicker && (
        <ModelPickerDialog
          providerName={modelPicker.providerName}
          previous={modelPicker.previous}
          remoteModels={modelPicker.remoteModels}
          initialCheckedIds={modelPicker.checkedIds}
          onCancel={() => setModelPicker(null)}
          onApply={applyModelPicker}
        />
      )}
    </main>
  )
}

export function QuitConfirmationDialog({ busy, onCancel, onDiscard, onSave }: {
  busy: boolean
  onCancel: () => void
  onDiscard: () => void
  onSave: () => void
}): JSX.Element {
  return (
    <Dialog className="quit-confirmation-dialog" label={`退出 ${APP_NAME}？`} dismissible={!busy} onClose={onCancel}>
        <header className="dialog-header">
          <div>
            <h2>退出 {APP_NAME}？</h2>
            <p>当前有尚未保存的更改。退出前可以先保存，或放弃这些更改。</p>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="关闭退出确认"
            disabled={busy}
            onClick={onCancel}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <footer className="dialog-actions quit-confirmation-dialog__actions">
          <button className="button" type="button" disabled={busy} data-dialog-initial-focus onClick={onCancel}>取消</button>
          <button className="button button--danger" type="button" disabled={busy} onClick={onDiscard}>
            放弃更改并退出
          </button>
          <button className="button button--primary" type="button" disabled={busy} onClick={onSave}>
            {busy && <LoaderCircle className="settings-spin" size={15} />}
            保存并退出
          </button>
        </footer>
    </Dialog>
  )
}

export function ProviderDeleteDialog({ provider, onCancel, onConfirm }: {
  provider: PublicProviderSettings
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  return (
    <DeleteConfirmationDialog
      title={`删除“${provider.name}”？`}
      description="使用该服务商的动作会变为未配置状态，保存设置时同时清除其密钥。"
      confirmLabel="删除服务商"
      closeLabel="关闭删除确认"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

export function ActionDeleteDialog({ action, onCancel, onConfirm }: {
  action: ActionDefinition
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  return (
    <DeleteConfirmationDialog
      title={`移除动作“${action.name}”？`}
      description="该动作会从工具栏和设置中移除，保存设置后生效。"
      confirmLabel="移除动作"
      closeLabel="关闭动作删除确认"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

export function ModelDeleteDialog({ providerName, modelName, actionNames, onCancel, onConfirm }: {
  providerName: string
  modelName: string
  actionNames: readonly string[]
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  return (
    <DeleteConfirmationDialog
      title={`删除模型“${modelName}”？`}
      description={`“${providerName}”中的该模型正被 ${actionNames.length} 个动作使用：${actionNames.join('、')}。删除后这些动作会失去模型绑定，需要重新选择；保存设置后生效。`}
      confirmLabel="删除模型"
      closeLabel="关闭模型删除确认"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

function DeleteConfirmationDialog({
  title,
  description,
  confirmLabel,
  closeLabel,
  onCancel,
  onConfirm
}: {
  title: string
  description: string
  confirmLabel: string
  closeLabel: string
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  return (
    <Dialog className="provider-delete-dialog" label={title} onClose={onCancel}>
        <header className="dialog-header">
          <div>
            <h2>{title}</h2>
            <p>{description}</p>
          </div>
          <button className="icon-button" type="button" aria-label={closeLabel} onClick={onCancel}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <footer className="dialog-actions provider-delete-dialog__actions">
          <button className="button" type="button" data-dialog-initial-focus onClick={onCancel}>取消</button>
          <button className="button button--danger" type="button" onClick={onConfirm}>{confirmLabel}</button>
        </footer>
    </Dialog>
  )
}

function SettingSwitch({ title, description, checked, onChange, extra }: {
  title: string
  description: string
  checked: boolean
  onChange: (checked: boolean) => void
  extra?: JSX.Element
}): JSX.Element {
  return <div className="setting-row"><div><strong>{title}</strong><p>{description}</p></div>
    <div className="setting-row__end">{extra}<label className="switch"><input type="checkbox" checked={checked}
      onChange={(event) => onChange(event.target.checked)} /><span aria-hidden="true" /><span className="sr-only">{title}</span></label></div></div>
}

function ActionZone({ title, count, actions, enabled, draggingId, fieldError, onEdit, onDelete, onToggle }: {
  title: string
  count: string
  actions: readonly ActionDefinition[]
  enabled: boolean
  draggingId: string | null
  fieldError: { field: SettingsFieldError; message: string } | null
  onEdit: (action: ActionDefinition) => void
  onDelete: (action: ActionDefinition) => void
  onToggle: (action: ActionDefinition) => void
}): JSX.Element {
  const { isOver, setNodeRef } = useDroppable({ id: actionZoneId(enabled) })

  return <div
    ref={setNodeRef}
    className={`action-zone ${enabled ? 'action-zone--enabled' : ''} ${isOver ? 'is-drag-over' : ''}`}
    data-action-zone={enabled ? 'enabled' : 'disabled'}
    data-field-error={enabled ? 'actions' : undefined}
    tabIndex={enabled ? -1 : undefined}
  >
    <header className="action-zone__header"><strong>{title}</strong><span>{count}</span></header>
    {enabled && fieldError?.field === 'actions' && <p className="field-error" role="alert">{fieldError.message}</p>}
    <SortableContext items={actions.map((action) => action.id)} strategy={verticalListSortingStrategy}>
      <div className="action-zone__list">
        {actions.map((action) => <SortableActionRow
          key={action.id}
          action={action}
          enabled={enabled}
          dragging={draggingId === action.id}
          error={fieldError?.field === `action:${action.id}` ? fieldError.message : undefined}
          onEdit={onEdit}
          onDelete={onDelete}
          onToggle={onToggle}
        />)}
        {actions.length === 0 && <div className="action-zone__empty">拖动动作到这里</div>}
      </div>
    </SortableContext>
  </div>
}


function SortableModelRow({ model, dragging, onContextWindowChange, onRemove }: {
  model: ProviderModel
  dragging: boolean
  onContextWindowChange: (contextWindow: number | undefined) => void
  onRemove: () => void
}): JSX.Element {
  const {
    attributes,
    listeners,
    isDragging,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition
  } = useSortable({ id: model.id })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition
  }
  const showId = model.name !== model.id
  // The input is expressed in 万 tokens (100 = the one-million default), so
  // the common values stay short and readable. Empty means "use the default".
  const windowInWan = model.contextWindow && model.contextWindow > 0
    ? String(Math.round(model.contextWindow / 10_000))
    : ''
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`model-row ${dragging || isDragging ? 'is-dragging' : ''}`}
      role="listitem"
      data-model-id={model.id}
    >
      <button
        ref={setActivatorNodeRef}
        className="model-dnd-handle"
        type="button"
        title={`拖动“${model.name}”调整顺序`}
        aria-label={`拖动模型 ${model.name}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical size={14} aria-hidden="true" />
      </button>
      <div className="model-row__body">
        <span className="model-row__name">{model.name}</span>
        {showId && <span className="model-row__id">{model.id}</span>}
      </div>
      <label
        className="model-row__window"
        title="该模型可用的上下文窗口，留空按 100 万计算"
      >
        <span className="model-row__window-label">上下文</span>
        <input
          className="control model-row__window-input"
          type="number"
          min={1}
          max={10_000}
          step={1}
          inputMode="numeric"
          value={windowInWan}
          placeholder="100"
          aria-label={`${model.name} 上下文窗口（万 token）`}
          onChange={(event) => {
            const raw = event.target.value.trim()
            const wan = Number.parseInt(raw, 10)
            onContextWindowChange(
              raw && Number.isFinite(wan) && wan > 0
                ? Math.min(10_000, wan) * 10_000
                : undefined
            )
          }}
        />
        <span className="model-row__window-unit">万</span>
      </label>
      <button
        type="button"
        className="model-row__remove"
        aria-label={`移除模型 ${model.name}`}
        onClick={onRemove}
      >
        <X size={12} />
      </button>
    </div>
  )
}

function ModelPickerDialog({
  providerName,
  previous,
  remoteModels,
  initialCheckedIds,
  onCancel,
  onApply
}: {
  providerName: string
  previous: readonly ProviderModel[]
  remoteModels: readonly ProviderModel[]
  initialCheckedIds: ReadonlySet<string>
  onCancel: () => void
  onApply: (checkedIds: ReadonlySet<string>) => void
}): JSX.Element {
  const [checkedIds, setCheckedIds] = useState(() => new Set(initialCheckedIds))
  const [query, setQuery] = useState('')

  const listModels = useMemo(() => {
    const byId = new Map<string, ProviderModel>()
    for (const model of remoteModels) {
      if (!byId.has(model.id)) byId.set(model.id, model)
    }
    // Manual / previous-only models stay visible so they can be unchecked.
    for (const model of previous) {
      if (!byId.has(model.id)) byId.set(model.id, model)
    }
    return [...byId.values()]
  }, [previous, remoteModels])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return listModels
    return listModels.filter((model) =>
      model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle)
    )
  }, [listModels, query])

  const toggle = (id: string): void => {
    setCheckedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const noRemoteModels = remoteModels.length === 0
  const emptyMessage = query.trim() && listModels.length > 0
    ? '没有匹配的模型'
    : noRemoteModels && listModels.length === 0
      ? '服务端没有返回任何模型，请检查接口地址与密钥后重试'
      : '暂无可选模型'

  return (
    <Dialog className="model-picker-dialog" labelledBy="model-picker-title" onClose={onCancel}>
        <header className="dialog-header">
          <div>
            <h2 id="model-picker-title">选择模型</h2>
            <p>从“{providerName}”获取的模型中勾选要保留的项，应用后请保存设置。</p>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="关闭模型选择"
            onClick={onCancel}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="model-picker-body">
          <input
            className="control"
            value={query}
            placeholder="搜索模型 ID 或名称"
            aria-label="搜索模型"
            data-dialog-initial-focus
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {noRemoteModels && (
            <p className="field__hint field__hint--error" role="alert">
              服务端未返回任何模型，无法应用新的选择；下方仅显示已保存的模型。请检查接口地址与密钥后重新获取。
            </p>
          )}
          <div className="model-picker-list" role="list">
            {filtered.map((model) => {
              const checked = checkedIds.has(model.id)
              const isManual = !remoteModels.some((remote) => remote.id === model.id)
              return (
                <label
                  key={model.id}
                  className={`model-picker-option ${checked ? 'is-checked' : ''}`}
                  role="listitem"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(model.id)}
                  />
                  <span className="model-picker-option__text">
                    <span className="model-picker-option__name">{model.name}</span>
                    {(model.name !== model.id || isManual) && (
                      <span className="model-picker-option__meta">
                        {model.name !== model.id ? model.id : ''}
                        {isManual ? (model.name !== model.id ? ' · 手动' : '手动') : ''}
                      </span>
                    )}
                  </span>
                </label>
              )
            })}
            {filtered.length === 0 && (
              <div className="model-empty">{emptyMessage}</div>
            )}
          </div>
        </div>
        <footer className="dialog-actions model-picker-dialog__actions">
          <button className="button" type="button" onClick={onCancel}>取消</button>
          <button
            className="button button--primary"
            type="button"
            disabled={noRemoteModels}
            title={noRemoteModels ? '服务端未返回模型，无法应用' : undefined}
            onClick={() => onApply(checkedIds)}
          >
            应用所选（{checkedIds.size}）
          </button>
        </footer>
    </Dialog>
  )
}

function SortableActionRow({ action, enabled, dragging, error, onEdit, onDelete, onToggle }: {
  action: ActionDefinition
  enabled: boolean
  dragging: boolean
  error?: string
  onEdit: (action: ActionDefinition) => void
  onDelete: (action: ActionDefinition) => void
  onToggle: (action: ActionDefinition) => void
}): JSX.Element {
  const {
    attributes,
    listeners,
    isDragging,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition
  } = useSortable({ id: action.id, data: { enabled } })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition
  }

  return <div
    ref={setNodeRef}
    style={style}
    className={`action-dnd-row ${dragging || isDragging ? 'is-dragging' : ''}`}
    data-action-id={action.id}
  >
        <button
          ref={setActivatorNodeRef}
          className="action-dnd-handle"
          type="button"
          title={`拖动“${action.name}”调整顺序`}
          aria-label={`拖动${action.name}`}
          {...attributes}
          {...listeners}
        >
          <GripVertical size={16} aria-hidden="true" />
        </button>
        <span className="action-row__icon"><ActionIcon name={action.icon} size={17} /></span>
        <div className="action-row__copy">
          <strong>{action.name}</strong>
          <span>
            {ACTION_KIND_NAMES[action.kind]}
            {action.kind === 'search' && 'searchEngineId' in action
              ? ` · ${searchEngineDisplayName(action.searchEngineId)}`
              : isAiActionDefinition(action)
                ? ` · ${action.modelId || '未选择模型'}`
                : ''}
          </span>
          {isAiActionDefinition(action) && (
            <span className="action-row__prompt" title={action.prompt}>
              提示词：{action.prompt}
            </span>
          )}
          {error && <span className="field-error" role="alert">{error}</span>}
        </div>
        <div className="action-row__controls">
          <button className="icon-button" type="button" title="编辑" aria-label={`编辑${action.name}`} data-field-error={`action:${action.id}`} onClick={() => onEdit(action)}><Pencil size={15} /></button>
          <button className="icon-button action-delete" type="button" title="移除" aria-label={`移除${action.name}`} onClick={() => onDelete(action)}><Trash2 size={15} /></button>
          <label className="switch switch--small"><input type="checkbox" checked={enabled} onChange={() => onToggle(action)} />
            <span aria-hidden="true" /><span className="sr-only">{enabled ? '停用' : '启用'}{action.name}</span></label>
        </div>
      </div>
}
