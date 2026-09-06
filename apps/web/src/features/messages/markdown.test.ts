import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown, safeHref, type Inline } from './markdown.js'

/** Flattens a tree to a readable shape so assertions read like the markup they check. */
function summarise(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text':
          return node.text
        case 'code':
          return `<code>${node.text}</code>`
        case 'strong':
          return `<b>${summarise(node.children)}</b>`
        case 'em':
          return `<i>${summarise(node.children)}</i>`
        case 'strike':
          return `<s>${summarise(node.children)}</s>`
        case 'link':
          return `<a ${node.href}>${summarise(node.children)}</a>`
        case 'mention':
          return `<@${node.handle}>`
      }
    })
    .join('')
}

const inline = (source: string) => summarise(parseInline(source))

describe('inline formatting', () => {
  it('handles the marks the roadmap asks for', () => {
    expect(inline('**bold**')).toBe('<b>bold</b>')
    expect(inline('*italic*')).toBe('<i>italic</i>')
    expect(inline('_italic_')).toBe('<i>italic</i>')
    expect(inline('~~struck~~')).toBe('<s>struck</s>')
    expect(inline('`code`')).toBe('<code>code</code>')
  })

  it('reads ** as bold rather than as two italics', () => {
    expect(inline('**bold**')).toBe('<b>bold</b>')
    expect(inline('a **b** c *d* e')).toBe('a <b>b</b> c <i>d</i> e')
  })

  it('nests marks', () => {
    expect(inline('**bold with _italic_ inside**')).toBe('<b>bold with <i>italic</i> inside</b>')
  })

  /** A code span is literal: whatever is in it is text, not markup. */
  it('does not format inside a code span', () => {
    expect(inline('`**not bold**`')).toBe('<code>**not bold**</code>')
    expect(inline('`[not](a-link)`')).toBe('<code>[not](a-link)</code>')
  })

  it('leaves unmatched markers alone', () => {
    // A marker with a space after it is arithmetic, not emphasis.
    expect(inline('2 * 3 * 4')).toBe('2 * 3 * 4')
    expect(inline('a ** b')).toBe('a ** b')
    expect(inline('snake_case_name')).toBe('snake<i>case</i>name')
  })

  it('leaves plain text plain', () => {
    expect(inline('just some words')).toBe('just some words')
    expect(inline('')).toBe('')
  })
})

describe('links', () => {
  it('reads both markdown links and bare URLs', () => {
    expect(inline('[the docs](https://example.com/a)')).toBe('<a https://example.com/a>the docs</a>')
    expect(inline('see https://example.com/x now')).toBe(
      'see <a https://example.com/x>https://example.com/x</a> now',
    )
  })

  it('keeps sentence punctuation out of the link', () => {
    expect(inline('go to https://example.com.')).toBe('go to <a https://example.com>https://example.com</a>.')
  })

  /**
   * The one that matters. A message body is text somebody else typed, and a link is the
   * one place it gets to choose something the browser will act on.
   */
  it('refuses a scheme that could execute, and shows it as text instead', () => {
    for (const href of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
    ]) {
      expect(safeHref(href), href).toBeNull()
      // And the whole construct falls back to being shown as written.
      expect(inline(`[click](${href})`), href).toBe(`[click](${href})`)
    }
  })

  it('allows the schemes a person actually shares', () => {
    expect(safeHref('https://example.com')).toBe('https://example.com')
    expect(safeHref('http://example.com')).toBe('http://example.com')
    expect(safeHref('mailto:someone@example.com')).toBe('mailto:someone@example.com')
    expect(safeHref('/c/general')).toBe('/c/general')
  })

  it('refuses an absurdly long href', () => {
    expect(safeHref(`https://example.com/${'a'.repeat(3000)}`)).toBeNull()
  })
})

