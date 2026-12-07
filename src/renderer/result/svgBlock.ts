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
/** A static answer diagram is small; this also bounds serializer work. */
const MAX_SVG_ELEMENTS = 2_000
const MAX_SVG_DEPTH = 100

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
  // `color` is normalized separately: the root always follows the theme, and
  // descendant neutral grays are removed, while deliberate white/accent colors
  // on authored groups survive.
  FORBID_ATTR: ['style', 'src', 'srcset']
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

  try {
    return renderSvgDocument(trimmed)
  } catch {
    // Pathological nesting can make the serializer throw. A figure must never
    // take down the whole rich answer; fall back to the source block instead.
    return null
  }
}

function renderSvgDocument(trimmed: string): RenderedSvgBlock | null {
  const parsedRoot = parseSvgRoot(trimmed)
  if (!parsedRoot) return null
  const root = parsedRoot
  if (!withinSvgBudget(root)) return null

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

  normalizeColorAttributes(root)
  prefixSvgIds(root)
  adaptNeutralTextFills(root)
  adaptNeutralStrokes(root)
  adaptNeutralGradientStops(root)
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
  if (!validViewBox(checkedRoot.getAttribute('viewBox'))) return null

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
const NEAR_WHITE_CUTOFF = 200
const SMALL_MARKER_RADIUS = 8
const DARK_COLOR_ATTRIBUTE_MAX = 150

/**
 * The root color always follows the theme. On descendants, only dark neutral
 * grays are removed: a deliberate white or accent `color` used by a label on
 * an authored dark box must survive.
 */
function normalizeColorAttributes(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const color = Array.from(element.attributes)
      .find((attribute) => attribute.localName.toLowerCase() === 'color')
    if (!color) continue
    if (element === root || isDarkNeutralGray(color.value)) {
      element.removeAttribute(color.name)
    }
  }
}

function isDarkNeutralGray(value: string): boolean {
  const rgb = parseColor(value)
  if (!rgb) return false
  const max = Math.max(...rgb)
  const min = Math.min(...rgb)
  return max - min <= NEUTRAL_TEXT_CHANNEL_SPREAD && max <= DARK_COLOR_ATTRIBUTE_MAX
}

/**
 * Models often use #4b5563 or #5b6472 as a "muted" label color. That reads
 * fine on a white page and is nearly invisible on the dark theme. Neutral
 * gray text — and small gray equilibrium markers — should follow the theme's
 * text color. Labels sitting on an authored filled box keep their own color,
 * because currentColor may match the box in the other theme.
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
    if (fill === null) {
      // SVG text defaults to black; on a dark figure surface that is invisible.
      if (isText) element.setAttribute('fill', 'currentColor')
      continue
    }
    if (!isNeutralGray(fill)) continue
    if (isText && hasFilledBackdrop(element)) continue
    element.setAttribute('fill', 'currentColor')
  }
}

/**
 * A text label directly on a filled rectangle is authored for that backdrop.
 * Keep its color instead of replacing it with the app's currentColor. This is
 * intentionally a conservative geometry check, not a full hit test.
 */
function hasFilledBackdrop(element: Element): boolean {
  const point = textAnchorPoint(element)
  if (!point) return false
  let sibling = element.previousElementSibling
  while (sibling) {
    if (rectCoversPoint(sibling, point)) return true
    sibling = sibling.previousElementSibling
  }

  const container = element.parentElement
  if (container) {
    let containerSibling = container.previousElementSibling
    while (containerSibling) {
      if (rectCoversPoint(containerSibling, point)) return true
      containerSibling = containerSibling.previousElementSibling
    }
  }
  return false
}

