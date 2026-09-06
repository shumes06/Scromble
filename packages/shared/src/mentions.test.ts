import { describe, expect, it } from 'vitest'
import { parseMentions, withoutCode } from './mentions.js'

const handles = (body: string) =>
  parseMentions(body).map((m) => (m.kind === 'user' ? `@${m.handle}` : `@${m.kind}`))

describe('parsing mentions', () => {
  it('finds a handle, and the two special ones', () => {
    expect(handles('hello @ada')).toEqual(['@ada'])
    expect(handles('@channel listen up')).toEqual(['@channel'])
    expect(handles('anyone about? @here')).toEqual(['@here'])
  })

  it('finds several, in the order they appear, without repeating', () => {
    expect(handles('@ada and @grace and @ada again')).toEqual(['@ada', '@grace'])
  })

  it('is case-insensitive about the handle but reports it lowercased', () => {
    expect(handles('@Ada @HERE')).toEqual(['@ada', '@here'])
  })

  /** Otherwise every email address in the workspace mentions somebody. */
  it('is not fooled by an email address', () => {
    expect(handles('write to someone@example.com about it')).toEqual([])
    expect(handles('ada@example.com')).toEqual([])
  })

  it('does not mention a URL fragment', () => {
    expect(handles('https://example.com/@ada')).toEqual([])
  })

  /**
   * Someone explaining how `@here` works must not thereby use it. This is the difference
   * between the feature being usable and being a trap.
   */
  it('ignores mentions inside code', () => {
    expect(handles('type `@here` to shout')).toEqual([])
    expect(handles('```\n@channel\n```')).toEqual([])
    expect(handles('`@ada` but also @grace')).toEqual(['@grace'])
  })

  it('still finds a mention after an unterminated code fence has swallowed the rest', () => {
    // The fence runs to the end, so nothing after it is a mention — matching how the
    // renderer will show it.
    expect(handles('@ada\n```\n@grace')).toEqual(['@ada'])
  })

  it('leaves sentence punctuation out of the handle', () => {
    expect(handles('thanks @ada.')).toEqual(['@ada'])
    expect(handles('@ada, @grace: hello')).toEqual(['@ada', '@grace'])
  })

  it('accepts the punctuation a handle may actually contain', () => {
    expect(handles('@dev-admin and @some.one and @under_score')).toEqual([
      '@dev-admin',
      '@some.one',
      '@under_score',
    ])
  })

  it('ignores something too short to be a handle', () => {
    expect(handles('@a')).toEqual([])
    expect(handles('@')).toEqual([])
  })

  it('finds a mention at the very start and after a bracket', () => {
    expect(handles('@ada hello')).toEqual(['@ada'])
    expect(handles('(@ada)')).toEqual(['@ada'])
  })

  it('finds nothing in a message with nothing in it', () => {
    expect(handles('')).toEqual([])
    expect(handles('no mentions here')).toEqual([])
  })
})

describe('blanking out code', () => {
  /** Length is preserved so nothing downstream shifts position. */
  it('keeps the text the same length', () => {
    const body = 'before `code` after'
    expect(withoutCode(body)).toHaveLength(body.length)
    expect(withoutCode(body)).toBe('before        after')
  })

  it('blanks a fenced block and leaves the rest alone', () => {
    const body = 'a\n```\n@here\n```\nb'
    const blanked = withoutCode(body)
    expect(blanked).toHaveLength(body.length)
    expect(blanked.startsWith('a\n')).toBe(true)
    expect(blanked.endsWith('\nb')).toBe(true)
    expect(blanked).not.toContain('@here')
  })
})
