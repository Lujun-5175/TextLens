import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'

import type { RefObject } from 'react'

export interface AnswerSearchProps {
  scrollRef: RefObject<HTMLDivElement | null>
  /** Search is only meaningful once the answer has settled. */
  enabled: boolean
  /** A new answer closes the current find session. */
  contentKey: string
}

const MAX_MATCHES = 500

/**
 * Blocks whose text is prose or code worth finding. The outline uses the same
 * idea: a match may span inline elements inside one block, but never across
 * two paragraphs. `result-turn__content` covers the user's question bubble and
 * `result-original__content` covers the source panel.
 */
const BLOCK_SELECTOR =
  'p, li, h1, h2, h3, h4, blockquote, pre, td, th, .result-turn__content, .result-original__content, .stream-plain-text'

/** UI chrome and secondary surfaces are not part of the searchable answer. */
const SKIP_SELECTOR =
  'button, script, style, noscript, textarea, input, select, .markdown-code-block__bar, .markdown-svg, .result-turn__actions, .result-turn__attachments, .result-thinking, .answer-toc'

interface TextEntry {
  node: Text
  start: number
  end: number
}

interface BlockText {
  text: string
  entries: TextEntry[]
}

interface HighlightRegistryLike {
  set(name: string, value: unknown): void
  delete(name: string): void
}

type HighlightConstructor = new (...ranges: Range[]) => unknown

