import { useEffect, useId, useRef, useState, type JSX } from 'react'

import {
  formatCompactTokenCount,
  formatContextPercent
} from './contextUsage'

const RADIUS = 8
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

export interface ContextRingProps {
  usedTokens: number
  limitTokens: number
  source?: 'usage' | 'estimate'
}

/**
 * A small theme-token ring above the composer. Clicking it opens one compact
 * usage card; a second click, an outside click or Escape closes it.
 */
export function ContextRing({
  usedTokens,
  limitTokens,
  source = 'estimate'
}: ContextRingProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverId = useId()
  const ratio = limitTokens > 0
    ? Math.min(1, Math.max(0, usedTokens / limitTokens))
    : 0
  const percent = ratio * 100
  const dashOffset = CIRCUMFERENCE * (1 - ratio)
  const label = `${formatCompactTokenCount(usedTokens)}/${formatCompactTokenCount(limitTokens)}（${formatContextPercent(usedTokens, limitTokens)}）`

  useEffect(() => {
    if (!open) return

    const closeOnOutsidePress = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // Dismiss only this card. Without consuming the event, the result
      // window's Escape handler closes the whole window and loses the draft.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }

    document.addEventListener('mousedown', closeOnOutsidePress)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', closeOnOutsidePress)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  return (
    <div className="result-context" data-testid="context-ring" ref={rootRef}>
      <button
        ref={triggerRef}
        className="result-context__trigger"
        type="button"
        aria-label="查看上下文容量"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={
          source === 'usage'
            ? '上下文容量（上次输入 + 已生成回答，不含思考过程）'
            : '上下文容量（本地估算）'
        }
        onClick={() => setOpen((current) => !current)}
      >
        <svg className="result-context__ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="result-context__track" cx="10" cy="10" r={RADIUS} />
          <circle
            className="result-context__progress"
            cx="10"
            cy="10"
            r={RADIUS}
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 10 10)"
          />
        </svg>
      </button>
      {open && (
        <div
          id={popoverId}
          className="result-context__popover"
          role="tooltip"
          data-testid="context-popover"
        >
          <div className="result-context__head">
            <span>上下文容量</span>
            <span className="result-context__value" data-testid="context-value">
              {label}
            </span>
          </div>
          <div
            className="result-context__bar"
            role="progressbar"
            aria-label="上下文容量"
            aria-valuemin={0}
            aria-valuemax={limitTokens}
            aria-valuenow={Math.min(Math.max(usedTokens, 0), limitTokens)}
          >
            <span
              className="result-context__bar-fill"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
