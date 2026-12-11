import { useCallback, useEffect, useRef, type RefObject, type UIEvent } from 'react'

const BOTTOM_THRESHOLD_PX = 64

/** A reader-initiated jump (answer outline) must stop following immediately. */
export const PAUSE_FOLLOW_EVENT = 'textlens:pause-follow'

export function isNearScrollBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < BOTTOM_THRESHOLD_PX
}

export function useAutoFollowOutput(
  scrollRef: RefObject<HTMLDivElement | null>,
  observedRef: RefObject<HTMLDivElement | null>,
  resetKey: string | null = null
): (event: UIEvent<HTMLDivElement>) => void {
  const followingRef = useRef(true)
  // Where our own follow write left the scroller. A scroll event at or below
  // this position is content growth, not the reader moving away: the geometry
  // at event time can already include a grown answer, which used to look like
  // "scrolled up" and silently disabled following for the rest of the window.
  const followedPositionRef = useRef<number | null>(null)
  const lastResetKeyRef = useRef(resetKey)
  const frameRef = useRef<number | null>(null)

  const scrollToBottom = useCallback((): void => {
    if (frameRef.current !== null) return
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      const element = scrollRef.current
      if (element && followingRef.current) {
        const bottom = Math.max(0, element.scrollHeight - element.clientHeight)
        // Wrapped lines can notify repeatedly without changing scroll position.
        // Avoid redundant scroll writes and the resulting scroll events/layout.
        if (Math.abs(element.scrollTop - bottom) > 1) {
          element.scrollTop = bottom
          followedPositionRef.current = bottom
        }
      }
    })
  }, [scrollRef])

  useEffect(() => {
    // A new request must not yank a reader who scrolled up, but it re-arms a
    // follow state that was lost to a false negative while they were reading
    // at the bottom. This only updates intent; it never moves the viewport.
    // Mount is excluded: a restored conversation can already be tall before
    // its first paint, and it should open at the bottom.
    if (lastResetKeyRef.current === resetKey) return
    lastResetKeyRef.current = resetKey
    const element = scrollRef.current
    if (!element) return
    followingRef.current = isNearScrollBottom(element)
    followedPositionRef.current = null
  }, [resetKey, scrollRef])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const pause = (): void => {
      followingRef.current = false
      followedPositionRef.current = null
    }
    element.addEventListener(PAUSE_FOLLOW_EVENT, pause)
    return () => element.removeEventListener(PAUSE_FOLLOW_EVENT, pause)
  }, [scrollRef])

  useEffect(() => {
    const observed = observedRef.current
    const scroll = scrollRef.current
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(scrollToBottom)
    if (observed) observer.observe(observed)
    // The composer grows and shrinks the viewport without changing the inner
    // height; follow that too so "at the bottom" stays true.
    if (scroll && scroll !== observed) observer.observe(scroll)
    return () => observer.disconnect()
  }, [observedRef, scrollRef, scrollToBottom])

  useEffect(() => () => {
    if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current)
  }, [])

  return useCallback((event: UIEvent<HTMLDivElement>): void => {
    const element = event.currentTarget
    const followed = followedPositionRef.current
    if (followed !== null && element.scrollTop >= followed - 1) {
      // At or below where we last left it: our write or content growth. Keep
      // following even if the answer has grown past the old bottom.
      followingRef.current = true
      return
    }
    followingRef.current = isNearScrollBottom(element)
  }, [])
}
