// The web addresses written in a message's text, and the text laid out around them. The toolkit draws no run of
// another style inside a text, so a line that holds an address is drawn word by word, with the address as a control.

/** What may follow an address in a sentence without being part of it. */
const TRAILING = /[.,;:!?'"*_…]+$/
const WRITTEN = /https?:\/\/[^\s<>"`]+/gi

/**
 * The address the system is given for one written in a message, or null. Only a web page is ever opened from what
 * a message says: no other scheme, and nothing that is not an address.
 */
export function webAddress(written: string): string | null {
  if (!/^https?:\/\//i.test(written)) return null
  try {
    const url = new URL(written)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url.href : null
  } catch {
    return null
  }
}

const OPENS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }
const count = (text: string, mark: string) => text.split(mark).length - 1

/** Where the address at the head of `rest` ends: before the punctuation of the sentence around it. */
function addressEnd(rest: string): number {
  let end = rest.length
  for (;;) {
    const kept = rest.slice(0, end).replace(TRAILING, '')
    const last = kept.at(-1) ?? ''
    const open = OPENS[last]
    // A closing bracket belongs to the address only when the address opened it.
    if (!open || count(kept, last) <= count(kept, open)) return kept.length
    end = kept.length - 1
  }
}

/** A word of a line, or an address in it. `space`: a space follows it. */
export type Piece = { text: string; link?: string; space: boolean }
/** Lines of plain text, or one line that holds addresses. `gap`: the empty lines before it. */
export type Block = { gap: number; text: string } | { gap: number; pieces: Piece[] }

function piecesOf(line: string): Piece[] | null {
  const pieces: Piece[] = []
  let linked = false
  for (const [word] of line.matchAll(/\S+/g)) {
    let at = 0
    for (const found of word.matchAll(WRITTEN)) {
      const written = found[0].slice(0, addressEnd(found[0]))
      const link = webAddress(written)
      if (!link) continue
      if (found.index > at) pieces.push({ text: word.slice(at, found.index), space: false })
      pieces.push({ text: written, link, space: false })
      at = found.index + written.length
      linked = true
    }
    if (at < word.length) pieces.push({ text: word.slice(at), space: false })
    pieces.at(-1)!.space = true
  }
  return linked ? pieces : null
}

/**
 * A text as the blocks it is drawn in. Past `most` addresses the rest of it is plain text, so that a message made
 * of thousands of them stays quick to draw and to go through with Tab.
 */
export function blocksOf(text: string, most = 200): Block[] {
  const blocks: Block[] = []
  /** The lines of the plain text that is being gathered, and the empty lines before it. */
  let plain: string[] = []
  let gap = 0
  /** The empty lines since the last line with words. */
  let empty = 0
  let links = 0
  const flush = () => {
    if (plain.length) blocks.push({ gap, text: plain.join('\n') })
    plain = []
  }
  for (const line of text.replaceAll('\r\n', '\n').split('\n')) {
    if (!line.trim()) {
      empty++
      continue
    }
    const pieces = links < most && line.includes('://') ? piecesOf(line) : null
    if (pieces) {
      flush()
      links += pieces.filter((p) => p.link).length
      blocks.push({ gap: empty, pieces })
    } else {
      // Inside plain text an empty line is one of its lines; before it, room above the block.
      if (plain.length) plain.push(...Array<string>(empty).fill(''))
      else gap = empty
      plain.push(line)
    }
    empty = 0
  }
  flush()
  if (blocks[0]) blocks[0].gap = 0
  return blocks
}