function textAnchorPoint(element: Element): { x: number; y: number } | null {
  const x = Number.parseFloat(element.getAttribute('x') ?? '0')
  const y = Number.parseFloat(element.getAttribute('y') ?? '0')
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

function isOpaqueFill(fill: string | null, fillOpacity: string | null): boolean {
  if (!fill || fill === 'none' || fill === 'transparent') return false
  const opacity = Number.parseFloat(fillOpacity ?? '1')
  return !Number.isFinite(opacity) || opacity >= 0.5
}

function rectCoversPoint(element: Element, point: { x: number; y: number }): boolean {
  if (element.localName.toLowerCase() !== 'rect') return false
  if (!isOpaqueFill(element.getAttribute('fill'), element.getAttribute('fill-opacity'))) {
    return false
  }
  const x = Number.parseFloat(element.getAttribute('x') ?? '0')
  const y = Number.parseFloat(element.getAttribute('y') ?? '0')
  const width = Number.parseFloat(element.getAttribute('width') ?? '0')
  const height = Number.parseFloat(element.getAttribute('height') ?? '0')
  return Number.isFinite(x) && Number.isFinite(y) &&
    Number.isFinite(width) && Number.isFinite(height) &&
    width > 0 && height > 0 &&
    point.x >= x && point.x <= x + width &&
    point.y >= y && point.y <= y + height
}

function adaptNeutralStrokes(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const name = element.localName.toLowerCase()
    if (name === 'text' || name === 'tspan') continue
    const fill = effectiveFill(element)
    const lineLike = name === 'line' || fill === 'none'
    if (!lineLike) continue
    const stroke = effectiveAttribute(element, 'stroke')
    if (stroke && isNeutralGray(stroke)) {
      element.setAttribute('stroke', 'currentColor')
    }
  }
}

function adaptNeutralGradientStops(root: Element): void {
  for (const element of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (element.localName.toLowerCase() !== 'stop') continue
    const stopColor = element.getAttribute('stop-color')
    if (stopColor && isNeutralGray(stopColor)) {
      element.setAttribute('stop-color', 'currentColor')
    }
  }
}

/** Text can inherit a group's fill; check the nearest authored fill too. */
function effectiveFill(element: Element): string | null {
  return effectiveAttribute(element, 'fill')
}

function effectiveAttribute(element: Element, name: string): string | null {
  let current: Element | null = element
  while (current) {
    const value = current.getAttribute(name)
    if (value) return value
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

/** Keep serializer and sanitizer work bounded for pathological model output. */
function withinSvgBudget(root: Element): boolean {
  let count = 0
  const stack: Array<{ element: Element; depth: number }> = [{ element: root, depth: 0 }]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) break
    count += 1
    if (count > MAX_SVG_ELEMENTS || current.depth > MAX_SVG_DEPTH) return false
    for (const child of Array.from(current.element.children)) {
      stack.push({ element: child, depth: current.depth + 1 })
    }
  }
  return true
}

function validViewBox(value: string | null): boolean {
  if (!value) return false
  const parts = value.trim().split(/[\s,]+/).map(Number)
  return parts.length === 4 &&
    parts.every((part) => Number.isFinite(part)) &&
    (parts[2] ?? 0) > 0 &&
    (parts[3] ?? 0) > 0
}

const PAINT_URL_ATTRIBUTES = new Set(['fill', 'stroke'])
const REFERENCE_URL_ATTRIBUTES = new Set([
  'marker-start',
  'marker-mid',
  'marker-end',
  'clip-path',
  'mask',
  'filter'
])

/**
 * Inline SVG ids share the whole document. Prefix every id and rewrite internal
 * references so a model cannot clobber app ids or pick up app CSS by accident.
 * Attribute names are normalized case-insensitively: `xlink:HREF` and `FILL`
 * are legal in XML and used to slip past the exact-case lookups.
 */
