import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { RefObject } from 'react'

import { PAUSE_FOLLOW_EVENT } from './autoFollowOutput'

export interface AnswerOutlineHeading {
  key: string
  level: 1 | 2 | 3
  text: string
  element: HTMLElement
  bodyIndex: number
  headingIndex: number
}

export interface AnswerOutlineQuestion {
  key: string
  text: string
  /** The user turn; null for a one-shot answer with no question bubble. */
  element: HTMLElement | null
  groupIndex: number
  headings: AnswerOutlineHeading[]
}

interface AnswerOutlineTarget {
  key: string
  kind: 'question' | 'heading'
  text: string
  element: HTMLElement
  groupIndex: number
  bodyIndex: number
  headingIndex: number
}

export interface AnswerOutlineState {
  questions: AnswerOutlineQuestion[]
  activeKey: string
  progressPercent: number
  /** The conversation is tall enough that a TOC is useful. */
  scrollable: boolean
  jumpToKey(key: string): void
}

function normalizedText(element: HTMLElement | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

function questionText(content: HTMLElement | null): string {
  if (!content) return ''
  const clone = content.cloneNode(true) as HTMLElement
  clone.querySelector('.result-turn__attachments')?.remove()
  const text = normalizedText(clone)
  if (text) return text
  return content.querySelector('.result-turn__attachments') ? '（图片问题）' : ''
}

/**
 * Collects the questions and answer headings of the rendered conversation and
 * keeps the outline's active item in sync with the result window's scroller.
 *
 * Questions become the top-level entries; the h1-h3 headings that follow each
 * question are its children. The last `.markdown-body` used to be the only
 * source, which made every jump in a multi-turn thread land in the newest
 * answer at the bottom. Reading the `.result-turn` sequence instead makes the
 * outline cover the whole thread.
 *
 * Headings are read from the rendered Markdown, not the raw model text, so a
 * fenced code block never contributes a heading. A MutationObserver catches
 * the lazy Markdown chunk and the Live-to-final answer swap without making the
 * stream itself re-parse the outline.
 */
export function useAnswerOutline(
  scrollRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  contentKey: string
): AnswerOutlineState {
  const [questions, setQuestions] = useState<AnswerOutlineQuestion[]>([])
  const [activeKey, setActiveKey] = useState('')
  const [progressPercent, setProgressPercent] = useState(0)
  const [scrollable, setScrollable] = useState(false)
  const targetsRef = useRef<AnswerOutlineTarget[]>([])

  const collect = useCallback(() => {
    const root = scrollRef.current
    if (!root || !enabled) {
      targetsRef.current = []
      setQuestions([])
      setActiveKey('')
      return
    }

    const bodies = Array.from(root.querySelectorAll<HTMLElement>('.markdown-body'))
    const bodyIndexByElement = new Map<HTMLElement, number>()
    bodies.forEach((body, index) => bodyIndexByElement.set(body, index))

    const next: AnswerOutlineQuestion[] = []
    const addHeadings = (body: HTMLElement, group: AnswerOutlineQuestion): void => {
      const bodyIndex = bodyIndexByElement.get(body) ?? 0
      Array.from(body.querySelectorAll<HTMLElement>('h1, h2, h3')).forEach(
        (element, headingIndex) => {
          const text = normalizedText(element)
          if (!text) return
          const tag = element.tagName
          const level: AnswerOutlineHeading['level'] = tag === 'H1' ? 1 : tag === 'H2' ? 2 : 3
          group.headings.push({
            key: `h-${bodyIndex}-${headingIndex}`,
            level,
            text,
            element,
            bodyIndex,
            headingIndex
          })
        }
      )
    }

    let current: AnswerOutlineQuestion | null = null
    for (const turn of Array.from(
      root.querySelectorAll<HTMLElement>('.ask-thread .result-turn')
    )) {
      const role = turn.dataset.role
      if (role === 'user') {
        const text = questionText(turn.querySelector<HTMLElement>('.result-turn__content'))
        current = {
          key: `q-${next.length}`,
          text,
          element: turn,
          groupIndex: next.length,
          headings: []
        }
        next.push(current)
      } else if (role === 'assistant') {
        const body = turn.querySelector<HTMLElement>('.markdown-body')
        if (!body) continue
        if (!current) {
          current = {
            key: `q-${next.length}`,
            text: '',
            element: null,
            groupIndex: next.length,
            headings: []
          }
          next.push(current)
        }
        addHeadings(body, current)
      }
    }

    // A one-shot result has no .result-turn sequence: keep its headings in one
    // anonymous group so the same panel still works.
    if (next.length === 0) {
      const group: AnswerOutlineQuestion = {
        key: 'q-0',
        text: '',
        element: null,
        groupIndex: 0,
        headings: []
      }
      bodies.forEach((body) => addHeadings(body, group))
      if (group.headings.length > 0) next.push(group)
    }

    const targets: AnswerOutlineTarget[] = []
    next.forEach((group) => {
      if (group.element && group.text) {
        targets.push({
          key: group.key,
          kind: 'question',
          text: group.text,
          element: group.element,
          groupIndex: group.groupIndex,
          bodyIndex: -1,
          headingIndex: -1
        })
      }
      group.headings.forEach((heading) => {
        targets.push({
          key: heading.key,
          kind: 'heading',
          text: heading.text,
          element: heading.element,
          groupIndex: group.groupIndex,
          bodyIndex: heading.bodyIndex,
          headingIndex: heading.headingIndex
        })
      })
    })

    targetsRef.current = targets
    setQuestions(next)
    setActiveKey((currentKey) =>
      targets.some((target) => target.key === currentKey)
        ? currentKey
        : (targets[0]?.key ?? '')
    )
  }, [enabled, scrollRef])

  const measure = useCallback(() => {
    const root = scrollRef.current
    if (!root) return
    const maxScroll = root.scrollHeight - root.clientHeight
    // jsdom reports 0/0; treating an unmeasurable container as scrollable lets
    // component tests exercise the outline without a real layout engine.
    const measurable = root.scrollHeight > 0 || root.clientHeight > 0
    setScrollable(!measurable || maxScroll > 80)
    setProgressPercent(
      maxScroll > 0
        ? Math.round(Math.min(1, Math.max(0, root.scrollTop / maxScroll)) * 100)
        : 0
    )

    const targets = targetsRef.current
    if (targets.length === 0) return
    const rootTop = root.getBoundingClientRect().top
    const threshold = root.scrollTop + 32
    let nextKey = targets[0]?.key ?? ''
    for (const target of targets) {
      const top = target.element.getBoundingClientRect().top - rootTop + root.scrollTop
      if (top <= threshold) nextKey = target.key
      else break
    }
    if (maxScroll > 0 && root.scrollTop >= maxScroll - 2) {
      nextKey = targets[targets.length - 1]?.key ?? nextKey
    }
    setActiveKey((current) => (current === nextKey ? current : nextKey))
  }, [scrollRef])

  useEffect(() => {
    if (!enabled) {
      targetsRef.current = []
      setQuestions([])
      setActiveKey('')
      setProgressPercent(0)
      setScrollable(false)
      return
    }
    const root = scrollRef.current
    if (!root) return
    let timer: number | null = null
    let measureFrame: number | null = null
    const schedule = (): void => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        collect()
        if (measureFrame !== null) window.cancelAnimationFrame(measureFrame)
        measureFrame = window.requestAnimationFrame(() => {
          measureFrame = null
          measure()
        })
      }, 120)
    }

    collect()
    const observer = new MutationObserver(schedule)
    observer.observe(root, { childList: true, subtree: true })
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    resizeObserver?.observe(root)

    return () => {
      observer.disconnect()
      resizeObserver?.disconnect()
      if (timer !== null) window.clearTimeout(timer)
      if (measureFrame !== null) window.cancelAnimationFrame(measureFrame)
    }
  }, [collect, contentKey, enabled, measure, scrollRef])

  useLayoutEffect(() => {
    measure()
  }, [measure, questions])

  useEffect(() => {
    if (!enabled) return
    const root = scrollRef.current
    if (!root) return
    let frame: number | null = null
    const onScroll = (): void => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        measure()
      })
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      root.removeEventListener('scroll', onScroll)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [enabled, measure, scrollRef])

  const jumpToKey = useCallback(
    (key: string): void => {
      const root = scrollRef.current
      if (!root) return
      const target = targetsRef.current.find((candidate) => candidate.key === key)
      if (!target) return

      // The answer can re-render between collecting the outline and clicking
      // an item (a lazy Markdown chunk lands, a turn remounts). Re-resolve by
      // position so a detached element never turns the jump into a no-op near
      // the current bottom.
      let element: HTMLElement | null = target.element
      if (!element.isConnected) {
        if (target.kind === 'question') {
          element =
            root.querySelectorAll<HTMLElement>(
              '.ask-thread .result-turn[data-role="user"]'
            )[target.groupIndex] ?? null
        } else {
          const body = root.querySelectorAll<HTMLElement>('.markdown-body')[
            target.bodyIndex
          ]
          const headings = body?.querySelectorAll<HTMLElement>('h1, h2, h3')
          element =
            headings?.[target.headingIndex] ??
            Array.from(headings ?? []).find(
              (candidate) => normalizedText(candidate) === target.text
            ) ??
            null
        }
      }
      if (!element) return

      // A reader-initiated jump must stop the streaming auto-follow before the
      // scroll starts; otherwise a pending follow frame can snap to the bottom.
      root.dispatchEvent(new Event(PAUSE_FOLLOW_EVENT))
      const top =
        element.getBoundingClientRect().top -
        root.getBoundingClientRect().top +
        root.scrollTop -
        24
      const reduceMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (typeof root.scrollTo === 'function') {
        root.scrollTo({
          top: Math.max(0, top),
          behavior: reduceMotion ? 'auto' : 'smooth'
        })
      } else {
        root.scrollTop = Math.max(0, top)
      }
    },
    [scrollRef]
  )

  return { questions, activeKey, progressPercent, scrollable, jumpToKey }
}
