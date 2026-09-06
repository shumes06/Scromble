import { MENTION_HANDLE, startsMentionAt } from '@scromble/shared'

/**
 * A small markdown parser covering exactly what the roadmap asks for: bold, italic,
 * strike, inline code, code blocks, blockquotes, lists and links.
 *
 * It produces a tree, never a string of HTML. That is the whole security argument —
 * the renderer turns these nodes into React elements, so there is no markup to inject
 * into and nothing to sanitise afterwards. A library plus a sanitiser would be two
 * dependencies and a configuration to get wrong, in exchange for syntax nobody here is
 * going to type.
 */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'mention'; handle: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }
  | { kind: 'strike'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }

export type Block =
  | { kind: 'paragraph'; children: Inline[] }
  | { kind: 'code'; lang: string | null; text: string }
  | { kind: 'quote'; children: Block[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }

/**
 * Only schemes that cannot execute. `javascript:` is the obvious one, but `data:` can
 * carry a whole HTML document and `vbscript:` still exists — so this is an allowlist
 * rather than a denylist, and anything else falls back to being shown as plain text.
 */
export function safeHref(raw: string): string | null {
  const href = raw.trim()
  if (href.length === 0 || href.length > 2000) return null
  // A leading slash or fragment is same-origin and has no scheme to abuse.
  if (href.startsWith('/') || href.startsWith('#')) return href
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase()
  if (!scheme) return href
  return ['http', 'https', 'mailto'].includes(scheme) ? href : null
}

const INLINE_PATTERNS: Array<{
  re: RegExp
  build: (m: RegExpExecArray, recurse: (s: string) => Inline[]) => Inline | null
  /**
   * Some patterns depend on what came *before* them, which an anchored match cannot see.
   * A mention is the case: `@` only starts one at a boundary, or every email address in
   * the workspace mentions somebody.
   */
  guard?: (source: string, index: number) => boolean
}> = [
  // Code first: nothing inside a code span is markup.
  { re: /^`([^`\n]+)`/, build: (m) => ({ kind: 'code', text: m[1] ?? '' }) },
  // Two-character markers before one-character ones, or **bold** reads as *ital*ic*.
  //
  // Every one of these refuses whitespace just inside the marker, which is what stops
  // `2 * 3 * 4` turning into arithmetic in italics. It is the rule CommonMark uses and
  // the reason a marker with a space after it reads as the character it is.
  { re: /^\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*/, build: (m, r) => ({ kind: 'strong', children: r(m[1] ?? '') }) },
  { re: /^__(?!\s)([\s\S]+?)(?<!\s)__/, build: (m, r) => ({ kind: 'strong', children: r(m[1] ?? '') }) },
  { re: /^~~(?!\s)([\s\S]+?)(?<!\s)~~/, build: (m, r) => ({ kind: 'strike', children: r(m[1] ?? '') }) },
  { re: /^\*(?!\s)([^*\n]+?)(?<!\s)\*/, build: (m, r) => ({ kind: 'em', children: r(m[1] ?? '') }) },
  { re: /^_(?!\s)([^_\n]+?)(?<!\s)_/, build: (m, r) => ({ kind: 'em', children: r(m[1] ?? '') }) },
  {
    re: /^\[([^\]]*)\]\(([^)\s]+)\)/,
    build: (m, r) => {
      const href = safeHref(m[2] ?? '')
      // An unusable scheme is not an error; the text is simply shown as written.
      return href === null ? null : { kind: 'link', href, children: r(m[1] ?? '') }
    },
  },
  {
    // Both halves come from packages/shared, so the highlight cannot disagree with the
    // notification the server stored.
    re: MENTION_HANDLE,
    guard: startsMentionAt,
    build: (m) => {
      const handle = (m[1] ?? '').toLowerCase()
      return handle.length < 2 ? null : { kind: 'mention', handle }
    },
  },
  {
    // The final character may not be sentence punctuation, so "see https://x.example."
    // links the URL and leaves the full stop in the sentence where it belongs. Trimming
    // afterwards would not do: the parser advances by what the pattern matched, so the
    // pattern has to be the thing that stops short.
    re: /^https?:\/\/[^\s<>()[\]"']*[^\s<>()[\]"'.,;:!?]/,
    build: (m) => {
      const href = safeHref(m[0] ?? '')
      return href === null ? null : { kind: 'link', href, children: [{ kind: 'text', text: href }] }
    },
  },
]

export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  let buffer = ''
  let i = 0

  const flush = () => {
    if (buffer.length > 0) {
      out.push({ kind: 'text', text: buffer })
      buffer = ''
    }
  }

  while (i < source.length) {
    const rest = source.slice(i)
    let matched = false

    for (const pattern of INLINE_PATTERNS) {
      if (pattern.guard && !pattern.guard(source, i)) continue
      const m = pattern.re.exec(rest)
      if (!m) continue

      const node = pattern.build(m, parseInline)
      if (node === null) break // Recognised the shape, rejected it; fall through to text.

      flush()
      out.push(node)
      i += m[0].length
      matched = true
      break
    }

    if (!matched) {
      buffer += source[i]
      i++
    }
  }

  flush()
  return out
}

const LIST_ITEM = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i] ?? ''

    if (line.trim() === '') {
      i++
      continue
    }

    // Fenced code. An unterminated fence runs to the end rather than losing the text.
    const fence = /^```([\w+-]*)\s*$/.exec(line.trim())
    if (fence) {
      const lang = fence[1] ? fence[1] : null
      const body: string[] = []
      i++
      while (i < lines.length && (lines[i] ?? '').trim() !== '```') {
        body.push(lines[i] ?? '')
        i++
      }
      i++ // the closing fence, if there was one
      blocks.push({ kind: 'code', lang, text: body.join('\n') })
      continue
    }

    if (line.startsWith('>')) {
      const quoted: string[] = []
      while (i < lines.length && (lines[i] ?? '').startsWith('>')) {
        quoted.push((lines[i] ?? '').replace(/^>\s?/, ''))
        i++
      }
      blocks.push({ kind: 'quote', children: parseMarkdown(quoted.join('\n')) })
      continue
    }

    const item = LIST_ITEM.exec(line)
    if (item) {
      const ordered = /\d/.test(item[1] ?? '')
      const items: Inline[][] = []
      while (i < lines.length) {
        const next = LIST_ITEM.exec(lines[i] ?? '')
        if (!next) break
        // A dash list and a numbered list next to each other are two lists.
        if (/\d/.test(next[1] ?? '') !== ordered) break
        items.push(parseInline(next[2] ?? ''))
        i++
      }
      blocks.push({ kind: 'list', ordered, items })
      continue
    }

    // A paragraph runs until a blank line or the start of another kind of block.
    const paragraph: string[] = []
    while (i < lines.length) {
      const current = lines[i] ?? ''
      if (
        current.trim() === '' ||
        current.startsWith('>') ||
        current.trim().startsWith('```') ||
        LIST_ITEM.test(current)
      ) {
        break
      }
      paragraph.push(current)
      i++
    }
    blocks.push({ kind: 'paragraph', children: parseInline(paragraph.join('\n')) })
  }

  return blocks
}
