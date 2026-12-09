/**
 * One stored Ask conversation, as listed by the history menu.
 * The full record (turns and image files) stays native; the renderer only
 * needs enough to render the list.
 */
export interface AskConversationSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  providerId: string
  modelId: string
  turnCount: number
  hasImages: boolean
  pinned: boolean
}
