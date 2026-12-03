import { expect, test } from 'bun:test'
import { inWrittenOrder } from './glyph-order.ts'

test('Bengali and Tamil read in drawn order are put back in written order', () => {
  // "skuler boimela" and "svechchhasebokra shishuder", as the parser read them from a PDF.
  expect(inWrittenOrder('\u09B8\u09CD\u0995\u09C1\u09C7\u09B2\u09B0 \u09AC\u0987\u09C7\u09AE\u09B2\u09BE')).toBe('\u09B8\u09CD\u0995\u09C1\u09B2\u09C7\u09B0 \u09AC\u0987\u09AE\u09C7\u09B2\u09BE')
  expect(inWrittenOrder('\u09BF\u09B6\u09B6\u09C1\u09C7\u09A6\u09B0 \u09BF\u09B6\u0995\u09CD\u09B7\u09BE')).toBe('\u09B6\u09BF\u09B6\u09C1\u09A6\u09C7\u09B0 \u09B6\u09BF\u0995\u09CD\u09B7\u09BE')
  // A vowel drawn in two parts around its consonant becomes the one sign: Tamil "to" in "motor", Bengali "go".
  expect(inWrittenOrder('\u0BC7\u0BAE\u0BBE\u0B9F\u0BCD\u0B9F\u0BBE\u0BB0\u0BCD \u0BC6\u0BA4\u0BBE\u0B9F\u0BCD\u0B9F\u0BBF')).toBe('\u0BAE\u0BCB\u0B9F\u0BCD\u0B9F\u0BBE\u0BB0\u0BCD \u0BA4\u0BCA\u0B9F\u0BCD\u0B9F\u0BBF')
  // A sign after a conjunct is already where it belongs: "svechchha" keeps its "e", and the "e" drawn before "se" moves.
  expect(inWrittenOrder('\u09B8\u09CD\u09AC\u09C7\u099A\u09CD\u099B\u09BE\u09C7\u09B8\u09AC\u0995')).toBe('\u09B8\u09CD\u09AC\u09C7\u099A\u09CD\u099B\u09BE\u09B8\u09C7\u09AC\u0995')
  // The sign goes after the whole cluster it belongs to.
  expect(inWrittenOrder('\u09BF\u09B8\u09CD\u09A5\u09A4 \u09C7\u0995')).toBe('\u09B8\u09CD\u09A5\u09BF\u09A4 \u0995\u09C7')
})

test('text in written order is left alone', () => {
  for (const t of ['\u09B8\u09CD\u0995\u09C1\u09B2\u09C7\u09B0 \u09AC\u0987\u09AE\u09C7\u09B2\u09BE \u09B6\u09BF\u09B6\u09C1\u09A6\u09C7\u09B0', '\u0926\u093E\u0928 \u0915\u0940 \u0930\u0938\u0940\u0926 \u0915\u0947 \u0932\u093F\u090F', 'plain English, 2026']) expect(inWrittenOrder(t)).toBe(t)
  // A table of the signs themselves: each stands alone, with no letter to belong to.
  const table = '\u09BF \u09C7 \u09C8 \u25CC\u09BF, \u0995\u09C7\u09B2'
  expect(inWrittenOrder(table)).toBe(table)
})
