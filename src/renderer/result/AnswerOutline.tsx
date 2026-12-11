import { Fragment, useCallback, useEffect, useId, useRef, useState, type JSX } from 'react'
import { ListTree } from 'lucide-react'

import type { RefObject } from 'react'

import { useAnswerOutline } from './useAnswerOutline'

export interface AnswerOutlineProps {
  scrollRef: RefObject<HTMLDivElement | null>
  /** Only a finished answer has stable headings to navigate. */
  enabled: boolean
  /** Changes when a new answer replaces the previous one. */
  contentKey: string
}

/**
 * Right-gutter table of contents for a long answer.
 *
 * The capsule lives outside the 720px reading column so it never covers text.
 * The panel opens into the gutter when there is room, and flips over the
 * answer (or becomes a sheet above the composer) in narrower windows.
 *
 * Questions are the white top-level entries; each answer's headings sit below
 * them in the muted secondary color, so a multi-turn thread reads as a list of
 * questions rather than one flat heading list.
 */
export function AnswerOutline({
  scrollRef,
  enabled,
  contentKey
}: AnswerOutlineProps): JSX.Element | null {
  const { questions, activeKey, progressPercent, scrollable, jumpToKey } =
    useAnswerOutline(scrollRef, enabled, contentKey)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  const panelId = useId()

  const questionCount = questions.filter((question) => question.element && question.text).length
  const headingCount = questions.reduce(
    (total, question) => total + question.headings.length,
    0
  )
  const visible = enabled && scrollable && (questionCount >= 2 || headingCount >= 2)

  const close = useCallback((focusTrigger: boolean): void => {
    setOpen(false)
    if (focusTrigger) {
      window.requestAnimationFrame(() => triggerRef.current?.focus())
    }
  }, [])

  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])

  useEffect(() => {
    if (!open) return
    const handlePointer = (event: PointerEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return
      close(false)
    }
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    document.addEventListener('pointerdown', handlePointer, true)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('pointerdown', handlePointer, true)
      document.removeEventListener('keydown', handleKey)
    }
  }, [close, open])

  useEffect(() => {
    if (!open) {
      wasOpen.current = false
      return
    }
    const list = listRef.current
    if (!list) return
    const active =
      list.querySelector<HTMLElement>('[aria-current="true"]') ??
      list.querySelector<HTMLElement>('button')
    if (!active) return
    list.scrollTop = Math.max(
      0,
      active.offsetTop - list.clientHeight / 2 + active.clientHeight / 2
    )
    if (!wasOpen.current) {
      wasOpen.current = true
      window.requestAnimationFrame(() => active.focus({ preventScroll: true }))
    }
  }, [activeKey, open])

  if (!visible) return null

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const list = listRef.current
    if (!list) return
    const items = Array.from(
      list.querySelectorAll<HTMLButtonElement>('.answer-toc__question, .answer-toc__item')
    )
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      event.key === 'ArrowDown'
        ? Math.min(items.length - 1, Math.max(0, current) + 1)
        : Math.max(0, current - 1)
    event.preventDefault()
    items[next]?.focus()
  }

  return (
    <div className="answer-toc" data-open={open ? 'true' : undefined} ref={rootRef}>
      <button
        ref={triggerRef}
        className="answer-toc__trigger"
        type="button"
        aria-label="打开目录"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        title="目录"
        data-no-drag
        onClick={() => setOpen((current) => !current)}
      >
        <ListTree size={15} aria-hidden="true" />
        <span className="answer-toc__track" aria-hidden="true">
          <span
            className="answer-toc__fill"
            style={{ height: `${progressPercent}%` }}
          />
        </span>
      </button>

      {open && (
        <div
          id={panelId}
          className="answer-toc__panel"
          role="dialog"
          aria-label="答案目录"
        >
          <div className="answer-toc__head">
            <span>目录</span>
            <span>{questionCount > 0 ? `${questionCount} 个问题` : `${headingCount} 节`}</span>
          </div>
          <div
            ref={listRef}
            className="answer-toc__list"
            onKeyDown={handleListKeyDown}
          >
            {questions.map((question) => (
              <Fragment key={question.key}>
                {question.element && question.text && (
                  <button
                    type="button"
                    className="answer-toc__question"
                    aria-current={activeKey === question.key ? 'true' : undefined}
                    title={question.text}
                    onClick={() => {
                      jumpToKey(question.key)
                      close(true)
                    }}
                  >
                    {question.text}
                  </button>
                )}
                {question.headings.map((heading) => (
                  <button
                    key={heading.key}
                    type="button"
                    className={`answer-toc__item answer-toc__item--level-${heading.level}`}
                    aria-current={activeKey === heading.key ? 'true' : undefined}
                    title={heading.text}
                    onClick={() => {
                      jumpToKey(heading.key)
                      close(true)
                    }}
                  >
                    {heading.text}
                  </button>
                ))}
              </Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
