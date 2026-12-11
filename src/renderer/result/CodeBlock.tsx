import {
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type JSX,
  type ReactElement,
  type ReactNode
} from 'react'
import type { ExtraProps } from 'react-markdown'

import { SvgLightbox } from './SvgLightbox'
import { renderSvgBlock } from './svgBlock'

type PreProps = ComponentPropsWithoutRef<'pre'> & ExtraProps

type CopyState = 'idle' | 'copied' | 'failed'

/** Long enough to read, short enough that the label never looks stuck. */
const COPY_FEEDBACK_MS = 1_500

const COPY_LABELS: Record<CopyState, string> = {
  idle: '复制代码',
  copied: '已复制',
  failed: '复制失败'
}

/** Short visible labels for the code block bar; the aria-label stays explicit. */
const COPY_TEXT: Record<CopyState, string> = {
  idle: '复制',
  copied: '已复制',
  failed: '复制失败'
}

/** The figure's copy control copies the model's raw SVG, not the rendered DOM. */
const SVG_COPY_LABELS: Record<CopyState, string> = {
  idle: '复制 SVG',
  copied: '已复制',
  failed: '复制失败'
}

/**
 * Flattens React nodes back into plain text. Highlighting replaces the single
 * text child of `<code>` with dozens of `<span class="hljs-*">` elements, so a
 * shallow read of `children` would only ever copy the gaps between tokens.
 */
function textContentOf(node: ReactNode): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContentOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return textContentOf(node.props.children)
  }
  return ''
}

/** Reads the text of the `<code>` child a fenced block always renders. */
function codeTextOf(children: ReactNode): string {
  const child = Array.isArray(children)
    ? children.find((entry) => isValidElement(entry))
    : children

  if (isValidElement<{ children?: ReactNode }>(child) && child.type === 'code') {
    return textContentOf(child.props.children)
  }

  return textContentOf(children)
}

/** The `<code>` element of a fenced block, if there is one. */
function codeElementOf(
  children: ReactNode
): ReactElement<{ className?: string; children?: ReactNode }> | null {
  const child = Array.isArray(children)
    ? children.find((entry) => isValidElement(entry))
    : children
  return isValidElement<{ className?: string; children?: ReactNode }>(child) &&
    child.type === 'code'
    ? child
    : null
}

/** The language token from `language-svg` / `hljs language-svg`. */
function codeLanguageOf(children: ReactNode): string | null {
  const className = codeElementOf(children)?.props.className ?? ''
  const match = /(?:^|\s)language-([\w-]+)/.exec(className)
  return match?.[1]?.toLowerCase() ?? null
}

/**
 * Replaces the default `<pre>` so every fenced code block gets a copy control.
 * The copy path is the result window's existing clipboard IPC; a rejected or
 * unavailable bridge is reported as failure instead of a fake success.
 */
export function MarkdownPre({ children, node: _node, ...rest }: PreProps): JSX.Element {
  const [copyState, setCopyState] = useState<CopyState>('idle')
  const [showSource, setShowSource] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const zoomButtonRef = useRef<HTMLButtonElement>(null)
  const sourcePanelId = useId()
  const code = codeTextOf(children)
  const language = codeLanguageOf(children)
  const svg = useMemo(
    () => (language === 'svg' ? renderSvgBlock(code) : null),
    [code, language]
  )

  useEffect(
    () => () => {
      if (resetTimer.current !== null) clearTimeout(resetTimer.current)
    },
    []
  )

  const flash = useCallback((state: CopyState) => {
    if (resetTimer.current !== null) clearTimeout(resetTimer.current)
    setCopyState(state)
    resetTimer.current = setTimeout(() => {
      resetTimer.current = null
      setCopyState('idle')
    }, COPY_FEEDBACK_MS)
  }, [])

  const copy = useCallback(async () => {
    const bridge = window.textLens

    if (!bridge || typeof bridge.copyText !== 'function') {
      flash('failed')
      return
    }

    try {
      await bridge.copyText(code)
      flash('copied')
    } catch {
      // Never claim a copy that the clipboard write rejected.
      flash('failed')
    }
  }, [code, flash])

  const closeLightbox = useCallback((): void => {
    setLightboxOpen(false)
    window.requestAnimationFrame(() => zoomButtonRef.current?.focus())
  }, [])

  if (svg) {
    return (
      <>
        <figure className="markdown-svg">
          <div
            className="markdown-svg__canvas"
            title="点击放大"
            onClick={() => setLightboxOpen(true)}
            dangerouslySetInnerHTML={{ __html: svg.html }}
          />
          <figcaption>
            {(svg.title || svg.description) && (
              <span className="markdown-svg__caption">
                {svg.title && <strong>{svg.title}</strong>}
                {svg.description && <span>{svg.description}</span>}
              </span>
            )}
            <span className="markdown-svg__actions">
              <button
                ref={zoomButtonRef}
                type="button"
                className="markdown-svg__action"
                aria-label="放大配图"
                onClick={() => setLightboxOpen(true)}
              >
                放大
              </button>
              <button
                type="button"
                className="markdown-svg__action"
                aria-expanded={showSource}
                aria-controls={sourcePanelId}
                onClick={() => setShowSource((current) => !current)}
              >
                {showSource ? '隐藏源码' : '源码'}
              </button>
              <button
                type="button"
                className="markdown-svg__action"
                data-copy-state={copyState}
                aria-label={SVG_COPY_LABELS[copyState]}
                onClick={() => {
                  void copy()
                }}
              >
                {SVG_COPY_LABELS[copyState]}
              </button>
            </span>
          </figcaption>
          {showSource && (
            <pre className="markdown-svg__source" id={sourcePanelId}>
              <code>{code}</code>
            </pre>
          )}
        </figure>
        {lightboxOpen && (
          <SvgLightbox
            html={svg.html}
            title={svg.title}
            description={svg.description}
            copyLabel={SVG_COPY_LABELS[copyState]}
            copyState={copyState}
            onCopy={() => {
              void copy()
            }}
            onClose={closeLightbox}
          />
        )}
      </>
    )
  }

  return (
    <div className="markdown-code-block" data-wrap={wrap ? 'true' : undefined}>
      <div className="markdown-code-block__bar">
        <span className="markdown-code-block__lang">{language ?? 'code'}</span>
        <span className="markdown-code-block__actions">
          <button
            type="button"
            className="markdown-code-block__action"
            aria-label="自动换行"
            aria-pressed={wrap}
            title={wrap ? '关闭自动换行' : '自动换行'}
            onClick={() => setWrap((current) => !current)}
          >
            换行
          </button>
          <button
            type="button"
            className="markdown-code-block__action"
            data-copy-state={copyState}
            aria-label={COPY_LABELS[copyState]}
            title={COPY_LABELS[copyState]}
            onClick={() => {
              void copy()
            }}
          >
            {COPY_TEXT[copyState]}
          </button>
        </span>
      </div>
      <pre {...rest}>{children}</pre>
    </div>
  )
}
