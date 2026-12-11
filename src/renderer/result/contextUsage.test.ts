import {
  MODEL_CONTEXT_WINDOW_TOKENS,
  estimateContextUsage,
  estimateTokenCount,
  formatCompactTokenCount,
  formatContextPercent,
  resolveContextWindow
} from './contextUsage'

describe('estimateTokenCount', () => {
  it('counts CJK characters as tokens and ASCII at four characters per token', () => {
    expect(estimateTokenCount('你好世界')).toBe(4)
    expect(estimateTokenCount('hello world')).toBe(3)
    expect(estimateTokenCount('')).toBe(0)
    expect(estimateTokenCount('a\nb\tc')).toBe(1)
  })
})

describe('estimateContextUsage', () => {
  const turns = [
    { role: 'user' as const, content: '你好', attachments: [] },
    { role: 'assistant' as const, content: '回答', attachments: [] }
  ]

  it('anchors on provider input tokens and adds the last answer and draft', () => {
    expect(
      estimateContextUsage({
        usageInputTokens: 1_000,
        turns,
        draft: '继续',
        draftAttachmentCount: 1
      })
    ).toEqual({ tokens: 2_004, source: 'usage' })
  })

  it('uses input tokens plus the final answer even when the provider total is larger', () => {
    expect(
      estimateContextUsage({
        usageInputTokens: 1_000,
        usageTotalTokens: 3_000,
        turns,
        draft: '继续',
        draftAttachmentCount: 0
      })
    ).toEqual({ tokens: 1_004, source: 'usage' })
  })

  it('does not count thinking tokens that will not be replayed', () => {
    // A reasoning-heavy turn can report 30k total while its final answer is
    // short; the next context only carries the 2k prompt and that answer.
    expect(
      estimateContextUsage({
        usageInputTokens: 2_000,
        usageTotalTokens: 31_423,
        turns: [
          { role: 'user' as const, content: '画一个svg', attachments: [] },
          { role: 'assistant' as const, content: '下面是一个示例。', attachments: [] }
        ],
        draft: '',
        draftAttachmentCount: 0
      })
    ).toEqual({ tokens: 2_008, source: 'usage' })
  })

  it('falls back to provider total tokens when input tokens are unavailable', () => {
    expect(
      estimateContextUsage({
        usageTotalTokens: 3_000,
        turns,
        draft: '继续',
        draftAttachmentCount: 0
      })
    ).toEqual({ tokens: 3_002, source: 'usage' })
  })

  it('includes the system prompt in the local fallback', () => {
    expect(
      estimateContextUsage({
        systemTokens: 500,
        turns,
        draft: '继续',
        draftAttachmentCount: 0
      })
    ).toEqual({ tokens: 506, source: 'estimate' })
  })

  it('falls back to a local estimate when usage is unavailable', () => {
    expect(
      estimateContextUsage({
        turns: [{ ...turns[0]!, attachments: ['截图.png'] }, turns[1]!],
        draft: '继续',
        draftAttachmentCount: 0
      })
    ).toEqual({ tokens: 1_006, source: 'estimate' })
  })

  it('ignores stale usage after the last question is retracted', () => {
    expect(
      estimateContextUsage({
        usageInputTokens: 1_000,
        turns,
        draft: '继续',
        draftAttachmentCount: 0,
        questionRetracted: true
      })
    ).toEqual({ tokens: 6, source: 'estimate' })
  })
})

describe('resolveContextWindow', () => {
  it('uses the configured model window and falls back to one million', () => {
    expect(resolveContextWindow(200_000)).toBe(200_000)
    expect(resolveContextWindow(1_048_576)).toBe(1_048_576)
    expect(resolveContextWindow()).toBe(MODEL_CONTEXT_WINDOW_TOKENS)
    expect(resolveContextWindow(0)).toBe(MODEL_CONTEXT_WINDOW_TOKENS)
    expect(resolveContextWindow(-1)).toBe(MODEL_CONTEXT_WINDOW_TOKENS)
    expect(resolveContextWindow(Number.NaN)).toBe(MODEL_CONTEXT_WINDOW_TOKENS)
  })
})

describe('compact context formatting', () => {  it.each([
    [0, '0'],
    [999, '999'],
    [1_234, '1,234'],
    [12_345, '1.2万'],
    [402_000, '40.2万'],
    [1_000_000, '100万'],
    [150_000_000, '1.5亿']
  ])('formats %i tokens as %s', (tokens, expected) => {
    expect(formatCompactTokenCount(tokens)).toBe(expected)
  })

  it.each([
    [0, 1_000_000, '0%'],
    [402_000, 1_000_000, '40.2%'],
    [1_200_000, 1_000_000, '100%'],
    [1, 0, '0%']
  ])('formats %i/%i as %s', (used, limit, expected) => {
    expect(formatContextPercent(used, limit)).toBe(expected)
  })
})
