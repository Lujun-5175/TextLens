import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SafeMarkdown } from './SafeMarkdown'

function stubClipboard(copyText: (text: string) => Promise<void>): void {
  Object.defineProperty(window, 'textLens', {
    value: { copyText },
    configurable: true,
    writable: true
  })
}

afterEach(() => {
  Reflect.deleteProperty(window, 'textLens')
})

describe('SafeMarkdown', () => {
  it('does not create executable DOM nodes from raw HTML', () => {
    const { container } = render(
      <SafeMarkdown
        content={'正常文本\n\n<script>window.pwned = true</script>\n<img src="x" onerror="window.pwned = true">'}
        onOpenExternal={() => undefined}
      />
    )

    expect(screen.getByText('正常文本')).toBeInTheDocument()
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[onerror]')).toBeNull()
  })

  it('renders dangerous links as inert text', () => {
    const onOpenExternal = vi.fn()
    const { container } = render(
      <SafeMarkdown
        content={'[脚本](javascript:alert(1)) [数据](data:text/html,pwned)'}
        onOpenExternal={onOpenExternal}
      />
    )

    expect(screen.getByText('脚本')).toBeInTheDocument()
    expect(screen.getByText('数据')).toBeInTheDocument()
    expect(container.querySelector('a')).toBeNull()
    expect(onOpenExternal).not.toHaveBeenCalled()
  })

  it('routes an HTTP(S) link through the provided opener', () => {
    const onOpenExternal = vi.fn()
    render(
      <SafeMarkdown content={'[官网](https://example.com/path?q=1)'} onOpenExternal={onOpenExternal} />
    )

    const link = screen.getByRole('link', { name: '官网' })
    fireEvent.click(link)

    expect(onOpenExternal).toHaveBeenCalledOnce()
    expect(onOpenExternal).toHaveBeenCalledWith('https://example.com/path?q=1')
  })

  it('ignores middle-click and does not open external links', () => {
    const onOpenExternal = vi.fn()
    render(
      <SafeMarkdown content={'[官网](https://example.com/path?q=1)'} onOpenExternal={onOpenExternal} />
    )

    const link = screen.getByRole('link', { name: '官网' })
    const clickEvent = fireEvent.click(link, { button: 1 })
    const auxEvent = fireEvent(
      link,
      new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
    )

    expect(clickEvent).toBe(false)
    expect(auxEvent).toBe(false)
    expect(onOpenExternal).not.toHaveBeenCalled()
  })

  it('ignores primary clicks with modifier keys', () => {
    const onOpenExternal = vi.fn()
    render(
      <SafeMarkdown content={'[官网](https://example.com/path?q=1)'} onOpenExternal={onOpenExternal} />
    )

    const link = screen.getByRole('link', { name: '官网' })

    for (const modifiers of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true }
    ]) {
      const prevented = fireEvent.click(link, { button: 0, ...modifiers })
      expect(prevented).toBe(false)
    }

    expect(onOpenExternal).not.toHaveBeenCalled()
  })

  it('does not load remote Markdown images', () => {
    const { container } = render(
      <SafeMarkdown content={'![追踪像素](https://example.com/pixel.gif)'} onOpenExternal={() => undefined} />
    )

    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('[图片：追踪像素]')).toBeInTheDocument()
  })

  it('renders GitHub-flavored Markdown tables and task lists', () => {
    const { container } = render(
      <SafeMarkdown
        content={'| 项目 | 状态 |\n| --- | --- |\n| 翻译 | 完成 |\n\n- [x] 支持 Markdown'}
        onOpenExternal={() => undefined}
      />
    )

    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '项目' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: '完成' })).toBeInTheDocument()
    expect(container.querySelector('input[type="checkbox"]')).toBeDisabled()
  })

  it('renders headings, ordered and unordered lists, blockquotes and fenced code', () => {
    const { container } = render(
      <SafeMarkdown
        content={[
          '# 一级标题',
          '',
          '1. 有序项目',
          '',
          '- 无序项目',
          '',
          '> 引用段落',
          '',
          '行内 `const value = 1`',
          '',
          '```ts',
          'const answer = 42',
          '```'
        ].join('\n')}
        onOpenExternal={() => undefined}
      />
    )

    expect(screen.getByRole('heading', { name: '一级标题', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('有序项目').closest('ol')).toBeInTheDocument()
    expect(screen.getByText('无序项目').closest('ul')).toBeInTheDocument()
    expect(screen.getByText('引用段落').closest('blockquote')).toBeInTheDocument()
    expect(screen.getByText('const value = 1').tagName).toBe('CODE')
    // Highlighting splits the fence into token spans, so the block text is
    // asserted on the <pre> instead of a single text node.
    expect(container.querySelector('pre')?.textContent).toContain('const answer = 42')
  })

  it('preserves translation paragraphs separated by a single newline', () => {
    const { container } = render(
      <SafeMarkdown
        content={'第一段完整内容。\n第二段完整内容。\n\n**强调** 后仍分段。'}
        onOpenExternal={() => undefined}
      />
    )

    const paragraphs = container.querySelectorAll('p')
    expect(paragraphs.length).toBeGreaterThanOrEqual(2)
    expect(paragraphs[0]?.textContent).toContain('第一段完整内容。')
    expect(paragraphs[1]?.textContent).toContain('第二段完整内容。')
  })

  it('renders collapsed translation bullets as separate list items', () => {
    render(<SafeMarkdown content="改进了重试。 • 提高了可靠性。 • 防止了操作执行。" onOpenExternal={() => undefined} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('提高了可靠性。')).toBeInTheDocument()
  })

  it('renders a complete svg fence as a figure with a caption', () => {
    const { container } = render(
      <SafeMarkdown
        content={
          '```svg\n' +
          '<svg viewBox="0 0 100 100"><title>圆心</title><desc>一个圆</desc>' +
          '<circle cx="50" cy="50" r="40" fill="currentColor"/></svg>\n' +
          '```'
        }
        onOpenExternal={() => undefined}
      />
    )

    const figure = container.querySelector('.markdown-svg')
    expect(figure).not.toBeNull()
    expect(figure?.querySelector('svg circle')).not.toBeNull()
    expect(figure).toHaveTextContent('圆心')
    expect(figure).toHaveTextContent('一个圆')
    expect(container.querySelector('.markdown-code-block')).toBeNull()
  })

  it('recovers a raw inline svg block the model forgot to fence', () => {
    const { container } = render(
      <SafeMarkdown
        content={
          '画成流程图会更直观： <svg viewBox="0 0 100 100">' +
          '<title>原始图</title><circle cx="50" cy="50" r="40" fill="currentColor" /></svg>\n后续说明。'
        }
        onOpenExternal={() => undefined}
      />
    )

    const figure = container.querySelector('.markdown-svg')
    expect(figure).not.toBeNull()
    expect(figure?.querySelector('svg circle')).not.toBeNull()
    expect(figure).toHaveTextContent('原始图')
    expect(container.querySelector('.markdown-code-block')).toBeNull()
  })

  it('exposes the raw svg source and copies it when the preview strips parts', async () => {
    const copyText = vi.fn<(text: string) => Promise<void>>(async () => undefined)
    stubClipboard(copyText)
    const source =
      '<svg viewBox="0 0 10 10"><title>引用图</title><use href="#missing"/><image href="x.png"/></svg>'
    const { container } = render(
      <SafeMarkdown
        content={`\`\`\`svg\n${source}\n\`\`\``}
        onOpenExternal={() => undefined}
      />
    )

    // The sanitizer removes both references from the preview...
    expect(container.querySelector('.markdown-svg use')).toBeNull()
    expect(container.querySelector('.markdown-svg image')).toBeNull()
    expect(screen.queryByText(source)).not.toBeInTheDocument()

    // ...but the author (and the user) can still inspect and copy the original.
    fireEvent.click(screen.getByRole('button', { name: '源码' }))
    expect(screen.getByText(source)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '复制 SVG' }))
    await waitFor(() => expect(copyText).toHaveBeenCalledOnce())
    expect(copyText.mock.calls[0]?.[0]?.trim()).toBe(source)
    expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument()
  })

  it('keeps translucent area fills and mid-tone accent colours', () => {
    const { container } = render(
      <SafeMarkdown
        content={
          '```svg\n' +
          '<svg viewBox="0 0 100 100"><title>无谓损失</title>' +
          '<path d="M10 10L90 90" fill="#4f8ef7" fill-opacity="0.2" stroke="currentColor"/>' +
          '</svg>\n' +
          '```'
        }
        onOpenExternal={() => undefined}
      />
    )

    const path = container.querySelector('.markdown-svg svg path')
    expect(path).not.toBeNull()
    expect(path?.getAttribute('fill')).toBe('#4f8ef7')
    expect(path?.getAttribute('fill-opacity')).toBe('0.2')
    expect(path?.getAttribute('stroke')).toBe('currentColor')
  })

  it('renders every svg fence in one answer', () => {
    const { container } = render(
      <SafeMarkdown
        content={
          '```svg\n<svg viewBox="0 0 10 10"><title>图一</title><circle cx="5" cy="5" r="4"/></svg>\n```\n\n' +
          '中间说明\n\n' +
          '```svg\n<svg viewBox="0 0 10 10"><title>图二</title><rect width="8" height="8"/></svg>\n```'
        }
        onOpenExternal={() => undefined}
      />
    )

    const figures = container.querySelectorAll('.markdown-svg')
    expect(figures).toHaveLength(2)
    expect(figures[0]).toHaveTextContent('图一')
    expect(figures[1]).toHaveTextContent('图二')
  })

  it('themes neutral svg labels with currentColor', () => {
    const { container } = render(
      <SafeMarkdown
        content={
          '```svg\n' +
          '<svg viewBox="0 0 100 100" color="#5b6472"><title>主题</title>' +
          '<text fill="#4b5563">深灰标签</text><text fill="currentColor">当前色标签</text>' +
          '</svg>\n' +
          '```'
        }
        onOpenExternal={() => undefined}
      />
    )

    const svg = container.querySelector('.markdown-svg svg')
    expect(svg).not.toBeNull()
    expect(svg?.hasAttribute('color')).toBe(false)
    const texts = svg?.querySelectorAll('text') ?? []
    expect(texts[0]?.getAttribute('fill')).toBe('currentColor')
    expect(texts[1]?.getAttribute('fill')).toBe('currentColor')
  })

  it('leaves an incomplete svg fence as a code block', () => {
    const { container } = render(
      <SafeMarkdown
        content={'```svg\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/>\n```'}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelector('.markdown-svg')).toBeNull()
    expect(container.querySelector('.markdown-code-block')).not.toBeNull()
  })

  it('strips executable and external content from a rendered svg', () => {
    const { container } = render(
      <SafeMarkdown
        content={
          '```svg\n' +
          '<svg viewBox="0 0 100 100">' +
          '<script>window.pwned = true</script>' +
          '<circle cx="50" cy="50" r="40" onload="window.pwned = true"/>' +
          '<image href="https://evil.example/x.png" width="10" height="10"/>' +
          '</svg>\n' +
          '```'
        }
        onOpenExternal={() => undefined}
      />
    )

    const figure = container.querySelector('.markdown-svg')
    expect(figure).not.toBeNull()
    expect(figure?.querySelector('script')).toBeNull()
    expect(figure?.querySelector('image')).toBeNull()
    expect(figure?.querySelector('[onload]')).toBeNull()
    expect(container.innerHTML).not.toContain('evil.example')
  })

  it('renders Chinese-style list markers as real lists', () => {
    const { container } = render(
      <SafeMarkdown
        content={'概要：\n1、准备材料\n2、开始翻译\n• 补充说明'}
        onOpenExternal={() => undefined}
      />
    )

    expect(screen.getByText('准备材料').closest('ol')).toBeInTheDocument()
    expect(screen.getByText('开始翻译').closest('ol')).toBeInTheDocument()
    expect(screen.getByText('补充说明').closest('ul')).toBeInTheDocument()
    // Prose before the list stays its own block, not glued into the first item.
    expect(container.querySelector('p')?.textContent).toContain('概要')
  })

  it('renders non-math GFM without KaTeX nodes', () => {
    const { container } = render(
      <SafeMarkdown
        content={[
          '# 总结',
          '',
          '- 要点一',
          '- 要点二',
          '',
          '```ts',
          'const ok = true',
          '```'
        ].join('\n')}
        onOpenExternal={() => undefined}
      />
    )

    expect(screen.getByRole('heading', { name: '总结', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('要点一').closest('ul')).toBeInTheDocument()
    expect(container.querySelector('pre')?.textContent).toContain('const ok = true')
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.querySelector('math')).toBeNull()
  })

  it('renders inline and display Markdown formulas with accessible KaTeX output', () => {
    const { container } = render(
      <SafeMarkdown
        content={'欧拉公式 $e^{i\\pi}+1=0$。\n\n$$\n\\int_0^1 x^2\\,dx=\\frac{1}{3}\n$$'}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelectorAll('.katex')).toHaveLength(2)
    expect(container.querySelector('.katex-display')).toBeInTheDocument()
    expect(container.querySelectorAll('math[xmlns="http://www.w3.org/1998/Math/MathML"]'))
      .toHaveLength(2)
  })

  it('renders a single-line bracket formula as one display block', () => {
    // The body already is math: an inline rewrite inside it used to nest
    // `$...$` in `$$...$$` and the balance pass escaped the whole formula.
    const { container } = render(
      <SafeMarkdown
        content={String.raw`\[\hat\mu=\frac{1}{n}\sum_i (X_i-\bar X)^2\]`}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelectorAll('.katex-display')).toHaveLength(1)
    expect(container.querySelectorAll('.katex-error')).toHaveLength(0)
  })

  it('keeps a malformed formula from swallowing the rest of the answer', () => {
    // From a real answer: the model wrapped an expression that already
    // contained `$` in `\(...\)`. remark-math then paired dollars across the
    // paragraph and KaTeX printed everything after it — including a code
    // fence — as one red blob.
    const formula = String.raw`\(-\sum_t\left$(m_{it}v_t' + v_t m_{it}'\right)$ +(n-1)\sum_t v_t v_t'\) 代码只保留了第一项。`
    const content = [
      '于是严格展开是',
      '',
      formula,
      '',
      '```python',
      'print(1)',
      '```',
      '',
      '**2. 下一节**'
    ].join('\n')
    const { container } = render(
      <SafeMarkdown content={content} onOpenExternal={() => undefined} />
    )

    expect(container.querySelectorAll('.katex-error')).toHaveLength(0)
    expect(container.querySelector('pre')?.textContent).toContain('print(1)')
    expect(screen.getByText('2. 下一节')).toBeInTheDocument()
    expect(screen.getByText(/代码只保留了第一项/)).toBeInTheDocument()
  })

  it('turns a fence that starts mid-sentence into a real code block', () => {
    // Models sometimes open the fence right after prose. CommonMark then reads
    // the *closing* marker as the opener and swallows everything below it.
    const content = ['说明： ```python', 'print(1)', '```', '', '后文'].join('\n')
    const { container } = render(
      <SafeMarkdown content={content} onOpenExternal={() => undefined} />
    )

    expect(container.querySelector('pre')?.textContent).toContain('print(1)')
    expect(screen.getByText('后文')).toBeInTheDocument()
    expect(screen.getByText('说明：')).toBeInTheDocument()
  })

  it('keeps untrusted formula commands from creating links or remote resources', () => {
    const { container } = render(
      <SafeMarkdown
        content={'$\\href{javascript:alert(1)}{危险链接}$\n\n$$\\includegraphics{https://example.com/a.png}$$'}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.katex')).toBeInTheDocument()
  })

  it('highlights fenced code that declares a language', () => {
    const { container } = render(
      <SafeMarkdown content={'```ts\nconst answer = 42\n```'} onOpenExternal={() => undefined} />
    )

    const code = container.querySelector('pre > code')
    expect(code).toHaveClass('hljs')
    expect(code).toHaveClass('language-ts')
    expect(container.querySelector('.hljs-keyword')).toHaveTextContent('const')
    expect(container.querySelector('.hljs-number')).toHaveTextContent('42')
    expect(container.querySelector('pre')?.textContent).toContain('const answer = 42')
  })

  it('leaves an unlabelled fence unhighlighted instead of guessing a language', () => {
    const { container } = render(
      <SafeMarkdown
        content={'```\nconst answer = 42\n2026-01-02 INFO ready\n```'}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelector('.hljs')).toBeNull()
    expect(container.querySelector('[class*="hljs-"]')).toBeNull()
    expect(container.querySelector('pre')?.textContent).toContain('2026-01-02 INFO ready')
  })

  it('leaves an unregistered language as plain code without failing the render', () => {
    const { container } = render(
      <SafeMarkdown content={'```brainfuck\n+++[>+<-]\n```'} onOpenExternal={() => undefined} />
    )

    expect(container.querySelector('[class*="hljs-"]')).toBeNull()
    expect(container.querySelector('pre')?.textContent).toContain('+++[>+<-]')
  })

  it('keeps KaTeX formulas out of the highlighter', () => {
    const { container } = render(
      <SafeMarkdown
        content={'$$\n\\int_0^1 x^2\\,dx=\\frac{1}{3}\n$$\n\n```ts\nconst answer = 42\n```'}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelector('.katex-display')).toBeInTheDocument()
    expect(container.querySelector('.katex .hljs')).toBeNull()
    expect(container.querySelectorAll('pre > code.hljs')).toHaveLength(1)
  })

  it('copies the raw text of a fenced block through the clipboard bridge', async () => {
    const copyText = vi.fn<(text: string) => Promise<void>>(async () => undefined)
    stubClipboard(copyText)

    render(
      <SafeMarkdown
        content={'```ts\nconst first = 1\nconst second = 2\n```'}
        onOpenExternal={() => undefined}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))

    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1))
    expect(copyText).toHaveBeenCalledWith('const first = 1\nconst second = 2\n')
  })

  it('reports a successful copy in the button label', async () => {
    stubClipboard(async () => undefined)

    render(
      <SafeMarkdown content={'```js\nconsole.log(1)\n```'} onOpenExternal={() => undefined} />
    )

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))

    expect(await screen.findByRole('button', { name: '已复制' })).toBeInTheDocument()
  })

  it('does not claim success when the clipboard write fails', async () => {
    stubClipboard(async () => {
      throw new Error('ipc unavailable')
    })

    render(
      <SafeMarkdown content={'```js\nconsole.log(1)\n```'} onOpenExternal={() => undefined} />
    )

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }))

    expect(await screen.findByRole('button', { name: '复制失败' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '已复制' })).toBeNull()
  })

  it('gives every fenced block one copy control and leaves inline code alone', () => {
    render(
      <SafeMarkdown
        content={'行内 `npm run dev`\n\n```js\nconsole.log(1)\n```\n\n```bash\nls -la\n```'}
        onOpenExternal={() => undefined}
      />
    )

    expect(screen.getAllByRole('button', { name: '复制代码' })).toHaveLength(2)
  })

  it('opens a larger SVG view, zooms, and closes with Escape', async () => {
    render(
      <SafeMarkdown
        content={
          '```svg\n' +
          '<svg viewBox="0 0 100 100"><title>主题</title><text x="10" y="20">标签</text></svg>\n' +
          '```'
        }
        onOpenExternal={() => undefined}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '放大配图' }))
    const dialog = await screen.findByRole('dialog', { name: '主题' })
    fireEvent.click(within(dialog).getByRole('button', { name: '放大' }))
    expect(within(dialog).getByText('150%')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '放大配图' })).toHaveFocus()
    )
  })

  it('shows the fence language and toggles wrapping for that block', () => {
    const { container } = render(
      <SafeMarkdown
        content={'```ts\nconst answer = 42\n```'}
        onOpenExternal={() => undefined}
      />
    )

    expect(container.querySelector('.markdown-code-block__lang')).toHaveTextContent('ts')
    const block = container.querySelector('.markdown-code-block')
    const wrap = screen.getByRole('button', { name: '自动换行' })
    expect(wrap).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(wrap)

    expect(wrap).toHaveAttribute('aria-pressed', 'true')
    expect(block).toHaveAttribute('data-wrap', 'true')
  })
})