function highlightApi(): {
  registry: HighlightRegistryLike
  Constructor: HighlightConstructor
} | null {
  const registry =
    typeof CSS === 'undefined'
      ? undefined
      : (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights
  const Constructor = (globalThis as unknown as { Highlight?: HighlightConstructor }).Highlight
  return registry && Constructor ? { registry, Constructor } : null
}

function clearHighlights(): void {
  const api = highlightApi()
  api?.registry.delete('textlens-find')
  api?.registry.delete('textlens-find-active')
}

function applyHighlights(matches: Range[], activeIndex: number): void {
  const api = highlightApi()
  if (!api) return
  clearHighlights()
  if (matches.length === 0) return
  const active = matches[activeIndex]
  const others = matches.filter((_, index) => index !== activeIndex)
  if (others.length > 0) {
    api.registry.set('textlens-find', new api.Constructor(...others))
  }
  if (active) {
    api.registry.set('textlens-find-active', new api.Constructor(active))
  }
}

function rangeFor(entries: TextEntry[], start: number, end: number): Range | null {
  const startEntry = entries.find((entry) => start >= entry.start && start < entry.end)
  const endEntry = entries.find((entry) => end - 1 >= entry.start && end - 1 < entry.end)
  if (!startEntry || !endEntry) return null
  const range = document.createRange()
  range.setStart(startEntry.node, start - startEntry.start)
  range.setEnd(endEntry.node, end - endEntry.start)
  return range
}

/**
 * Finds matches inside one block at a time, flattening its inline text nodes so
 * a term split by <strong>/<code> is still found once. Blocks never overlap, so
 * a list item with a <p> does not produce duplicate highlights.
 */
function findMatches(
  root: HTMLElement,
  query: string
): { matches: Range[]; limitReached: boolean } {
  const blocks = new Map<HTMLElement, BlockText>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement
      if (!parent || parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT
      const block = parent.closest<HTMLElement>(BLOCK_SELECTOR)
      if (!block || !root.contains(block)) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    }
  })

  let next = walker.nextNode()
  while (next) {
    const node = next as Text
    const block = node.parentElement?.closest<HTMLElement>(BLOCK_SELECTOR)
    if (block && node.nodeValue) {
      let entry = blocks.get(block)
      if (!entry) {
        entry = { text: '', entries: [] }
        blocks.set(block, entry)
      }
      const start = entry.text.length
      entry.text += node.nodeValue
      entry.entries.push({ node, start, end: entry.text.length })
    }
    next = walker.nextNode()
  }

  const needle = query.toLocaleLowerCase()
  const matches: Range[] = []
  let limitReached = false
  for (const block of blocks.values()) {
    const haystack = block.text.toLocaleLowerCase()
    let from = 0
    while (from <= haystack.length) {
      const index = haystack.indexOf(needle, from)
      if (index < 0) break
      if (matches.length >= MAX_MATCHES) {
        limitReached = true
        break
      }
      const range = rangeFor(block.entries, index, index + needle.length)
      if (range) matches.push(range)
      from = index + Math.max(1, needle.length)
    }
    if (limitReached) break
  }
  return { matches, limitReached }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function AnswerSearch({
  scrollRef,
  enabled,
  contentKey
}: AnswerSearchProps): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Range[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [limitReached, setLimitReached] = useState(false)
  const [contentRevision, setContentRevision] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const openRef = useRef(open)
  openRef.current = open

  const closeSearch = useCallback((focusPrevious: boolean): void => {
    setOpen(false)
    setMatches([])
    setActiveIndex(0)
    setLimitReached(false)
    clearHighlights()
    if (!focusPrevious) return
    const previous = previousFocusRef.current
    window.requestAnimationFrame(() => {
      if (previous?.isConnected) previous.focus()
    })
  }, [])

  useEffect(() => {
    if (!enabled && openRef.current) closeSearch(false)
  }, [closeSearch, enabled])

  useEffect(() => {
    if (openRef.current) closeSearch(false)
    // A new answer replaces every range; starting a fresh find is safer than
    // leaving the bar pointing at the previous answer's text.
  }, [closeSearch, contentKey])

  useEffect(() => {
    if (!enabled) return
    const handleKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.key.toLowerCase() !== 'f') return
      event.preventDefault()
      if (!openRef.current) {
        previousFocusRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null
        setOpen(true)
      } else {
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [enabled])

  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (!open) return
    const root = scrollRef.current
    if (!root) return
    let timer: number | null = null
    const observer = new MutationObserver(() => {
      if (timer !== null) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = null
        setContentRevision((current) => current + 1)
      }, 150)
    })
    observer.observe(root, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [open, scrollRef])

  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) {
      setMatches([])
      setActiveIndex(0)
      setLimitReached(false)
      return
    }
    const timer = window.setTimeout(() => {
      const root = scrollRef.current
      if (!root) return
      const result = findMatches(root, trimmed)
      setMatches(result.matches)
      setActiveIndex(0)
      setLimitReached(result.limitReached)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [contentRevision, open, query, scrollRef])

  useEffect(() => {
    if (!open) {
      clearHighlights()
      return
    }
    applyHighlights(matches, activeIndex)
    const active = matches[activeIndex]
    const root = scrollRef.current
    if (active && root && typeof active.getBoundingClientRect === 'function') {
      const rect = active.getBoundingClientRect()
      const top =
        rect.top - root.getBoundingClientRect().top + root.scrollTop - 96
      if (typeof root.scrollTo === 'function') {
        root.scrollTo({
          top: Math.max(0, top),
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        })
      } else {
        root.scrollTop = Math.max(0, top)
      }
    }
    return () => clearHighlights()
  }, [activeIndex, matches, open, scrollRef])

  const move = useCallback(
    (delta: number): void => {
      if (matches.length === 0) return
      setActiveIndex((current) => (current + delta + matches.length) % matches.length)
    },
    [matches.length]
  )

  if (!open) return null

  const countLabel = query.trim()
    ? `${matches.length === 0 ? 0 : activeIndex + 1} / ${matches.length}${limitReached ? '+' : ''}`
    : ''

  return (
    <div className="answer-search" role="search" aria-label="文内搜索">
      <Search className="answer-search__icon" size={14} aria-hidden="true" />
      <input
        ref={inputRef}
        className="answer-search__input"
        type="search"
        aria-label="搜索答案"
        placeholder="在对话中搜索…"
        maxLength={200}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Enter during Chinese/Japanese IME composition commits the candidate;
          // it must not advance to the next match.
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            closeSearch(true)
            return
          }
          if (event.key !== 'Enter') return
          event.preventDefault()
          move(event.shiftKey ? -1 : 1)
        }}
      />
      <span className="answer-search__count" aria-live="polite">
        {countLabel}
      </span>
      <button
        type="button"
        className="answer-search__button"
        aria-label="上一个匹配"
        title="上一个匹配 (Shift+Enter)"
        disabled={matches.length === 0}
        onClick={() => move(-1)}
      >
        <ChevronUp size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="answer-search__button"
        aria-label="下一个匹配"
        title="下一个匹配 (Enter)"
        disabled={matches.length === 0}
        onClick={() => move(1)}
      >
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="answer-search__button answer-search__close"
        aria-label="关闭搜索"
        title="关闭 (Esc)"
        onClick={() => closeSearch(true)}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}
