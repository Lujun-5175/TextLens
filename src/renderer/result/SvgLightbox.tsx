import { useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export interface SvgLightboxProps {
  html: string
  title?: string
  description?: string
  copyLabel: string
  copyState: 'idle' | 'copied' | 'failed'
  onCopy(): void
  onClose(): void
}

/**
 * A larger, scrollable view of the answer's sanitized inline SVG.
 *
 * It is portalled to <body> on purpose: the result window clips its contents
 * with overflow:hidden and a rounded clip-path, so an in-place fixed overlay
 * would lose its corners and any scroll area that reached the window edge.
 * The zoom is expressed as the stage's width, not a transform, so the canvas
 * scrolls over the enlarged drawing instead of merely painting it outside a
 * stale layout box.
 */
export function SvgLightbox({
  html,
  title,
  description,
  copyLabel,
  copyState,
  onCopy,
  onClose
}: SvgLightboxProps): JSX.Element {
  const [zoom, setZoom] = useState(1)
  const overlayRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === 'Tab') {
        const dialog = dialogRef.current
        if (!dialog) return
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>('button:not(:disabled)')
        )
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (!first || !last) return
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  useEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    // The canvas itself scrolls; only stop wheel events that land on the
    // backdrop from scrolling the answer behind the modal.
    const handleWheel = (event: WheelEvent): void => {
      if (event.target === overlay) event.preventDefault()
    }
    overlay.addEventListener('wheel', handleWheel, { passive: false })
    return () => overlay.removeEventListener('wheel', handleWheel)
  }, [])

  return createPortal(
    <div
      className="svg-lightbox"
      ref={overlayRef}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="svg-lightbox__dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title || '配图'}
      >
        <div className="svg-lightbox__head">
          <div className="svg-lightbox__title">
            {title || '配图'}
            {description && <div className="svg-lightbox__desc">{description}</div>}
          </div>
          <button
            ref={closeRef}
            className="icon-button svg-lightbox__close"
            type="button"
            aria-label="关闭配图"
            title="关闭"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="svg-lightbox__canvas">
          <div
            className="svg-lightbox__stage"
            style={{ width: `${zoom * 100}%` }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>

        <div className="svg-lightbox__foot">
          <button
            type="button"
            className="svg-lightbox__action"
            data-copy-state={copyState}
            aria-label={copyLabel}
            onClick={onCopy}
          >
            {copyLabel}
          </button>
          <span className="svg-lightbox__spacer" />
          <button
            type="button"
            className="svg-lightbox__action"
            aria-label="缩小"
            title="缩小"
            disabled={zoom <= 1}
            onClick={() => setZoom((current) => Math.max(1, current - 0.5))}
          >
            −
          </button>
          <span className="svg-lightbox__zoom">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="svg-lightbox__action"
            aria-label="放大"
            title="放大"
            disabled={zoom >= 3}
            onClick={() => setZoom((current) => Math.min(3, current + 0.5))}
          >
            ＋
          </button>
          <button
            type="button"
            className="svg-lightbox__action"
            title="适应窗口"
            onClick={() => setZoom(1)}
          >
            适应
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
