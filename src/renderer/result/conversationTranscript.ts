import { countUnicodeScalars } from '../../shared'

export type TranscriptRole = 'user' | 'assistant'

export interface TranscriptTurn {
  id: string
  role: TranscriptRole
  content: string
  /** Display names of pasted image attachments on this turn. Pixels are never
      part of the transcript; the names render as a separately styled line. */
  attachments?: string[]
  /** Optimistic assistant placeholder shown between sending and the native
      `started` event. The store still holds the previous answer then, so this
      bubble must not render it as if it belonged to the new question. */
  awaitingStart?: boolean
  streaming: boolean
  /** Unicode scalar count of `content`. Streaming patches supply it from the
      event store so per-frame renders stay O(1); absent values fall
      back to a one-shot scan at render time. */
  scalarCount?: number
}

function nextTurnId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `turn-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function isAskAction(kind: string | undefined): boolean {
  return kind === 'ask'
}

export function appendUserTurn(
  turns: TranscriptTurn[],
  question: string,
  attachments: string[] = []
): TranscriptTurn[] {
  const content = question.trim()
  // An image-only question still produces a turn: the names tell the user
  // what was sent, and the native transcript carries the same shape.
  if (!content && attachments.length === 0) return turns
  return [
    ...turns,
    {
      id: nextTurnId(),
      role: 'user',
      content,
      ...(attachments.length > 0 ? { attachments } : {}),
      streaming: false
    }
  ]
}

export function beginAssistantTurn(
  turns: TranscriptTurn[],
  turnId: string,
  awaitingStart = false
): TranscriptTurn[] {
  return [
    ...turns,
    {
      id: turnId,
      role: 'assistant',
      content: '',
      ...(awaitingStart ? { awaitingStart: true } : {}),
      streaming: true
    }
  ]
}

export function transcriptToPlainText(turns: TranscriptTurn[]): string {
  return turns
    .filter((turn) => (
      turn.content.trim().length > 0 || (turn.attachments?.length ?? 0) > 0
    ))
    .map((turn) => {
      const lines = [turn.content.trim()]
      if (turn.attachments?.length) lines.push(`（图片：${turn.attachments.join('、')}）`)
      return `${turn.role === 'user' ? '你' : 'AI'}：\n${lines.filter(Boolean).join('\n')}`
    })
    .join('\n\n')
}

export function patchStreamingAssistant(
  turns: TranscriptTurn[],
  content: string,
  streaming: boolean,
  scalarCount?: number
): TranscriptTurn[] {
  if (turns.length === 0) return turns
  let lastAssistantIndex = -1
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index]?.role === 'assistant') {
      lastAssistantIndex = index
      break
    }
  }
  if (lastAssistantIndex < 0) return turns
  const current = turns[lastAssistantIndex]
  if (!current) return turns
  if (current.content === content && current.streaming === streaming) return turns
  // A restored conversation arrives as transcript turns with an empty
  // snapshot content. Do not erase the answer that is already on screen.
  if (
    content.length === 0 &&
    !streaming &&
    current.streaming === false &&
    current.content.length > 0
  ) {
    return turns
  }
  const next = turns.slice()
  next[lastAssistantIndex] = {
    ...current,
    content,
    streaming,
    scalarCount: scalarCount ?? countUnicodeScalars(content),
    // Once real content arrives the request has started; the previous
    // answer can no longer be mistaken for this turn.
    ...(current.awaitingStart ? { awaitingStart: undefined } : {})
  }
  return next
}

/** Hydration and batched terminal events use the complete answer, even when
 * React never rendered the streaming state or an intermediate frame. */
export function reconcileTranscriptContent(
  turns: TranscriptTurn[],
  content: string,
  streaming: boolean,
  requestId: string | null,
  scalarCount: number
): TranscriptTurn[] {
  const base = content && !turns.some((turn) => turn.role === 'assistant')
    ? beginAssistantTurn(turns, `${requestId ?? 'restored'}:assistant`)
    : turns
  return patchStreamingAssistant(base, content, streaming, scalarCount)
}
