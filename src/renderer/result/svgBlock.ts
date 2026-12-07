import DOMPurify from 'dompurify'

export interface RenderedSvgBlock {
  html: string
  title: string
  description: string
}

/**
 * A diagram is an answer embellishment, not a document. Anything larger than
 * this is almost certainly a pasted file or a runaway model, and rendering it
 * inline would hurt the result window more than showing the source.
 */
const MAX_SVG_SOURCE_CHARS = 120_000

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/**
 * DOMPurify's SVG profile is the primary safety net; this allowlist is a
 * second, narrower gate for elements that are legal SVG but have no place in
 * a static answer (animation, external images, filters, links).
 */
const ALLOWED_ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textpath',
  'marker',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'symbol'
])

const SANITIZE_CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: false },
  FORBID_TAGS: [
    'script',
    'style',
    'foreignObject',
    'iframe',
    'object',
    'embed',
    'image',
    'a',
    'link',
    'meta',
    'audio',
    'video',
    'canvas',
    'animate',
    'animatemotion',
    'animatetransform',
    'set',
    'filter'
  ],
  // Inline SVG lives inside the app document: a style attribute could move or
  // hide app chrome, so diagrams must use presentation attributes only.
  // `color` is dropped everywhere: models use it to hard-code a "muted" gray,
  // which overrides the app's text color for every currentColor descendant and
  // becomes unreadable on the dark theme.
  FORBID_ATTR: ['style', 'src', 'srcset', 'color']
}

/**
 * Turns one fenced ```svg payload into safe inline markup. Returns null for
 * anything incomplete, unparseable, non-static, or non-SVG so the caller can
 * keep the ordinary code block.
 */
export function renderSvgBlock(source: string): RenderedSvgBlock | null {
  const trimmed = source.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_SVG_SOURCE_CHARS ||
    !/^<svg[\s>]/i.test(trimmed) ||
    !/<\/svg>$/i.test(trimmed)
  ) {
    return null
  }

  const parsedRoot = parseSvgRoot(trimmed)
  if (!parsedRoot) return null
  const root = parsedRoot

  // A root without a viewBox cannot scale. Fall back unless numeric
  // width/height can supply one; then drop the fixed dimensions.
  if (!root.getAttribute('viewBox')) {
    const width = numericLength(root.getAttribute('width'))
    const height = numericLength(root.getAttribute('height'))
    if (width === null || height === null) return null
    root.setAttribute('viewBox', `0 0 ${width} ${height}`)
  }
  root.removeAttribute('width')
  root.removeAttribute('height')
  if (!root.namespaceURI) root.setAttribute('xmlns', SVG_NAMESPACE)

  prefixSvgIds(root)
  adaptNeutralTextFills(root)
  const title = textOfFirst(root, 'title').slice(0, 200)
  const description = textOfFirst(root, 'desc').slice(0, 300)

  const serialized = new XMLSerializer().serializeToString(root)
  const sanitized = DOMPurify.sanitize(serialized, SANITIZE_CONFIG)
  if (!sanitized || !/^<svg[\s>]/i.test(sanitized.trim())) return null

  // DOMPurify can leave SVG elements that are safe in general but not wanted
  // here; re-parse its output and enforce the narrow allowlist and URL rules.
  const check = new DOMParser().parseFromString(sanitized, 'image/svg+xml')
  if (check.querySelector('parsererror')) return null
  const checkedRoot = check.documentElement
  if (!checkedRoot || checkedRoot.localName.toLowerCase() !== 'svg') return null
  if (!onlyAllowedElements(checkedRoot)) return null
  stripExternalUrls(checkedRoot)
  if (!checkedRoot.getAttribute('viewBox')) return null

  return {
    html: new XMLSerializer().serializeToString(checkedRoot),
    title,
    description
  }
}

function textOfFirst(root: Element, tag: string): string {
  const node = root.querySelector(tag)
  return (node?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

const NEUTRAL_TEXT_CHANNEL_SPREAD = 40
const NEAR_WHITE_CUTOFF = 230
const SMALL_MARKER_RADIUS = 8

/**
 * Models often use #4b5563 or #5b6472 as a "muted" label color. That reads
 * fine on a white page and is nearly invisible on the dark theme. Neutral
 * gray text — and small gray equilibrium markers — should follow the theme's
 * text color. Accent-colored labels and authored shapes stay untouched.
 */
function adaptNeutralTextFills(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const name = element.localName.toLowerCase()
    const isText = name === 'text' || name === 'tspan'
    const isSmallMarker = name === 'circle' && isSmallMarkerCircle(element)
    const isMarkerShape =
      (name === 'path' || name === 'polygon' || name === 'polyline' || name === 'circle') &&
      element.closest('marker') !== null
    if (!isText && !isSmallMarker && !isMarkerShape) continue
    const fill = effectiveFill(element)
    if (fill && isNeutralGray(fill)) {
      element.setAttribute('fill', 'currentColor')
    }
  }
}

/** Text can inherit a group's fill; check the nearest authored fill too. */
function effectiveFill(element: Element): string | null {
  let current: Element | null = element
  while (current) {
    const fill = current.getAttribute('fill')
    if (fill) return fill
    current = current.parentElement
  }
  return null
}

function isSmallMarkerCircle(element: Element): boolean {
  const radius = Number.parseFloat(element.getAttribute('r') ?? '')
  return Number.isFinite(radius) && radius > 0 && radius <= SMALL_MARKER_RADIUS
}

/**
 * A neutral gray is any color whose RGB channels sit close together and that
 * is not near-white. Near-white is excluded so a deliberate white label on a
 * dark filled box keeps its intent; dark grays such as #4b5563, #5b6472,
 * #666 and slate-500 all match.
 */
function isNeutralGray(value: string): boolean {
  const rgb = parseColor(value)
  if (!rgb) return false
  const max = Math.max(...rgb)
  const min = Math.min(...rgb)
  return max - min <= NEUTRAL_TEXT_CHANNEL_SPREAD && max <= NEAR_WHITE_CUTOFF
}

function parseColor(value: string): [number, number, number] | null {
  const color = value.trim().toLowerCase()
  if (color === 'black') return [0, 0, 0]
  if (color === 'gray' || color === 'grey') return [128, 128, 128]
  if (color === 'dimgray' || color === 'dimgrey') return [105, 105, 105]
  if (color === 'slategray' || color === 'slategrey') return [112, 128, 144]
  if (color.startsWith('#')) {
    const hex = color.slice(1)
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return [
        Number.parseInt(`${hex[0]}${hex[0]}`, 16),
        Number.parseInt(`${hex[1]}${hex[1]}`, 16),
        Number.parseInt(`${hex[2]}${hex[2]}`, 16)
      ]
    }
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16)
      ]
    }
    return null
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\D+(\d{1,3})\D+(\d{1,3})/.exec(color)
  if (!rgb) return null
  const channels = [rgb[1], rgb[2], rgb[3]].map((channel) => Number(channel))
  return channels.every((channel) => channel >= 0 && channel <= 255)
    ? (channels as [number, number, number])
    : null
}

