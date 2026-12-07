import { describe, expect, it } from 'vitest'

import { renderSvgBlock } from './svgBlock'

function svg(body: string, attributes = 'viewBox="0 0 100 100"'): string {
  return `<svg ${attributes}>${body}</svg>`
}

describe('renderSvgBlock', () => {
  it('renders a complete svg and extracts its title and description', () => {
    const result = renderSvgBlock(
      svg(
        '<title>IS-LM 均衡</title><desc>两条曲线相交</desc>' +
          '<circle cx="50" cy="50" r="40" fill="currentColor"/>'
      )
    )
    expect(result).not.toBeNull()
    expect(result?.html).toContain('<svg')
    expect(result?.html).toContain('circle')
    expect(result?.title).toBe('IS-LM 均衡')
    expect(result?.description).toBe('两条曲线相交')
  })

  it('falls back for an unclosed block', () => {
    expect(renderSvgBlock('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/>')).toBeNull()
  })

  it('falls back for a non-svg payload', () => {
    expect(renderSvgBlock('<div>not a diagram</div>')).toBeNull()
  })

  it('falls back when there is no viewBox and no numeric size', () => {
    expect(renderSvgBlock('<svg width="100%" height="100%"><circle r="4"/></svg>')).toBeNull()
  })

  it('derives a viewBox from numeric width and height and removes the fixed size', () => {
    const result = renderSvgBlock(
      '<svg width="320" height="180"><rect width="10" height="10"/></svg>'
    )
    expect(result).not.toBeNull()
    expect(result?.html).toContain('viewBox="0 0 320 180"')
    expect(result?.html).not.toMatch(/\swidth="320"/)
    expect(result?.html).not.toMatch(/\sheight="180"/)
  })

  it('strips scripts, event handlers, foreignObject, styles, images and external links', () => {
    const result = renderSvgBlock(
      svg(`
        <script>alert(1)</script>
        <style>@import url(https://evil.example/x.css);</style>
        <circle cx="50" cy="50" r="40" onload="alert(2)" style="position:fixed"/>
        <foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml">x</body></foreignObject>
        <image href="https://evil.example/x.png" width="10" height="10"/>
        <a href="javascript:alert(3)"><text>go</text></a>
        <path d="M0 0L10 10" fill="url(https://evil.example/p.svg#x)"/>
      `)
    )
    expect(result).not.toBeNull()
    expect(result?.html).not.toMatch(/script/i)
    expect(result?.html).not.toMatch(/onload/i)
    expect(result?.html).not.toMatch(/foreignObject/i)
    expect(result?.html).not.toMatch(/<style/i)
    expect(result?.html).not.toMatch(/<image/i)
    expect(result?.html).not.toMatch(/evil\.example/i)
    expect(result?.html).not.toMatch(/javascript:/i)
    expect(result?.html).not.toMatch(/style=/i)
  })

  it('prefixes ids and rewrites internal marker and gradient references', () => {
    const result = renderSvgBlock(
      svg(`
        <defs>
          <marker id="arrow"><path d="M0 0L5 5"/></marker>
          <linearGradient id="fade"><stop offset="0" stop-color="red"/></linearGradient>
        </defs>
        <path d="M10 10L90 90" marker-end="url(#arrow)" stroke="url(#fade)"/>
      `)
    )
    expect(result).not.toBeNull()
    expect(result?.html).toMatch(/id="svg-[^"]+-arrow"/)
    expect(result?.html).toMatch(/marker-end="url\(#svg-[^"]+-arrow\)"/)
    expect(result?.html).toMatch(/stroke="url\(#svg-[^"]+-fade\)"/)
  })

  it('drops color attributes so currentColor follows the app theme', () => {
    const result = renderSvgBlock(
      svg('<text fill="currentColor">标签</text>', 'viewBox="0 0 100 100" color="#5b6472"')
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    expect(doc.documentElement.hasAttribute('color')).toBe(false)
    expect(doc.querySelector('text')?.getAttribute('fill')).toBe('currentColor')
  })

  it('maps hardcoded neutral gray labels and markers to currentColor', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 100 100">' +
        '<text fill="#4b5563">深灰</text>' +
        '<text fill="#9ca3af">浅灰</text>' +
        '<text fill="#4f8ef7">蓝色</text>' +
        '<circle cx="10" cy="10" r="4" fill="#4b5563"/>' +
        '<circle cx="50" cy="50" r="40" fill="#4b5563"/>' +
        '<rect width="10" height="10" fill="#4b5563"/>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    const texts = doc.querySelectorAll('text')
    expect(texts[0]?.getAttribute('fill')).toBe('currentColor')
    expect(texts[1]?.getAttribute('fill')).toBe('currentColor')
    expect(texts[2]?.getAttribute('fill')).toBe('#4f8ef7')
    const circles = doc.querySelectorAll('circle')
    expect(circles[0]?.getAttribute('fill')).toBe('currentColor')
    expect(circles[1]?.getAttribute('fill')).toBe('#4b5563')
    expect(doc.querySelector('rect')?.getAttribute('fill')).toBe('#4b5563')
  })

  it('removes external references written with a mixed-case xlink:HREF', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 10 10" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        '<linearGradient id="g" xlink:HREF="https://evil.example/a.svg#x"/>' +
        '<rect width="5" height="5" fill="url(#g)"/>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    expect(result?.html).not.toContain('evil.example')
    expect(result?.html).not.toMatch(/xlink:/i)
  })

  it('rewrites a mixed-case internal xlink:HREF to a prefixed href', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 10 10" xmlns:xlink="http://www.w3.org/1999/xlink">' +
        '<linearGradient id="g" xlink:HREF="#g"/>' +
        '<rect width="5" height="5" fill="url(#g)"/>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    expect(result?.html).toMatch(/href="#svg-[^"]+-g"/)
    expect(result?.html).not.toMatch(/xlink:/i)
  })

  it('strips uppercase and CSS-escaped external url() forms', () => {
    const upper = renderSvgBlock(
      svg('<path d="M0 0L10 10" fill="URL(https://evil.example/p.svg#x)"/>')
    )
    expect(upper).not.toBeNull()
    expect(upper?.html).not.toContain('evil.example')

    const escaped = renderSvgBlock(
      svg('<path d="M0 0L10 10" fill="\\75rl(https://evil.example/p.svg#x)"/>')
    )
    expect(escaped).not.toBeNull()
    expect(escaped?.html).not.toContain('evil.example')

    const nonHex = renderSvgBlock(
      svg('<path d="M0 0L10 10" fill="u\\rl(https://evil.example/p.svg#x)"/>')
    )
    expect(nonHex).not.toBeNull()
    expect(nonHex?.html).not.toContain('evil.example')
  })

  it('does not rewrite a bare hex fill that happens to match an id', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 10 10">' +
        '<linearGradient id="abc"><stop offset="0" stop-color="#ffffff"/></linearGradient>' +
        '<rect width="5" height="5" fill="#abc"/>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    expect(doc.querySelector('rect')?.getAttribute('fill')).toBe('#abc')
  })

  it('falls back for a zero-size or non-numeric viewBox', () => {
    expect(renderSvgBlock(svg('<text>x</text>', 'viewBox="0 0 0 0"'))).toBeNull()
    expect(renderSvgBlock(svg('<text>x</text>', 'viewBox="not numbers"'))).toBeNull()
  })

  it('returns null instead of throwing on pathological nesting', () => {
    const deep = `<svg viewBox="0 0 10 10">${'<g>'.repeat(110)}<text>x</text>${'</g>'.repeat(110)}</svg>`
    expect(() => renderSvgBlock(deep)).not.toThrow()
    expect(renderSvgBlock(deep)).toBeNull()
  })

  it('preserves deliberate white and accent color attributes', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 100 100">' +
        '<rect width="100" height="100" fill="#1f2937"/>' +
        '<text x="10" y="20" color="#ffffff" fill="currentColor">White</text>' +
        '<g color="#4f8ef7"><circle cx="50" cy="50" r="4" fill="currentColor"/></g>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    expect(doc.querySelector('text')?.getAttribute('color')).toBe('#ffffff')
    expect(doc.querySelector('g')?.getAttribute('color')).toBe('#4f8ef7')
  })

  it('keeps a neutral label on an authored filled box', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 200 200">' +
        '<rect x="0" y="0" width="100" height="100" fill="#1f2937"/>' +
        '<text x="50" y="50" fill="#9ca3af">On box</text>' +
        '<text x="150" y="150" fill="#4b5563">On surface</text>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    const texts = doc.querySelectorAll('text')
    expect(texts[0]?.getAttribute('fill')).toBe('#9ca3af')
    expect(texts[1]?.getAttribute('fill')).toBe('currentColor')
  })

  it('gives unfilled text and neutral axis strokes the theme color', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 100 100">' +
        '<text x="10" y="20">No fill</text>' +
        '<path d="M0 0L100 100" fill="none" stroke="#4b5563"/>' +
        '<linearGradient id="g"><stop offset="0" stop-color="#4b5563"/></linearGradient>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    expect(doc.querySelector('text')?.getAttribute('fill')).toBe('currentColor')
    expect(doc.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
    expect(doc.querySelector('stop')?.getAttribute('stop-color')).toBe('currentColor')
  })

  it('themes a neutral gray arrowhead inside a marker', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 100 100">' +
        '<defs><marker id="arrow"><path d="M0 0L10 5L0 10Z" fill="#5b6472"/></marker></defs>' +
        '<path d="M10 50L90 50" stroke="currentColor" marker-end="url(#arrow)"/>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    expect(doc.querySelector('marker path')?.getAttribute('fill')).toBe('currentColor')
  })

  it('adapts text inside a neutral gray group but not an accent group', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 100 100">' +
        '<g fill="#5b6472"><text>继承灰</text></g>' +
        '<g fill="#4f9e6a"><text>继承绿</text></g>' +
        '</svg>'
    )
    expect(result).not.toBeNull()
    const doc = new DOMParser().parseFromString(result!.html, 'image/svg+xml')
    const texts = doc.querySelectorAll('text')
    expect(texts[0]?.getAttribute('fill')).toBe('currentColor')
    expect(texts[1]?.getAttribute('fill')).toBeNull()
  })

  it('strips external url() references even when the element is allowed', () => {
    const result = renderSvgBlock(
      svg('<path d="M0 0L10 10" fill="url(https://evil.example/p.svg#x)"/>')
    )
    expect(result).not.toBeNull()
    expect(result?.html).not.toMatch(/evil\.example/i)
    expect(result?.html).toContain('fill="none"')
  })

  it('recovers a duplicate attribute through the HTML parser', () => {
    const result = renderSvgBlock(
      '<svg viewBox="0 0 10 10">' +
        '<defs><marker id="arrow"><path d="M0 0L5 5"/></marker></defs>' +
        '<rect width="5" height="5" opacity="0.1" opacity="0.2" marker-end="url(#arrow)"/>' +
        '<script>alert(1)</script></svg>'
    )
    expect(result).not.toBeNull()
    expect(result?.html).toContain('<rect')
    expect(result?.html).toContain('<marker')
    expect(result?.html).not.toMatch(/script/i)
  })

  it('rejects payloads over the size limit', () => {
    const huge = svg(`<text>${'x'.repeat(130_000)}</text>`)
    expect(renderSvgBlock(huge)).toBeNull()
  })
})
