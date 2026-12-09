import type { AskConversationSummary } from './askHistory'
import type { BallSettings, BallSettingsUpdate } from './ball'
import type {
  ActionStreamEvent,
  Point,
  ProviderCreateInput,
  ProviderModel,
  ProviderUpdateInput,
  PublicSettings,
  RequestLogEntry,
  ResultHistoryEntry,
  ResultReadyAck,
  ResultSessionSnapshot,
  SelectionPayload,
  SettingsUpdate,
  ToolbarDismissedEvent,
  ToolbarPointerEvent,
  ToolbarSize,
  TranslationLanguage
} from './schemas'

export type Unsubscribe = () => void

export interface RuntimeDiagnostics {
  selectionMonitorError?: string
  shortcutError?: string
}

export interface AccessibilityStatus {
  platform: 'darwin' | 'windows' | 'unsupported'
  trusted: boolean
  canRequest: boolean
  /** Whether selection capture is usable, including runtime hook startup. */
  available: boolean
  /** Replayable, non-sensitive failures retained by the native runtime. */
  diagnostics: RuntimeDiagnostics
}

export type ConnectionTestResult =
  | { ok: true; models: ProviderModel[] }
  | { ok: false; message: string; status?: number }

export type ProviderModelsSyncResult =
  | { ok: true; models: ProviderModel[]; settings?: PublicSettings }
  | { ok: false; message: string; status?: number }

export type RunActionResult =
  | { accepted: true; sessionId?: string; requestId?: string }
  | { accepted: false; message: string }

export interface ActionRetryOptions {
  targetLanguage?: TranslationLanguage
  providerId?: string
  modelId?: string
}


export type SettingsFocusSection = 'actions' | 'providers'

export interface OpenSettingsOptions {
  focus?: SettingsFocusSection | string
  notice?: string
}

export interface SettingsGuidance {
  focus?: SettingsFocusSection | string
  notice?: string
}

/** One image attached to a user turn. `data` is base64 without the prefix. */
export interface ChatImageAttachment {
  /** Display name shown on the chip ("截图 1"); never sent to the provider. */
  name: string
  mediaType: string
  data: string
}

/** Result of withdrawing a failed question: the session snapshot plus the
 * question and its images, ready to be put back into the composer. */
export interface RetractedAskQuestion {
  snapshot: ResultSessionSnapshot
  question: string
  images: ChatImageAttachment[]
}

