/** The subset of a transcript turn the estimator needs. */
export interface ContextTurn {
  role: 'user' | 'assistant'
  content: string
  attachments?: readonly string[]
}

/**
 * Fallback window when the selected model has no configured `contextWindow`.
 * The per-model setting (Settings → provider rows) replaces it for the ring.
 */
export const MODEL_CONTEXT_WINDOW_TOKENS = 1_000_000

/**
 * Resolves a model's configured context window. Missing, non-finite and
 * nonsensical values fall back to the one-million default instead of drawing
 * a broken percentage.
 */
export function resolveContextWindow(configured?: number): number {
  if (configured === undefined || !Number.isFinite(configured) || configured <= 0) {
    return MODEL_CONTEXT_WINDOW_TOKENS
  }
  return Math.round(configured)
}

/** Provider-specific vision accounting is opaque; this is a rough allowance. */
export const IMAGE_TOKEN_ESTIMATE = 1_000

const CJK_CHARACTER =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/u

export interface ContextUsage {
  tokens: number
  source: 'usage' | 'estimate'
}

export interface ContextUsageInput {
  /** Provider-reported prompt tokens for the last request. */
  usageInputTokens?: number
  /** Provider-reported total tokens (prompt + answer) for that request. */
  usageTotalTokens?: number
  /** Estimated system prompt + selection text for the fallback path. */
  systemTokens?: number
  turns: ReadonlyArray<ContextTurn>
  draft: string
  draftAttachmentCount: number
  questionRetracted?: boolean
}

/**
 * A deliberately simple, conservative estimator: one token per CJK character
 * and one token per four other non-whitespace characters. When the provider
 * has reported input tokens we anchor on that exact value instead.
 */
export function estimateTokenCount(text: string): number {
  let cjk = 0
  let other = 0
  for (const character of text) {
    if (/\s/u.test(character)) continue
    if (CJK_CHARACTER.test(character)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk + other / 4)
}

export function estimateContextUsage({
  usageInputTokens,
  usageTotalTokens,
  systemTokens = 0,
  turns,
  draft,
  draftAttachmentCount,
  questionRetracted
}: ContextUsageInput): ContextUsage {
  const draftTokens =
    estimateTokenCount(draft) + draftAttachmentCount * IMAGE_TOKEN_ESTIMATE

  // Context capacity is the prompt the next request will carry: the last
  // prompt plus the final answer text, not the provider's total. Reasoning
  // models count their hidden thinking in completion tokens and that thinking
  // is not replayed, so total would overstate the context (and make the ring
  // jump by tens of thousands between turns).
  if (
    usageInputTokens !== undefined &&
    usageInputTokens > 0 &&
    !questionRetracted
  ) {
    const lastAssistant = [...turns].reverse().find((turn) => turn.role === 'assistant')
    const answerTokens = lastAssistant ? estimateTokenCount(lastAssistant.content) : 0
    return { tokens: usageInputTokens + answerTokens + draftTokens, source: 'usage' }
  }

  // Some gateways expose only a total. Use it as a fallback; unlike the input
  // count it may include thinking tokens, so it is the less accurate anchor.
  if (
    usageTotalTokens !== undefined &&
    usageTotalTokens > 0 &&
    !questionRetracted
  ) {
    return { tokens: usageTotalTokens + draftTokens, source: 'usage' }
  }

  const historyTokens = turns.reduce(
    (total, turn) =>
      total +
      estimateTokenCount(turn.content) +
      (turn.attachments?.length ?? 0) * IMAGE_TOKEN_ESTIMATE,
    0
  )
  return {
    tokens: systemTokens + historyTokens + draftTokens,
    source: 'estimate'
  }
}

/**
 * Compact display used by the hover card, e.g. 40.2万 / 100万.
 */
export function formatCompactTokenCount(value: number): string {
  const tokens = Math.max(0, Math.trunc(Number.isFinite(value) ? value : 0))
  if (tokens >= 100_000_000) return `${trimTrailingZero(tokens / 100_000_000)}亿`
  if (tokens >= 10_000) return `${trimTrailingZero(tokens / 10_000)}万`
  return tokens.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function formatContextPercent(usedTokens: number, limitTokens: number): string {
  if (!Number.isFinite(usedTokens) || !Number.isFinite(limitTokens) || limitTokens <= 0) {
    return '0%'
  }
  const percent = Math.min(100, Math.max(0, (usedTokens / limitTokens) * 100))
  return `${trimTrailingZero(percent)}%`
}

function trimTrailingZero(value: number): string {
  return value.toFixed(1).replace(/\.0$/u, '')
}
