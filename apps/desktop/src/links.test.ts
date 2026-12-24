import { describe, expect, it } from 'bun:test'
import { blocksOf, webAddress } from './links'

const links = (text: string) => blocksOf(text).flatMap((b) => ('pieces' in b ? b.pieces.filter((p) => p.link).map((p) => p.link) : []))

describe('the address the system is given', () => {
  it('is a web page and nothing else', () => {
    expect(webAddress('https://example.org/a?b=1#c')).toBe('https://example.org/a?b=1#c')
    expect(webAddress('HTTP://Example.org')).toBe('http://example.org/')
    for (const other of ['file:///etc/passwd', 'javascript:alert(1)', 'mailto:sam@example.org', 'ftp://example.org/a', 'message://%3Ca%3E', 'smb://server/share', 'example.org', '-a Calculator', 'https://', ' https://example.org']) expect(webAddress(other)).toBeNull()
  })
})

describe('the addresses in a text', () => {
  it('are found without the punctuation of the sentence around them', () => {
    expect(links('See https://example.org/a. Then (https://example.org/b), <https://example.org/c> and "https://example.org/d"!')).toEqual(['https://example.org/a', 'https://example.org/b', 'https://example.org/c', 'https://example.org/d'])
    // A bracket the address opened is its own, as is a mark in the middle of it.
    expect(links('https://en.wikipedia.org/wiki/Well_(water) [1](https://example.org/x,y;z)')).toEqual(['https://en.wikipedia.org/wiki/Well_(water)', 'https://example.org/x,y;z'])
  })

  it('are only web pages', () => {
    expect(links('file:///etc/passwd javascript:alert(1) mailto:sam@example.org ftp://example.org/a smb://server/share www.example.org')).toEqual([])
    expect(blocksOf('file:///etc/passwd and ftp://example.org')).toEqual([{ gap: 0, text: 'file:///etc/passwd and ftp://example.org' }])
  })

  it('leave the text around them whole, word by word in their own line', () => {
    expect(blocksOf('Hi Sam,\n\nThe form is here:\nhttps://example.org/form (two pages).\n\n\nThanks,\n\nPriya')).toEqual([
      { gap: 0, text: 'Hi Sam,\n\nThe form is here:' },
      { gap: 0, pieces: [{ text: 'https://example.org/form', link: 'https://example.org/form', space: true }, { text: '(two', space: true }, { text: 'pages).', space: true }] },
      { gap: 2, text: 'Thanks,\n\nPriya' },
    ])
    expect(blocksOf('\n\nsee (https://example.org/a), ok')).toEqual([
      { gap: 0, pieces: [{ text: 'see', space: true }, { text: '(', space: false }, { text: 'https://example.org/a', link: 'https://example.org/a', space: false }, { text: '),', space: true }, { text: 'ok', space: true }] },
    ])
  })

  it('are plain text past the most that are drawn', () => {
    const blocks = blocksOf('https://example.org/1\nhttps://example.org/2\nhttps://example.org/3', 2)
    expect(blocks.map((b) => 'pieces' in b)).toEqual([true, true, false])
  })
})