export interface WindowTextLensApi {
  getSettings(): Promise<PublicSettings>
  settingsReady?(): Promise<void>
  setSettingsDirty?(dirty: boolean): Promise<void>
  updateSettings(update: SettingsUpdate): Promise<PublicSettings>
  resetResultSize?(): Promise<PublicSettings>
  createProvider?(input: ProviderCreateInput): Promise<PublicSettings>
  updateProvider?(providerId: string, update: ProviderUpdateInput): Promise<PublicSettings>
  deleteProvider?(providerId: string): Promise<PublicSettings>
  setProviderApiKey?(providerId: string, apiKey: string): Promise<PublicSettings>
  clearProviderApiKey?(providerId: string): Promise<PublicSettings>
  /** Settings window only: load a saved provider key for masked display. */
  getProviderApiKey?(providerId: string): Promise<string | null>
  testProviderConnection?(providerId: string): Promise<ConnectionTestResult>
  /** List remote models without writing settings (selective pick). */
  listProviderModels?(providerId: string): Promise<ConnectionTestResult>
  syncProviderModels?(providerId: string): Promise<ProviderModelsSyncResult>
  /** @deprecated Use setProviderApiKey. */
  setApiKey?(apiKey: string): Promise<PublicSettings>
  /** @deprecated Use clearProviderApiKey. */
  clearApiKey?(): Promise<PublicSettings>
  /** @deprecated Use testProviderConnection. */
  testConnection?(): Promise<ConnectionTestResult>
  getAccessibilityStatus(): Promise<AccessibilityStatus>
  requestAccessibility(): Promise<AccessibilityStatus>
  getCurrentSelection?(): Promise<SelectionPayload | null>
  /** Windows-only hidden prepare/visible commit handshake for the toolbar. */
  presentToolbar?(selectionId: string, size: ToolbarSize): Promise<boolean>
  /** Internal Windows-only recovery for an unresponsive singleton toolbar. */
  recoverToolbar?(selectionId: string): Promise<boolean>
  runAction(
    actionId: string,
    cursor?: Point,
    selectionId?: string,
    searchEngineId?: string
  ): Promise<RunActionResult>
  hideToolbar(selectionId?: string): Promise<void>
  /** Floating orb only: open an Ask window that starts without a selection. */
  openAskFromBall?(): Promise<RunActionResult>
  /** Floating orb only: remember where the user dragged it, in screen pixels. */
  moveBall?(x: number, y: number): Promise<void>
  /** Floating orb only: cycle the orb between its small, medium and large sizes. */
  cycleBallSize?(): Promise<void>
  /** The orb's right-click panel. */
  openBallMenu?(): Promise<void>
  /** Shows the panel once its renderer is alive. */
  showBallMenu?(): Promise<void>
  /** Closes the panel from inside itself. */
  closeBallMenu?(): Promise<void>
  /** Settings window only: the orb's own preferences (size, visibility, action). */
  getBallSettings?(): Promise<BallSettings>
  /** Settings window only: apply orb preferences immediately. */
  updateBallSettings?(update: BallSettingsUpdate): Promise<BallSettings>
  /** Settings window only: move the orb back to its default corner. */
  resetBallPosition?(): Promise<void>
  reportToolbarSize(size: ToolbarSize, selectionId?: string): Promise<void>
  beginResultReady(sessionId: string): Promise<ResultSessionSnapshot>
  ackResultReady(ack: ResultReadyAck): Promise<boolean>
  /** Internal result-window reveal handshake. */
  prepareResultReveal?(sessionId: string): Promise<void>
  /** Internal result-window reveal handshake. */
  commitResultReveal?(sessionId: string): Promise<void>
  /** Reports a renderer hydration failure before the result becomes visible. */
  failResultReveal?(sessionId: string, message: string): Promise<void>
  setResultPinned?(sessionId: string, pinned: boolean): Promise<boolean | void>
  setResultPointerInside?(sessionId: string, inside: boolean): Promise<void>
  showResultSelection?(sessionId: string, text: string, cursor: Point): Promise<void>
  /** Result window only: dismiss toolbar opened from an in-result selection. */
  hideResultSelection?(sessionId: string): Promise<void>
  cancelAction(sessionId?: string): Promise<void>
  retryAction(
    sessionId?: string,
    options?: ActionRetryOptions
  ): Promise<RunActionResult>
  /** Result window only: replace the original selection and rerun the action. */
  editResultSource?(sessionId: string, sourceText: string): Promise<RunActionResult>
  continueAction?(
    sessionId: string,
    question: string,
    images?: ChatImageAttachment[]
  ): Promise<RunActionResult>
  copyText(text: string): Promise<void>
  /** Pastes the answer back into the window the selection came from. */
  reinsertResult?(sessionId: string, text: string): Promise<'pasted' | 'copied'>
  listRequestLog?(limit?: number): Promise<RequestLogEntry[]>
  clearRequestLog?(): Promise<void>
  openExternal(url: string): Promise<void>
  openSettings?(options?: OpenSettingsOptions): Promise<void>
  /** Settings window only: consume one-shot open guidance (focus + notice). */
  takeSettingsGuidance?(): Promise<SettingsGuidance | null>
  hideResult?(sessionId?: string): Promise<void>
  closeResult(sessionId?: string): Promise<void>
  /** Settings window only: newest-first locally stored results. */
  listResultHistory?(limit?: number): Promise<ResultHistoryEntry[]>
  /** Settings window only: delete one stored result; false when already gone. */
  deleteResultHistoryEntry?(id: string): Promise<boolean>
  /** Settings window only: open one stored result in a result window. */
  openResultHistory?(id: string): Promise<string>
  /** Settings window only: pin or unpin one stored result. */
  setResultHistoryPinned?(id: string, pinned: boolean): Promise<ResultHistoryEntry>
  /** Settings window only: export one stored result as Markdown. */
  exportResultHistoryEntry?(id: string): Promise<string>
  /** Settings window only: copy one stored result to the system clipboard. */
  copyResultHistoryEntry?(id: string): Promise<void>
  /** Settings window only: delete every stored result. */
  clearResultHistory?(): Promise<void>
  /** Result window only: newest-first locally stored Ask conversations. */
  listAskConversations?(): Promise<AskConversationSummary[]>
  /** Result window only: conversations evicted into the archive. */
  listArchivedAskConversations?(): Promise<AskConversationSummary[]>
  /** Result window only: id of the record this window currently updates. */
  currentAskConversation?(): Promise<string | null>
  /** Result window only: delete one stored Ask conversation. */
  deleteAskConversation?(id: string): Promise<boolean>
  /** Result window only: delete one archived conversation. */
  deleteArchivedAskConversation?(id: string): Promise<boolean>
  /** Result window only: delete every stored Ask conversation and its images. */
  clearAskConversations?(): Promise<void>
  /** Result window only: export one conversation; returns the written folder. */
  exportAskConversation?(id: string): Promise<string>
  /** Result window only: export every conversation; returns the written folder. */
  exportAskConversations?(): Promise<string>
  /** Result window only: open the folder of conversations evicted by the cap. */
  openAskArchive?(): Promise<void>
  /** Result window only: switch the current window to a stored conversation. */
  loadAskConversation?(sessionId: string, conversationId: string): Promise<ResultSessionSnapshot>
  /** Result window only: restore an archived conversation, then load it. */
  restoreArchivedAskConversation?(
    sessionId: string,
    conversationId: string
  ): Promise<ResultSessionSnapshot>
  /** Result window only: rename a stored Ask conversation. */
  renameAskConversation?(id: string, title: string): Promise<AskConversationSummary>
  /** Result window only: pin or unpin a stored Ask conversation. */
  setAskConversationPinned?(id: string, pinned: boolean): Promise<AskConversationSummary>
  /** Result window only: clear this window back to a fresh conversation. */
  resetAskConversation?(sessionId: string): Promise<ResultSessionSnapshot>
  /** Result window only: withdraw the last question into the composer. */
  retractAskQuestion?(sessionId: string): Promise<RetractedAskQuestion>
  quitApp?(): Promise<void>
  onSelection(listener: (selection: SelectionPayload) => void): Unsubscribe
  onActionEvent(listener: (event: ActionStreamEvent) => void): Unsubscribe
  onSettingsChanged(listener: (settings: PublicSettings) => void): Unsubscribe
  onSettingsCloseRequested?(listener: () => void): Unsubscribe
  onSettingsGuidance?(listener: (guidance: SettingsGuidance) => void): Unsubscribe
  /**
   * Native pointer movement for the non-activating selection toolbar.
   * Optional so a renderer can still hot-reload against an older backend.
   */
  onToolbarPointer?(listener: (event: ToolbarPointerEvent) => void): Unsubscribe
  /**
   * Native force-dismiss of the selection toolbar (outside click / Escape).
   * Optional so a renderer can still hot-reload against an older backend.
   */
  onToolbarDismissed?(listener: (payload: ToolbarDismissedEvent) => void): Unsubscribe
}

declare global {
  interface Window {
    textLens: WindowTextLensApi
    /** @deprecated Use textLens. */
    selectionBar: WindowTextLensApi
  }
}