function prefixSvgIds(root: Element): void {
  const prefix = `svg-${Math.random().toString(36).slice(2, 10)}-`
  const ids = new Map<string, string>()
  const elements = [root, ...Array.from(root.querySelectorAll('*'))]

  for (const element of elements) {
    const idAttribute = Array.from(element.attributes)
      .find((attribute) => attribute.localName.toLowerCase() === 'id')
    if (!idAttribute) continue
    const id = idAttribute.value
    const next = `${prefix}${id.replace(/[^A-Za-z0-9_-]/g, '-')}`
    ids.set(id, next)
    element.removeAttribute(idAttribute.name)
    element.setAttribute('id', next)
  }

  for (const element of elements) {
    let href: string | null = null
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.localName.toLowerCase()
      const value = attribute.value

      if (name === 'href') {
        const rewritten = rewriteIdReferences(value, ids)
        if (href === null) href = rewritten
        element.removeAttribute(attribute.name)
        continue
      }

      if (PAINT_URL_ATTRIBUTES.has(name)) {
        // Only url(#id) is a reference here; a bare #abc is a color, not an id.
        const rewritten = rewriteUrlReferences(value, ids)
        if (rewritten !== value || attribute.name !== name) {
          element.removeAttribute(attribute.name)
          element.setAttribute(name, rewritten)
        }
        continue
      }

      if (REFERENCE_URL_ATTRIBUTES.has(name)) {
        const rewritten = rewriteIdReferences(value, ids)
        if (rewritten !== value || attribute.name !== name) {
          element.removeAttribute(attribute.name)
          element.setAttribute(name, rewritten)
        }
      }
    }
    // Modern SVG2 `href`; drop the legacy namespace attribute so the
    // sanitizer's URL check sees one address.
    if (href !== null) element.setAttribute('href', href)
  }
}

function rewriteIdReferences(value: string, ids: ReadonlyMap<string, string>): string {
  return value.replace(/#([A-Za-z_][\w:.-]*)/g, (match, id: string) => {
    const next = ids.get(id)
    return next ? `#${next}` : match
  })
}

function rewriteUrlReferences(value: string, ids: ReadonlyMap<string, string>): string {
  return value.replace(
    /url\(\s*(['"]?)#([A-Za-z_][\w:.-]*)\1\s*\)/gi,
    (match, _quote: string, id: string) => {
      const next = ids.get(id)
      return next ? `url(#${next})` : match
    }
  )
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
      const name = attribute.localName.toLowerCase()
      if (name === 'style') {
        element.removeAttribute(attribute.name)
        continue
      }
      if (name === 'href') {
        if (!attribute.value.trim().startsWith('#')) {
          element.removeAttribute(attribute.name)
        }
        continue
      }
      const cleaned = removeExternalUrlReferences(attribute.value)
      if (cleaned !== attribute.value) {
        element.setAttribute(attribute.name, cleaned)
      }
    }
  }
}

/**
 * CSS allows mixed-case and escaped function names (`URL`, `\75rl`). A literal
 * `url(` check misses both, so decode escapes for detection and drop any paint
 * value whose decoded form still points outside this SVG.
 */
function removeExternalUrlReferences(value: string): string {
  const decoded = decodeCssEscapes(value)
  if (!/url\(/i.test(decoded)) return value

  const cleaned = value.replace(
    /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi,
    (match, _quote: string, target: string) =>
      target.trim().startsWith('#') ? match : 'none'
  )
  if (cleaned !== value) return cleaned

  // The URL only appeared after decoding an escape, so the literal regex could
  // not rewrite it. Keep a verified local-only reference, otherwise drop it.
  const references = [...decoded.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi)]
  const localOnly = references.length > 0 &&
    references.every((reference) => (reference[2] ?? '').trim().startsWith('#'))
  return localOnly ? value : 'none'
}

function decodeCssEscapes(value: string): string {
  return value.replace(
    /\\(?:([0-9a-f]{1,6})\s?|([^\n\r\f]))/gi,
    (_match, hex: string | undefined, escaped: string | undefined) => {
      if (hex) {
        const code = Number.parseInt(hex, 16)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : ''
      }
      // A backslash before a non-hex character (e.g. u\rl) is that character.
      return escaped ?? ''
    }
  )
}
