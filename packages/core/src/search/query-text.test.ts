import { expect, test } from 'bun:test'
import { ftsTerms, inflections, inflects, nameDate, nameWords, oneEditApart, queryTokens, searchText } from './query-text.ts'

test('inflections offers the other number of a word', () => {
  expect(inflections('agreements')).toContain('agreement')
  expect(inflections('invoices')).toContain('invoice')
  expect(inflections('boxes')).toContain('box')
  expect(inflections('policies')).toEqual(['policy'])
  expect(inflections('policy')).toContain('policies')
  expect(inflections('album')).toContain('albums')
  // Not words with digits, short words or function words.
  expect(inflections('p1s')).toEqual([])
  expect(inflections('is')).toEqual([])
  expect(inflections('this')).toEqual([])
})

test('nameWords takes apart names written as one word', () => {
  expect(nameWords('QuickTerminalScreen.swift')).toBe('Quick Terminal Screen')
  expect(nameWords('MCPToolCommandOutput.swift')).toBe('MCP Tool Command Output')
  expect(nameWords('Form16 FY2025.pdf')).toBe('Form 16 FY 2025')
  expect(nameWords('annual-report 2024.pdf')).toBe('')
  expect(nameWords('IMG_4544.JPG')).toBe('')
  expect(nameWords('clasp.mp3')).toBe('')
  expect(nameWords('scan_vxr3pkov1uk8.pdf')).toBe('')
})

test('nameDate reads the date a file is named for', () => {
  const day = (name: string) => {
    const t = nameDate(name)
    return t === null ? null : new Date(t * 1000).toISOString().slice(0, 10)
  }
  expect(day('2024-03-15 electricity bill.pdf')).toBe('2024-03-15')
  expect(day('IMG_20240315_101500.jpg')).toBe('2024-03-15')
  expect(day('Receipt_15Aug2026_125148.pdf')).toBe('2026-08-15')
  expect(day('ChatGPT Image Jun 10, 2026, 10_45_08 AM.png')).toBe('2026-06-10')
  expect(day('minutes March 2024.md')).toBe('2024-03-01')
  expect(day('budget-2025-06.xlsx')).toBe('2025-06-01')
  expect(day('Kalakriti 2026 Scoring Sheets.pdf')).toBe('2026-01-01')
  expect(day('wallpaper 1920x1080.png')).toBeNull()
  expect(day('notes 2024-02-31.txt')).toBe('2024-02-01')
  expect(day('report v2.pdf')).toBeNull()
})

test('oneEditApart accepts one added, dropped, changed or swapped letter', () => {
  for (const [a, b] of [
    ['rentel', 'rental'],
    ['pasport', 'passport'],
    ['referrence', 'reference'],
    ['signature', 'singature'],
  ]) {
    expect(oneEditApart(a!, b!)).toBe(true)
    expect(oneEditApart(b!, a!)).toBe(true)
  }
  expect(oneEditApart('rental', 'rental')).toBe(false)
  expect(oneEditApart('marathon', 'marathi')).toBe(false)
  expect(oneEditApart('form', 'forums')).toBe(false)
})

test('searchText gives a word one form however it was typed or extracted', () => {
  // Most text is left as it is, the same string.
  const plain = 'Minutes of the trustees meeting, 14 March.'
  expect(searchText(plain)).toBe(plain)
  // A soft hyphen from a PDF line break, a ligature, full-width letters.
  expect(searchText('exam\u00ADple of\uFB01ce \uFF21\uFF22\uFF23')).toBe('example office ABC')
  // Arabic: short vowels and tatweel dropped, one alef, presentation forms as letters.
  expect(searchText('\u0645\u064F\u062F\u064E\u0631\u0651\u0650\u0633')).toBe('\u0645\u062F\u0631\u0633')
  expect(searchText('\u0623\u062D\u0645\u062F \u0625\u0644\u0649')).toBe('\u0627\u062D\u0645\u062F \u0627\u0644\u064A')
  expect(searchText('\uFEFB')).toBe('\u0644\u0627')
  // "al-madina" as a PDF font spells it (shaped glyphs, a Persian yeh) is the word as typed.
  expect(searchText('\u0627\uFEDF\uFEE4\uFEAA\uFBFE\uFEE8\uFE94')).toBe('\u0627\u0644\u0645\u062F\u064A\u0646\u0629')
  // Bengali written with a joiner, and its vowel sign written in two parts.
  expect(searchText('\u09B0\u200D\u09CD\u09AF')).toBe('\u09B0\u09CD\u09AF')
  expect(searchText('\u0995\u09C7\u09BE')).toBe('\u0995\u09CB')
  // A zero-width space is a word break.
  expect(searchText('\u0E44\u0E17\u0E22\u200B\u0E14\u0E35')).toBe('\u0E44\u0E17\u0E22 \u0E14\u0E35')
})

test('ftsTerms keeps vowel signs inside their words and strips accents', () => {
  expect(ftsTerms('\u0926\u093F\u0928 \u0926\u093E\u0928')).toEqual(['\u0926\u093F\u0928', '\u0926\u093E\u0928'])
  expect(ftsTerms('Caf\u00E9 cafe\u0301 NA\u00CFVE')).toEqual(['cafe', 'cafe', 'naive'])
  expect(ftsTerms('C++ a-b 2024/00157')).toEqual(['c', 'a', 'b', '2024', '00157'])
  expect(queryTokens('exam\u00ADple "two words"')).toEqual(['example', 'two words'])
})

test('searchText sets apart the words of scripts written without spaces', () => {
  // Chinese, Japanese and Thai, by the runtime's dictionary; a Latin word written against them stays whole.
  expect(searchText('\u6211\u4EEC\u660E\u5929\u53BB\u5317\u4EAC\u5F00\u4F1A')).toBe('\u6211\u4EEC \u660E\u5929 \u53BB \u5317\u4EAC \u5F00\u4F1A')
  expect(searchText('PDF\u4F1A\u8B70\u306E\u8B70\u4E8B\u9332v2')).toBe('PDF \u4F1A\u8B70 \u306E \u8B70\u4E8B \u9332 v2')
  expect(queryTokens('\u0E09\u0E31\u0E19\u0E08\u0E30\u0E44\u0E1B\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21')).toEqual(['\u0E09\u0E31\u0E19', '\u0E08\u0E30', '\u0E44\u0E1B', '\u0E1B\u0E23\u0E30\u0E0A\u0E38\u0E21'])
  // Done once is done: the index and the query see the same words.
  const once = searchText('\u6771\u4EAC\u90FD\u306B\u884C\u304D\u307E\u3057\u305F\u3002meeting')
  expect(searchText(once)).toBe(once)
  // Half-width kana, and Hebrew with its points.
  expect(searchText('\uFF76\uFF80\uFF76\uFF85')).toBe('\u30AB\u30BF\u30AB\u30CA')
  expect(searchText('\u05E9\u05C1\u05B8\u05DC\u05D5\u05B9\u05DD')).toBe('\u05E9\u05DC\u05D5\u05DD')
  // Korean keeps its spaces; a word is matched with its endings.
  expect(searchText('\uD559\uAD50\uC5D0\uC11C \uD68C\uC758')).toBe('\uD559\uAD50\uC5D0\uC11C \uD68C\uC758')
  expect([inflects('\uD559\uAD50'), inflects('\u9884\u7B97'), inflects('\u0915\u0940'), inflects('\u0930\u0938\u0940\u0926'), inflects('ab')]).toEqual([true, true, false, true, false])
})
