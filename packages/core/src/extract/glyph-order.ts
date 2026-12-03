// PDF text of Bengali, Tamil and their neighbours, read in the order the glyphs are drawn.
//
// Some vowel signs of the Indic scripts are drawn to the left of the consonant they follow: Bengali "ke" is written
// ক + ে and drawn ে ক. The parser hands back the drawn order for those scripts (measured on PDFs made by macOS:
// 7 of 16 Bengali words and 7 of 10 Tamil words came out as written, all of the Kannada and nearly all of the
// Hindi), and a word read that way is another word to search. Nothing else is out of place in such text, so the
// signs are put back.

/** Vowel signs drawn before their consonant: Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Malayalam. */
const BEFORE = '[\\u093F\\u09BF\\u09C7\\u09C8\\u0A3F\\u0ABF\\u0B47\\u0B48\\u0BC6-\\u0BC8\\u0D46-\\u0D48]'
const NUKTA = '[\\u093C\\u09BC\\u0A3C\\u0ABC\\u0B3C]'
const VIRAMA = '[\\u094D\\u09CD\\u0A4D\\u0ACD\\u0B4D\\u0BCD\\u0D4D]'
const VOWEL = '\\u0904-\\u0914\\u0985-\\u0994\\u0A05-\\u0A14\\u0A85-\\u0A94\\u0B05-\\u0B14\\u0B85-\\u0B94\\u0D05-\\u0D14'
// A sign where writing never puts one, with a letter after it to belong to: at the start of a word, after another
// sign, after a vowel letter. Written text has none. (A sign standing alone, as in a table of the signs, has no
// letter after it.)
const MISPLACED = new RegExp(`(?:(?<![\\p{L}${NUKTA.slice(1, -1)}])|(?<=[${VOWEL}]))${BEFORE}(?=\\p{L})`, 'u')
// The sign, then the consonant it belongs to with whatever is joined to it. A sign straight after a conjunct is
// where it was written: the parser reads a conjunct and its sign in written order even on such a page (measured:
// with those moved as well, 11 of 16 Bengali words came out right; left alone, 15).
const DRAWN = new RegExp(`(?<!${VIRAMA}\\p{L}${NUKTA}?)(${BEFORE})(\\p{L}${NUKTA}?(?:${VIRAMA}\\p{L}${NUKTA}?)*)`, 'gu')

/**
 * `text` with the vowel signs that were read ahead of their consonants put after them, if it was read in drawn
 * order; otherwise `text` itself. One sign out of place says it was: text in written order has none. Vowels drawn in
 * two parts around the consonant (Bengali and Tamil "o") come back together when the text is composed.
 */
export function inWrittenOrder(text: string): string {
  if (!MISPLACED.test(text)) return text
  return text.replace(DRAWN, '$2$1').normalize('NFC')
}
