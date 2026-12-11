import { act, renderHook } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isNearScrollBottom, PAUSE_FOLLOW_EVENT, useAutoFollowOutput } from './autoFollowOutput'

let resizeCallback: ResizeObserverCallback | null = null
const disconnect = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  resizeCallback = null
  disconnect.mockReset()
  Object.defineProperty(window, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback
      }
      observe(): void {}
      disconnect = disconnect
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(window, 'ResizeObserver')
})

describe('result auto-follow scrolling', () => {
  it('recognizes whether the user is near the bottom', () => {
    const element = document.createElement('div')
    Object.defineProperties(element, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: { configurable: true, writable: true, value: 250 }
    })
    expect(isNearScrollBottom(element)).toBe(true)
    element.scrollTop = 100
    expect(isNearScrollBottom(element)).toBe(false)
  })

  it('avoids scroll writes while content fits or the viewport is already at the bottom', async () => {
    const scroller = document.createElement('div')
    let height = 100
    let position = 0
    const write = vi.fn((value: number) => { position = value })
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 200 },
      scrollTop: { get: () => position, set: write }
    })
    const scrollRef = createRef<HTMLDivElement>()
    const observedRef = createRef<HTMLDivElement>()
    scrollRef.current = scroller
    observedRef.current = document.createElement('div')
    renderHook(() => useAutoFollowOutput(scrollRef, observedRef))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(write).not.toHaveBeenCalled()
    height = 500
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(write).toHaveBeenCalledExactlyOnceWith(300)
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(write).toHaveBeenCalledOnce()
  })

  it('coalesces resize updates and stops following after the user scrolls away', async () => {
    const scroller = document.createElement('div')
    const observed = document.createElement('div')
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, value: 500 },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: { configurable: true, writable: true, value: 0 }
    })
    const scrollRef = createRef<HTMLDivElement>()
    const observedRef = createRef<HTMLDivElement>()
    scrollRef.current = scroller
    observedRef.current = observed
    const { result } = renderHook(() => useAutoFollowOutput(scrollRef, observedRef))

    // Content grows (ResizeObserver), not the request key, is what starts
    // following. Two notifications before the frame coalesce into one write.
    act(() => {
      resizeCallback?.([], {} as ResizeObserver)
      resizeCallback?.([], {} as ResizeObserver)
    })
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(scroller.scrollTop).toBe(300)

    scroller.scrollTop = 100
    act(() => result.current({ currentTarget: scroller } as never))
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(scroller.scrollTop).toBe(100)
  })

  it('keeps following when the answer grows before its own scroll event lands', async () => {
    const scroller = document.createElement('div')
    const observed = document.createElement('div')
    let height = 500
    let position = 0
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: {
        configurable: true,
        get: () => position,
        set: (value: number) => { position = value }
      }
    })
    const scrollRef = createRef<HTMLDivElement>()
    const observedRef = createRef<HTMLDivElement>()
    scrollRef.current = scroller
    observedRef.current = observed
    const { result } = renderHook(() => useAutoFollowOutput(scrollRef, observedRef))

    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(position).toBe(300)

    // The rAF write at 300 dispatches its scroll event only after another
    // batch has grown the answer; measured at event time the reader looks
    // 300px from the new bottom, which must not stop following.
    height = 800
    act(() => result.current({ currentTarget: scroller } as never))
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(position).toBe(600)
  })

  it('stops following immediately when the answer outline jumps', async () => {
    const scroller = document.createElement('div')
    const observed = document.createElement('div')
    let height = 500
    let position = 300
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: {
        configurable: true,
        get: () => position,
        set: (value: number) => { position = value }
      }
    })
    const scrollRef = createRef<HTMLDivElement>()
    const observedRef = createRef<HTMLDivElement>()
    scrollRef.current = scroller
    observedRef.current = observed
    renderHook(() => useAutoFollowOutput(scrollRef, observedRef))

    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(position).toBe(300)

    act(() => {
      scroller.dispatchEvent(new Event(PAUSE_FOLLOW_EVENT))
    })
    position = 50
    height = 700
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(position).toBe(50)
  })

  it('re-arms following on a new request only when the reader is at the bottom', async () => {
    const scroller = document.createElement('div')
    const observed = document.createElement('div')
    let height = 500
    let position = 300
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, value: 200 },
      scrollTop: {
        configurable: true,
        get: () => position,
        set: (value: number) => { position = value }
      }
    })
    const scrollRef = createRef<HTMLDivElement>()
    const observedRef = createRef<HTMLDivElement>()
    scrollRef.current = scroller
    observedRef.current = observed
    const { result, rerender } = renderHook(
      ({ resetKey }) => useAutoFollowOutput(scrollRef, observedRef, resetKey),
      { initialProps: { resetKey: 'request-1' } }
    )

    // Reader scrolled up: a follow-up must keep their position.
    position = 100
    act(() => result.current({ currentTarget: scroller } as never))
    height = 700
    rerender({ resetKey: 'request-2' })
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(position).toBe(100)

    // Back at the bottom, the next request heals the stuck follow state.
    position = 500
    height = 700
    act(() => result.current({ currentTarget: scroller } as never))
    rerender({ resetKey: 'request-3' })
    height = 900
    act(() => resizeCallback?.([], {} as ResizeObserver))
    await act(async () => vi.advanceTimersByTimeAsync(16))
    expect(position).toBe(700)
  })
})