/**
 * Strict XML first: that is the format an SVG document is supposed to be.
 * Models sometimes duplicate an attribute or leave an unescaped ampersand,
 * which makes the whole XML document invalid while the HTML parser repairs
 * it. Recover that case by taking only the <svg> subtree; the caller still
 * sanitizes and allowlists every node.
 */
function parseSvgRoot(source: string): Element | null {
  const strict = new DOMParser().parseFromString(source, 'image/svg+xml')
  if (!strict.querySelector('parsererror')) {
    const root = strict.documentElement
    return root && root.localName.toLowerCase() === 'svg' ? root : null
  }
  const repaired = new DOMParser().parseFromString(source, 'text/html')
  return repaired.querySelector('svg')
}

/** SVG lengths in `px` or unitless; percentage/font-relative sizes cannot
 * define an intrinsic aspect ratio for the responsive wrapper. */
function numericLength(value: string | null): number | null {
  if (!value) return null
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(value)
  if (!match) return null
  const length = Number.parseFloat(match[1] ?? '')
  return Number.isFinite(length) && length > 0 ? length : null
}

/**
 * Inline SVG ids share the whole document. Prefix every id and rewrite internal
 * references so a model cannot clobber app ids or pick up app CSS by accident.
 */
function prefixSvgIds(root: Element): void {
  const prefix = `svg-${Math.random().toString(36).slice(2, 10)}-`
  const ids = new Map<string, string>()
  const elements = [root, ...Array.from(root.querySelectorAll('*'))]

  for (const element of elements) {
    const id = element.getAttribute('id')
    if (!id) continue
    const next = `${prefix}${id.replace(/[^A-Za-z0-9_-]/g, '-')}`
    ids.set(id, next)
    element.setAttribute('id', next)
  }

  const referenceAttributes = [
    'href',
    'xlink:href',
    'fill',
    'stroke',
    'marker-start',
    'marker-mid',
    'marker-end',
    'clip-path',
    'mask',
    'filter'
  ]
  for (const element of elements) {
    for (const name of referenceAttributes) {
      const value = element.getAttribute(name)
      if (!value) continue
      const rewritten = value.replace(/#([A-Za-z_][\w:.-]*)/g, (match, id: string) => {
        const next = ids.get(id)
        return next ? `#${next}` : match
      })
      element.setAttribute(name, rewritten)
    }
    // Modern SVG2 `href`; drop the legacy namespace attribute so the
    // sanitizer's URL check sees one address.
    const legacy = element.getAttribute('xlink:href')
    if (legacy !== null) {
      if (!element.getAttribute('href')) element.setAttribute('href', legacy)
      element.removeAttribute('xlink:href')
    }
  }
}

function onlyAllowedElements(root: Element): boolean {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (!ALLOWED_ELEMENTS.has(element.localName.toLowerCase())) return false
  }
  return true
}

/**
 * DOMPurify does not treat fill/stroke as URI attributes, so an external
 * url(...) can survive it. Remove every reference that does not point at a
 * node in this same SVG: an attribute with no usable target degrades to none
 * instead of loading anything.
 */
function stripExternalUrls(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase()
      if (name === 'style') {
        element.removeAttribute(attribute.name)
        continue
      }
      if (name === 'href' && !attribute.value.trim().startsWith('#')) {
        element.removeAttribute(attribute.name)
        continue
      }
      if (!attribute.value.includes('url(')) continue
      const cleaned = attribute.value.replace(
        /url\(\s*([^)]*?)\s*\)/gi,
        (match, target: string) => {
          const reference = target.replace(/^['"]|['"]$/g, '')
          return reference.startsWith('#') ? match : 'none'
        }
      )
      if (cleaned !== attribute.value) {
        element.setAttribute(attribute.name, cleaned)
      }
    }
  }
}