describe('blocks', () => {
  it('reads a fenced code block, with its language', () => {
    const blocks = parseMarkdown('```ts\nconst x = 1\nconst y = 2\n```')

    expect(blocks).toEqual([{ kind: 'code', lang: 'ts', text: 'const x = 1\nconst y = 2' }])
  })

  it('reads a fence with no language', () => {
    expect(parseMarkdown('```\nplain\n```')).toEqual([{ kind: 'code', lang: null, text: 'plain' }])
  })

  /** Losing the text because someone forgot a closing fence would be much worse. */
  it('runs an unterminated fence to the end rather than dropping it', () => {
    expect(parseMarkdown('```\nstill here')).toEqual([
      { kind: 'code', lang: null, text: 'still here' },
    ])
  })

  it('does not format inside a code block', () => {
    const blocks = parseMarkdown('```\n**not bold** and [not](https://a.example) a link\n```')
    expect(blocks[0]).toEqual({
      kind: 'code',
      lang: null,
      text: '**not bold** and [not](https://a.example) a link',
    })
  })

  it('reads a blockquote, including the formatting inside it', () => {
    const blocks = parseMarkdown('> quoted **strongly**')

    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.kind).toBe('quote')
    const quote = blocks[0] as Extract<(typeof blocks)[number], { kind: 'quote' }>
    expect(quote.children[0]?.kind).toBe('paragraph')
  })

  it('reads both kinds of list, and keeps them apart', () => {
    const bullets = parseMarkdown('- one\n- two\n* three')
    expect(bullets).toHaveLength(1)
    expect(bullets[0]).toMatchObject({ kind: 'list', ordered: false })

    const numbered = parseMarkdown('1. first\n2. second')
    expect(numbered[0]).toMatchObject({ kind: 'list', ordered: true })

    // A bulleted list followed by a numbered one is two lists, not one confused one.
    expect(parseMarkdown('- a\n1. b')).toHaveLength(2)
  })

  it('splits paragraphs on a blank line', () => {
    const blocks = parseMarkdown('first para\n\nsecond para')

    expect(blocks).toHaveLength(2)
    expect(blocks.every((b) => b.kind === 'paragraph')).toBe(true)
  })

  it('keeps a soft line break inside one paragraph', () => {
    const blocks = parseMarkdown('line one\nline two')
    expect(blocks).toHaveLength(1)
  })

  it('starts a new block when a list or quote interrupts a paragraph', () => {
    expect(parseMarkdown('some text\n- a list item')).toHaveLength(2)
    expect(parseMarkdown('some text\n> a quote')).toHaveLength(2)
  })

  it('produces nothing for an empty or blank message', () => {
    expect(parseMarkdown('')).toEqual([])
    expect(parseMarkdown('   \n\n  ')).toEqual([])
  })

  /**
   * The parser never emits markup, so there is nothing for a payload to break out of —
   * angle brackets are just characters in a text node.
   */
  it('treats HTML as the text it is', () => {
    const blocks = parseMarkdown('<script>alert(1)</script>')

    expect(blocks).toEqual([
      { kind: 'paragraph', children: [{ kind: 'text', text: '<script>alert(1)</script>' }] },
    ])
  })

  it('handles a realistic message with several kinds of block', () => {
    const blocks = parseMarkdown(
      'Here is **the plan**:\n\n- ship it\n- see what breaks\n\n> as somebody said\n\n```sh\npnpm test\n```',
    )

    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'list', 'quote', 'code'])
  })
})

/**
 * Mentions use the pattern from packages/shared, so what the renderer highlights is
 * exactly what the server stored as a notification.
 */
describe('mentions', () => {
  it('recognises a handle and the two special names', () => {
    expect(inline('@ada')).toBe('<@ada>')
    expect(inline('hello @channel')).toBe('hello <@channel>')
    expect(inline('@here now')).toBe('<@here> now')
  })

  it('leaves sentence punctuation out of the handle', () => {
    expect(inline('thanks @ada.')).toBe('thanks <@ada>.')
    expect(inline('@ada, @grace')).toBe('<@ada>, <@grace>')
    expect(inline('@dev-admin here')).toBe('<@dev-admin> here')
  })

  /** Same rule as the parser in shared: an email address is not a mention. */
  it('is not fooled by an email address', () => {
    expect(inline('someone@example.com')).toBe('someone@example.com')
  })

  it('does not find one inside code', () => {
    expect(inline('`@here`')).toBe('<code>@here</code>')
  })

  it('leaves a bare @ alone', () => {
    expect(inline('@ and @a')).toBe('@ and @a')
  })

  it('finds one inside other formatting', () => {
    expect(inline('**@ada**')).toBe('<b><@ada></b>')
  })
})
