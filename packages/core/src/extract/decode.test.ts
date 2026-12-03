import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { decodeText } from './decode.ts'

// Each text saved in the encoding it is named for (test-fixtures/encodings.json, bytes as hex).
const samples = (await Bun.file(join(import.meta.dir, '..', '..', 'test-fixtures', 'encodings.json')).json()) as Record<string, { text: string; hex: string }>
const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (b) => Number.parseInt(b, 16))

for (const [encoding, { text, hex }] of Object.entries(samples)) {
  test(`${encoding} is read as it was written`, () => {
    expect(decodeText(bytes(hex))).toBe(text)
  })
}

test('UTF-8 is read as before, with or without its mark, and a stray byte does not change that', () => {
  const text = 'Minutes: \u0926\u093E\u0928 \u0915\u0940 \u0930\u0938\u0940\u0926, caf\u00E9, \u9884\u7B97.'
  const utf8 = new TextEncoder().encode(text)
  expect(decodeText(utf8)).toBe(text)
  expect(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]))).toBe(text)
  expect(decodeText(new TextEncoder().encode('plain ASCII'))).toBe('plain ASCII')
  expect(decodeText(new Uint8Array(0))).toBe('')
  // A long UTF-8 file with one bad byte stays UTF-8.
  const long = new TextEncoder().encode(`${text} `.repeat(200))
  long[1000] = 0xff
  expect(decodeText(long)).toContain('\u0926\u093E\u0928')
})

test('UTF-16 with a byte-order mark, and a binary file', () => {
  const le = Uint8Array.from([0xff, 0xfe, ...bytes(samples['utf-16le']!.hex)])
  expect(decodeText(le)).toBe(samples['utf-16le']!.text)
  // Zeros on both sides of the pairs: not text.
  expect(decodeText(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13, 0x49, 0, 1, 0, 0, 0, 0, 7]))).toBeNull()
  expect(decodeText(Uint8Array.from({ length: 4000 }, (_, i) => 0x80 + ((i * 37) % 0x80)))).toBeNull()
})
