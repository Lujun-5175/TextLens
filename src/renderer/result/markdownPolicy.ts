import { hasCollapsedBulletList } from './markdownNormalize'

/**
 * Rich Markdown is only parsed after streaming ends, so this bound is about
 * one terminal parse, not per-frame work. The old 16,384 cut off a 16,930-
 * character answer with three SVG figures and showed the raw fences instead;
 * 65,536 leaves room for long technical answers while still bounding the
 * worst case.
 */
export const RICH_MARKDOWN_SCALAR_LIMIT = 65_536

// Includes Chinese-style list markers (1、 / （1） / •) so translation output
// that only uses those markers still enters the rich Markdown path.
const BLOCK_MARKDOWN =
  /(?:^|\n)[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]+|[-+*•·●○][ \t]+|\d+[.)、．][ \t]*|[（(]\d+[）)][ \t]*|```|~~~|\$\$|\\\[|\|[^\n]*\|)/u
const INLINE_MARKDOWN =
  /(?:\[[^\]\n]+\]\([^\n)]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\$[^$\n]+\$|\\\([^\n]*?\\\))/u

/**
 * Conservative KaTeX eligibility: prefer false positives over dropping real
 * formulas. Matches display `$$...$$` / LaTeX `\[...\]` and inline `$...$` /
 * `\(...\)` with non-empty same-line content.
 */
const MATH_DISPLAY = /(?:\$\$|\\\[)/u
const MATH_INLINE = /(?:\$[^$\n]+\$|\\\([^\n]*?\\\))/u

export function hasLikelyMarkdownSyntax(content: string): boolean {
  return BLOCK_MARKDOWN.test(content) || INLINE_MARKDOWN.test(content) ||
    (content.includes('•') || content.includes('·') || content.includes('●') || content.includes('○')) &&
    content.split(/\r?\n/u).some(hasCollapsedBulletList)
}

export function contentLooksLikeMath(content: string): boolean {
  return MATH_DISPLAY.test(content) || MATH_INLINE.test(content)
}

export function shouldRenderRichMarkdown(
  content: string,
  contentScalarCount: number
): boolean {
  return content.length > 0 &&
    contentScalarCount <= RICH_MARKDOWN_SCALAR_LIMIT &&
    hasLikelyMarkdownSyntax(content)
}
