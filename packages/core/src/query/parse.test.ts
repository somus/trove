import { describe, expect, test } from 'bun:test'
import type { ParserVocabulary, SearchFilters } from '../types.ts'
import { parseQuery, removeChip } from './index.ts'

/** Unix seconds from an ISO string with an explicit offset. */
const at = (iso: string) => Date.parse(iso) / 1000

function vocab(nowIso: string, timeZone: string): ParserVocabulary {
  return {
    sources: [
      { id: 1, name: 'Backup Drive' },
      { id: 2, name: 'Work Docs' },
      { id: 3, name: 'Work' },
      { id: 4, name: 'March Reports' },
    ],
    contexts: [
      { id: 7, name: 'NGO' },
      { id: 8, name: 'Work' },
    ],
    now: at(nowIso),
    timeZone,
  }
}

// Wednesday 25 Nov 2026, 15:30 in Kolkata.
const KOLKATA = vocab('2026-11-25T15:30:00+05:30', 'Asia/Kolkata')
// Wednesday 25 Nov 2026, 10:00 in Los Angeles (PST).
const LA = vocab('2026-11-25T10:00:00-08:00', 'America/Los_Angeles')

interface Case {
  q: string
  text: string
  labels?: string[]
  /** Modified range as ISO strings with offsets, '' for an open bound. */
  modified?: [string, string]
  /** A preferred period: nothing is filtered and the words stay in the text. */
  prefer?: [string, string]
  filters?: Omit<SearchFilters, 'modified'>
}

function check(v: ParserVocabulary, c: Case) {
  const p = parseQuery(c.q, v)
  expect(p.text).toBe(c.text)
  expect(p.chips.map((ch) => ch.label)).toEqual(c.labels ?? [])
  for (const ch of p.chips) expect(c.q.slice(ch.start, ch.end)).toBe(ch.raw)
  const { modified, ...rest } = p.filters
  if (c.modified) {
    const [from, to] = c.modified
    expect(modified).toEqual({ ...(from ? { from: at(from) } : {}), ...(to ? { to: at(to) } : {}) })
  } else {
    expect(modified).toBeUndefined()
  }
  expect(rest).toEqual(c.filters ?? {})
  expect(p.prefer && [p.prefer.from, p.prefer.to]).toEqual(c.prefer?.map(at))
}

describe('dates in Asia/Kolkata', () => {
  const cases: Case[] = [
    { q: 'today', text: '', labels: ['Today'], modified: ['2026-11-25T00:00+05:30', '2026-11-26T00:00+05:30'] },
    { q: 'notes from yesterday', text: 'notes', labels: ['Yesterday'], modified: ['2026-11-24T00:00+05:30', '2026-11-25T00:00+05:30'] },
    { q: 'this week', text: '', labels: ['This week'], modified: ['2026-11-23T00:00+05:30', '2026-11-30T00:00+05:30'] },
    { q: 'minutes last week', text: 'minutes', labels: ['Last week'], modified: ['2026-11-16T00:00+05:30', '2026-11-23T00:00+05:30'] },
    { q: 'this month', text: '', labels: ['This month'], modified: ['2026-11-01T00:00+05:30', '2026-12-01T00:00+05:30'] },
    { q: 'last month', text: '', labels: ['Last month'], modified: ['2026-10-01T00:00+05:30', '2026-11-01T00:00+05:30'] },
    { q: 'this year', text: '', labels: ['This year'], modified: ['2026-01-01T00:00+05:30', '2027-01-01T00:00+05:30'] },
    { q: 'last year', text: '', labels: ['Last year'], modified: ['2025-01-01T00:00+05:30', '2026-01-01T00:00+05:30'] },
    { q: 'report in March', text: 'report', labels: ['March 2026'], modified: ['2026-03-01T00:00+05:30', '2026-04-01T00:00+05:30'] },
    { q: 'in December', text: '', labels: ['December 2025'], modified: ['2025-12-01T00:00+05:30', '2026-01-01T00:00+05:30'] },
    { q: 'in March 2024', text: '', labels: ['March 2024'], modified: ['2024-03-01T00:00+05:30', '2024-04-01T00:00+05:30'] },
    { q: 'march 2024 budget', text: 'march 2024 budget', labels: ['Prefer March 2024'], prefer: ['2024-03-01T00:00+05:30', '2024-04-01T00:00+05:30'] },
    { q: 'Sept 2025', text: 'Sept 2025', labels: ['Prefer September 2025'], prefer: ['2025-09-01T00:00+05:30', '2025-10-01T00:00+05:30'] },
    { q: 'taxes 2023', text: 'taxes 2023', labels: ['Prefer 2023'], prefer: ['2023-01-01T00:00+05:30', '2024-01-01T00:00+05:30'] },
    { q: 'report q1 2024', text: 'report q1 2024', labels: ['Prefer Q1 2024'], prefer: ['2024-01-01T00:00+05:30', '2024-04-01T00:00+05:30'] },
    { q: 'report in q3 2025', text: 'report', labels: ['Q3 2025'], modified: ['2025-07-01T00:00+05:30', '2025-10-01T00:00+05:30'] },
    { q: 'audit during 2023-24', text: 'audit', labels: ['2023-24'], modified: ['2023-01-01T00:00+05:30', '2025-01-01T00:00+05:30'] },
    { q: 'taxes in 2023', text: 'taxes', labels: ['2023'], modified: ['2023-01-01T00:00+05:30', '2024-01-01T00:00+05:30'] },
    { q: 'last 7 days', text: '', labels: ['Last 7 days'], modified: ['2026-11-18T00:00+05:30', ''] },
    { q: 'in the last two weeks', text: '', labels: ['Last 2 weeks'], modified: ['2026-11-11T00:00+05:30', ''] },
    { q: 'past 3 months', text: '', labels: ['Past 3 months'], modified: ['2026-08-25T00:00+05:30', ''] },
    { q: 'past week', text: '', labels: ['Past week'], modified: ['2026-11-18T00:00+05:30', ''] },
    { q: 'previous 1 year', text: '', labels: ['Previous 1 year'], modified: ['2025-11-25T00:00+05:30', ''] },
    { q: 'before 2024', text: '', labels: ['Before 2024'], modified: ['', '2024-01-01T00:00+05:30'] },
    { q: 'after june', text: '', labels: ['After June 2026'], modified: ['2026-07-01T00:00+05:30', ''] },
    { q: 'since monday', text: '', labels: ['Since Mon 23 Nov'], modified: ['2026-11-23T00:00+05:30', ''] },
    { q: 'since wednesday', text: '', labels: ['Since Wed 25 Nov'], modified: ['2026-11-25T00:00+05:30', ''] },
    { q: 'since thursday', text: '', labels: ['Since Thu 19 Nov'], modified: ['2026-11-19T00:00+05:30', ''] },
    { q: 'since last week', text: '', labels: ['Since Last week'], modified: ['2026-11-16T00:00+05:30', ''] },
    { q: 'after 2026-01-15', text: '', labels: ['After 15 Jan 2026'], modified: ['2026-01-16T00:00+05:30', ''] },
    { q: 'between jan and mar', text: '', labels: ['January 2026 to March 2026'], modified: ['2026-01-01T00:00+05:30', '2026-04-01T00:00+05:30'] },
    { q: 'between 2022 and 2024', text: '', labels: ['2022 to 2024'], modified: ['2022-01-01T00:00+05:30', '2025-01-01T00:00+05:30'] },
    { q: 'from march 2025 to june 2025', text: '', labels: ['March 2025 to June 2025'], modified: ['2025-03-01T00:00+05:30', '2025-07-01T00:00+05:30'] },
    { q: 'after:2026-01-01', text: '', labels: ['After 1 Jan 2026'], modified: ['2026-01-01T00:00+05:30', ''] },
    { q: 'before:2026-03-01', text: '', labels: ['Before 1 Mar 2026'], modified: ['', '2026-03-01T00:00+05:30'] },
    { q: 'after:2025/06', text: '', labels: ['After June 2025'], modified: ['2025-06-01T00:00+05:30', ''] },
    { q: 'newer_than:7d', text: '', labels: ['Newer than 7 days'], modified: ['2026-11-18T15:30+05:30', ''] },
    { q: 'older_than:2m', text: '', labels: ['Older than 2 months'], modified: ['', '2026-09-25T15:30+05:30'] },
    { q: 'NEWER_THAN:1y', text: '', labels: ['Newer than 1 year'], modified: ['2025-11-25T15:30+05:30', ''] },
    {
      q: 'after:2026-01-01 before:2026-03-01',
      text: '',
      labels: ['After 1 Jan 2026', 'Before 1 Mar 2026'],
      modified: ['2026-01-01T00:00+05:30', '2026-03-01T00:00+05:30'],
    },
    { q: 'this year last month', text: '', labels: ['This year', 'Last month'], modified: ['2026-10-01T00:00+05:30', '2026-11-01T00:00+05:30'] },
    // Weekday anchors: the first is the most recent one at or before the second.
    { q: 'meeting between monday and friday', text: 'meeting', labels: ['Mon 16 Nov to Fri 20 Nov'], modified: ['2026-11-16T00:00+05:30', '2026-11-21T00:00+05:30'] },
    { q: 'between friday and monday', text: '', labels: ['Fri 20 Nov to Mon 23 Nov'], modified: ['2026-11-20T00:00+05:30', '2026-11-24T00:00+05:30'] },
    { q: 'from wednesday to wednesday', text: '', labels: ['Wed 25 Nov to Wed 25 Nov'], modified: ['2026-11-25T00:00+05:30', '2026-11-26T00:00+05:30'] },
    // Reversed explicit anchors cover both periods instead of an empty range.
    { q: 'between 2025 and 2023', text: '', labels: ['2025 to 2023'], modified: ['2023-01-01T00:00+05:30', '2026-01-01T00:00+05:30'] },
    { q: 'from this week to last week', text: '', labels: ['This week to Last week'], modified: ['2026-11-16T00:00+05:30', '2026-11-30T00:00+05:30'] },
    { q: 'between 2026-03-10 and 2026-03-01', text: '', labels: ['10 Mar 2026 to 1 Mar 2026'], modified: ['2026-03-01T00:00+05:30', '2026-03-11T00:00+05:30'] },
    { q: 'from june 2025 to march 2025', text: '', labels: ['June 2025 to March 2025'], modified: ['2025-03-01T00:00+05:30', '2025-07-01T00:00+05:30'] },
    // "from <month>" is a date unless a source or context has that name.
    { q: 'screenshot from september', text: '', labels: ['Screenshot', 'September 2026'], modified: ['2026-09-01T00:00+05:30', '2026-10-01T00:00+05:30'], filters: { kinds: ['image'], exts: ['png'] } },
    { q: 'notes from December', text: 'notes', labels: ['December 2025'], modified: ['2025-12-01T00:00+05:30', '2026-01-01T00:00+05:30'] },
    { q: 'notes from last week', text: 'notes', labels: ['Last week'], modified: ['2026-11-16T00:00+05:30', '2026-11-23T00:00+05:30'] },
  ]
  for (const c of cases) test(c.q, () => check(KOLKATA, c))
})

describe('time zone boundaries', () => {
  test('Kolkata just after midnight on New Year is already the new year', () => {
    const v = vocab('2026-01-01T00:10:00+05:30', 'Asia/Kolkata')
    check(v, { q: 'today', text: '', labels: ['Today'], modified: ['2026-01-01T00:00+05:30', '2026-01-02T00:00+05:30'] })
    check(v, { q: 'this year', text: '', labels: ['This year'], modified: ['2026-01-01T00:00+05:30', '2027-01-01T00:00+05:30'] })
    check(v, { q: 'last month', text: '', labels: ['Last month'], modified: ['2025-12-01T00:00+05:30', '2026-01-01T00:00+05:30'] })
    // 1 Jan 2026 is a Thursday, so this week started Monday 29 Dec.
    check(v, { q: 'this week', text: '', labels: ['This week'], modified: ['2025-12-29T00:00+05:30', '2026-01-05T00:00+05:30'] })
    // In UTC it is still 2025, but 2026 is the current year in Kolkata.
    check(v, { q: '2026', text: '2026', labels: ['Prefer 2026'], prefer: ['2026-01-01T00:00+05:30', '2027-01-01T00:00+05:30'] })
  })

  test('Kolkata just before midnight on 31 Dec is still the old year', () => {
    const v = vocab('2025-12-31T23:50:00+05:30', 'Asia/Kolkata')
    check(v, { q: 'this year', text: '', labels: ['This year'], modified: ['2025-01-01T00:00+05:30', '2026-01-01T00:00+05:30'] })
    // Next year is a period too (a plan for it); the year after is a number.
    check(v, { q: 'taxes 2026', text: 'taxes 2026', labels: ['Prefer 2026'], prefer: ['2026-01-01T00:00+05:30', '2027-01-01T00:00+05:30'] })
    check(v, { q: 'taxes 2027', text: 'taxes 2027' })
  })

  test('Los Angeles late on the last day of February', () => {
    // 2026-02-28 23:30 PST is already 1 March in UTC.
    const v = vocab('2026-02-28T23:30:00-08:00', 'America/Los_Angeles')
    check(v, { q: 'this month', text: '', labels: ['This month'], modified: ['2026-02-01T00:00-08:00', '2026-03-01T00:00-08:00'] })
    check(v, { q: 'today', text: '', labels: ['Today'], modified: ['2026-02-28T00:00-08:00', '2026-03-01T00:00-08:00'] })
    check(v, { q: 'in march', text: '', labels: ['March 2025'], modified: ['2025-03-01T00:00-08:00', '2025-04-01T00:00-07:00'] })
  })

  test('Los Angeles on New Year eve evening', () => {
    const v = vocab('2025-12-31T20:00:00-08:00', 'America/Los_Angeles')
    check(v, { q: 'this year', text: '', labels: ['This year'], modified: ['2025-01-01T00:00-08:00', '2026-01-01T00:00-08:00'] })
    check(v, { q: 'last month', text: '', labels: ['Last month'], modified: ['2025-11-01T00:00-07:00', '2025-12-01T00:00-08:00'] })
  })

  test('Los Angeles week across the March DST change', () => {
    // DST starts Sunday 8 March 2026: the week opens in PST and ends in PDT.
    const v = vocab('2026-03-11T09:00:00-07:00', 'America/Los_Angeles')
    check(v, { q: 'last week', text: '', labels: ['Last week'], modified: ['2026-03-02T00:00-08:00', '2026-03-09T00:00-07:00'] })
    check(v, { q: 'this month', text: '', labels: ['This month'], modified: ['2026-03-01T00:00-08:00', '2026-04-01T00:00-07:00'] })
  })

  test('the same instant differs by zone', () => {
    const instant = '2026-03-01T03:00:00Z' // 1 Mar in Kolkata, 28 Feb in Los Angeles
    expect(parseQuery('this month', vocab(instant, 'Asia/Kolkata')).chips[0]!.label).toBe('This month')
    expect(parseQuery('this month', vocab(instant, 'Asia/Kolkata')).filters.modified!.from).toBe(at('2026-03-01T00:00+05:30'))
    expect(parseQuery('this month', vocab(instant, 'America/Los_Angeles')).filters.modified!.from).toBe(at('2026-02-01T00:00-08:00'))
  })
})

describe('kinds, extensions and paths', () => {
  const cases: Case[] = [
    { q: 'pdf', text: '', labels: ['PDF'], filters: { kinds: ['pdf'] } },
    { q: 'budget PDFs', text: 'budget', labels: ['PDF'], filters: { kinds: ['pdf'] } },
    { q: 'pdf files about rent', text: 'about rent', labels: ['PDF'], filters: { kinds: ['pdf'] } },
    { q: 'spreadsheet', text: '', labels: ['Spreadsheet'], filters: { kinds: ['spreadsheet'] } },
    { q: 'excel', text: '', labels: ['Excel'], filters: { exts: ['xlsx', 'xls', 'xlsm'] } },
    { q: 'docs', text: '', labels: ['Document'], filters: { kinds: ['document'] } },
    { q: 'doc', text: '', labels: ['Document'], filters: { kinds: ['document'] } },
    { q: 'slides', text: '', labels: ['Presentation'], filters: { kinds: ['presentation'] } },
    { q: 'presentation', text: '', labels: ['Presentation'], filters: { kinds: ['presentation'] } },
    { q: 'photos of the beach', text: 'the beach', labels: ['Photo'], filters: { kinds: ['image'] } },
    { q: 'a photo of the lake at dawn', text: 'the lake at dawn', labels: ['Photo'], filters: { kinds: ['image'] } },
    { q: 'image', text: '', labels: ['Image'], filters: { kinds: ['image'] } },
    { q: 'screenshot', text: '', labels: ['Screenshot'], filters: { kinds: ['image'], exts: ['png'] } },
    { q: 'video', text: '', labels: ['Video'], filters: { kinds: ['video'] } },
    { q: 'audio', text: '', labels: ['Audio'], filters: { kinds: ['audio'] } },
    { q: 'giraffe photos', text: 'giraffe', labels: ['Photo'], filters: { kinds: ['image'] } },
    { q: 'pictures of pizza', text: 'pizza', labels: ['Image'], filters: { kinds: ['image'] } },
    { q: 'recordings about the budget', text: 'about the budget', labels: ['Recording'], filters: { kinds: ['audio'] } },
    { q: 'voice memos from the call', text: 'from the call', labels: ['Voice memo'], filters: { kinds: ['audio'] } },
    { q: 'voice memo', text: '', labels: ['Voice memo'], filters: { kinds: ['audio'] } },
    { q: 'movie of the wedding', text: 'the wedding', labels: ['Video'], filters: { kinds: ['video'] } },
    { q: 'beach clips', text: 'beach', labels: ['Video'], filters: { kinds: ['video'] } },
    { q: 'kind:recording', text: '', labels: ['Recording'], filters: { kinds: ['audio'] } },
    { q: 'recording-consent.pdf', text: 'recording-consent.pdf' },
    { q: 'parser code', text: 'parser', labels: ['Code'], filters: { kinds: ['code'] } },
    { q: 'pdf or slides', text: 'or', labels: ['PDF', 'Presentation'], filters: { kinds: ['pdf', 'presentation'] } },
    { q: 'type:pdf', text: '', labels: ['PDF'], filters: { kinds: ['pdf'] } },
    { q: 'kind:spreadsheet', text: '', labels: ['Spreadsheet'], filters: { kinds: ['spreadsheet'] } },
    { q: 'kind:document', text: '', labels: ['Document'], filters: { kinds: ['document'] } },
    { q: 'type:docx', text: '', labels: ['.docx'], filters: { exts: ['docx'] } },
    { q: 'ext:md', text: '', labels: ['.md'], filters: { exts: ['md'] } },
    { q: 'ext:.MD,txt', text: '', labels: ['.md, .txt'], filters: { exts: ['md', 'txt'] } },
    { q: 'path:invoices', text: '', labels: ['Path: invoices'], filters: { pathContains: 'invoices' } },
    { q: 'path:"tax 2024" receipt', text: 'receipt', labels: ['Path: tax 2024'], filters: { pathContains: 'tax 2024' } },
    { q: 'path:a path:b', text: '', labels: ['Path: a', 'Path: b'], filters: { pathContains: 'a' } },
    { q: 'type:', text: 'type:' },
    { q: 'kind:no/such', text: 'kind:no/such' },
  ]
  for (const c of cases) test(c.q, () => check(KOLKATA, c))

  test('picture, photo and image count the frames of videos; screenshot and type:image do not', () => {
    const frames = (q: string) => parseQuery(q, KOLKATA).frames
    for (const q of ['a picture of a man in a tie', 'giraffe photos', 'images of pizza']) expect(frames(q)).toBe(true)
    for (const q of ['screenshot of the error', 'type:image pizza', 'video of an elephant', 'budget pdf']) expect(frames(q)).toBeUndefined()
  })
})

describe('sources and contexts', () => {
  const cases: Case[] = [
    { q: 'minutes in ngo', text: 'minutes', labels: ['In: NGO'], filters: { contextIds: [7] } },
    { q: 'from the backup drive', text: '', labels: ['In: Backup Drive'], filters: { sourceIds: [1] } },
    { q: 'on backup drive', text: '', labels: ['In: Backup Drive'], filters: { sourceIds: [1] } },
    { q: 'IN WORK DOCS', text: '', labels: ['In: Work Docs'], filters: { sourceIds: [2] } },
    // Longest name wins over the shorter "Work".
    { q: 'plan in work docs folder', text: 'plan', labels: ['In: Work Docs'], filters: { sourceIds: [2] } },
    // Context wins over a source with the same name.
    { q: 'plan in work', text: 'plan', labels: ['In: Work'], filters: { contextIds: [8] } },
    { q: 'in:ngo', text: '', labels: ['In: NGO'], filters: { contextIds: [7] } },
    { q: 'source:"Work Docs" plan', text: 'plan', labels: ['In: Work Docs'], filters: { sourceIds: [2] } },
    { q: 'source:work', text: '', labels: ['In: Work'], filters: { sourceIds: [3] } },
    { q: 'context:work', text: '', labels: ['In: Work'], filters: { contextIds: [8] } },
    { q: 'in:ngo in:"backup drive"', text: '', labels: ['In: NGO', 'In: Backup Drive'], filters: { contextIds: [7], sourceIds: [1] } },
    { q: 'in:unknown', text: 'in:unknown' },
    // Without a preposition a name is ordinary text.
    { q: 'ngo annual work plan', text: 'ngo annual work plan' },
    { q: 'networking events', text: 'networking events' },
  ]
  for (const c of cases) test(c.q, () => check(KOLKATA, c))
})

describe('mail', () => {
  // An index that holds mail from two people.
  const people = ['Priya Nair', 'May Chen', 'Pune Municipal Corporation', 'Scratch Educators', 'Scratch', 'billing@acme.example']
  const sender = (words: string) => people.find((p) => ` ${p.toLowerCase().replace('@', ' ')} `.includes(` ${words.toLowerCase()} `) || p === words) ?? null
  // And mail to three: a name matches by whole words of it, as a sender's does.
  const sentTo = ['Meera Kulkarni', 'Dehradun', 'team@acme.example']
  const recipient = (words: string) => sentTo.find((p) => ` ${p.toLowerCase()} `.includes(` ${words.toLowerCase()} `)) ?? null
  const MAIL: ParserVocabulary = { ...KOLKATA, mail: true, sender, recipient }
  const cases: Case[] = [
    { q: 'invoice from priya', text: 'invoice', labels: ['From: Priya Nair'], filters: { from: ['priya'] } },
    { q: 'invoice from Priya Nair last week', text: 'invoice', labels: ['From: Priya Nair', 'Last week'], modified: ['2026-11-16T00:00:00+05:30', '2026-11-23T00:00:00+05:30'], filters: { from: ['priya nair'] } },
    // The words after the name are left alone: only what names a sender is taken.
    { q: 'from priya about the borewell', text: 'about the borewell', labels: ['From: Priya Nair'], filters: { from: ['priya'] } },
    { q: 'receipt from billing@acme.example', text: 'receipt', labels: ['From: billing@acme.example'], filters: { from: ['billing@acme.example'] } },
    // Nobody is called that: the words stay in the search.
    { q: 'notes from the offsite', text: 'notes from the offsite' },
    { q: 'letter from grandma', text: 'letter from grandma' },
    // The start of a name is not the name, and some words never name anyone.
    { q: 'notes from pri', text: 'notes from pri' },
    { q: 'copied from the nair file', text: 'copied from the nair file' },
    { q: 'from 2019', text: '', labels: ['2019'], modified: ['2019-01-01T00:00:00+05:30', '2020-01-01T00:00:00+05:30'] },
    // "from scratch" is nobody, also with a sender called just that, unless a sender's whole name starts with it.
    { q: 'a small game from scratch', text: 'a small game from scratch' },
    { q: 'maze ideas from scratch educators', text: 'maze ideas', labels: ['From: Scratch Educators'], filters: { from: ['scratch educators'] } },
    // From one place to another is a journey, unless the words are an address or a whole name, or mail is asked for.
    { q: 'flights from pune to dehradun', text: 'flights from pune to dehradun' },
    { q: 'notice from pune', text: 'notice', labels: ['From: Pune Municipal Corporation'], filters: { from: ['pune'] } },
    { q: 'letter from priya nair to the bank', text: 'letter to the bank', labels: ['From: Priya Nair'], filters: { from: ['priya nair'] } },
    { q: 'receipt from billing@acme.example to me', text: 'receipt to me', labels: ['From: billing@acme.example'], filters: { from: ['billing@acme.example'] } },
    { q: 'email from priya to deepak', text: 'to deepak', labels: ['Mail', 'From: Priya Nair'], filters: { kinds: ['message'], from: ['priya'] } },
    // Asked for outright, it filters whoever is named.
    { q: 'from:grandma letter', text: 'letter', labels: ['From: grandma'], filters: { from: ['grandma'] } },
    { q: 'from:"priya nair"', text: '', labels: ['From: Priya Nair'], filters: { from: ['priya nair'] } },
    // Who it was sent to, asked for outright: a name, a word of it, an address, and someone nothing was sent to.
    { q: 'to:meera budget', text: 'budget', labels: ['To: Meera Kulkarni'], filters: { to: ['meera'] } },
    { q: 'to:"meera kulkarni"', text: '', labels: ['To: Meera Kulkarni'], filters: { to: ['meera kulkarni'] } },
    { q: 'to:team@acme.example', text: '', labels: ['To: team@acme.example'], filters: { to: ['team@acme.example'] } },
    { q: 'to:grandma letter', text: 'letter', labels: ['To: grandma'], filters: { to: ['grandma'] } },
    // In words, only a whole name of several words or an address: "to" is seldom about mail.
    { q: 'budget to meera kulkarni', text: 'budget', labels: ['To: Meera Kulkarni'], filters: { to: ['meera kulkarni'] } },
    { q: 'invite to team@acme.example last week', text: 'invite', labels: ['To: team@acme.example', 'Last week'], modified: ['2026-11-16T00:00:00+05:30', '2026-11-23T00:00:00+05:30'], filters: { to: ['team@acme.example'] } },
    { q: 'how to write to meera kulkarni', text: 'how to write', labels: ['To: Meera Kulkarni'], filters: { to: ['meera kulkarni'] } },
    { q: 'budget to meera', text: 'budget to meera' },
    { q: 'how to pay helpers back', text: 'how to pay helpers back' },
    { q: 'bus to dehradun', text: 'bus to dehradun' },
    { q: 'letter to meera kulkarni and sons', text: 'letter and sons', labels: ['To: Meera Kulkarni'], filters: { to: ['meera kulkarni'] } },
    // With a recipient named, "from" before it is a sender and no journey.
    { q: 'from priya to meera kulkarni', text: '', labels: ['From: Priya Nair', 'To: Meera Kulkarni'], filters: { from: ['priya'], to: ['meera kulkarni'] } },
    // A place and a date are still what they were, whoever is called May.
    { q: 'from the backup drive', text: '', labels: ['In: Backup Drive'], filters: { sourceIds: [1] } },
    { q: 'budget from may', text: 'budget', labels: ['May 2026'], modified: ['2026-05-01T00:00:00+05:30', '2026-06-01T00:00:00+05:30'] },
    { q: 'email from priya', text: '', labels: ['Mail', 'From: Priya Nair'], filters: { kinds: ['message'], from: ['priya'] } },
    { q: 'emails about the audit', text: 'about the audit', labels: ['Mail'], filters: { kinds: ['message'] } },
    { q: 'type:mail audit', text: 'audit', labels: ['Mail'], filters: { kinds: ['message'] } },
    // Part of a file's name or an address, not a kind.
    { q: 'mail-merge template', text: 'mail-merge template' },
    { q: 'priya@mail.example', text: 'priya@mail.example' },
  ]
  for (const c of cases) test(c.q, () => check(MAIL, c))

  // With no account the operators are words, as they were before there was mail.
  for (const q of ['from:grandma letter', 'to:grandma letter', 'type:email audit', 'kind:message audit']) test(`${q}, with no account`, () => expect(parseQuery(q, KOLKATA).filters).toEqual({}))

  test('a chip whose words are searched is read as nothing else', () => {
    const query = 'code review from priya'
    const [code, from] = parseQuery(query, MAIL).chips
    expect(parseQuery(query, MAIL, [code!])).toMatchObject({ text: 'code review', filters: { from: ['priya'] } })
    expect(parseQuery(query, MAIL, [from!])).toMatchObject({ text: 'review from priya', filters: { kinds: ['code'] } })
  })

  test('without mail in the index the same words are words', () => {
    check(KOLKATA, { q: 'email from priya', text: 'email from priya' })
    check(KOLKATA, { q: 'mail merge template', text: 'mail merge template' })
  })
})

describe('false-positive guards', () => {
  const cases: Case[] = [
    { q: 'I may need this', text: 'I may need this' },
    { q: 'may', text: 'may' },
    { q: 'march', text: 'march' },
    { q: 'the march on washington', text: 'the march on washington' },
    { q: 'invoice 4521', text: 'invoice 4521' },
    { q: 'invoice 1234', text: 'invoice 1234' },
    { q: 'INV-2023-001', text: 'INV-2023-001' },
    { q: 'order #2023', text: 'order #2023' },
    { q: 'FY 2023-24 plan', text: 'FY 2023-24 plan', labels: ['Prefer 2023-24'], prefer: ['2023-01-01T00:00+05:30', '2025-01-01T00:00+05:30'] },
    { q: 'room 2023-25 plan', text: 'room 2023-25 plan' },
    { q: 'v2023.1 release', text: 'v2023.1 release' },
    { q: '2023.5 kg', text: '2023.5 kg' },
    { q: 'cost $2023', text: 'cost $2023' },
    { q: 'year 2031 plan', text: 'year 2031 plan' },
    { q: 'in 1969', text: 'in 1969' },
    { q: 'zip code list', text: 'zip code list' },
    { q: 'promo code', text: 'promo code' },
    { q: 'code of conduct', text: 'code of conduct' },
    { q: 'last day of term', text: 'last day of term' },
    { q: 'last time we met', text: 'last time we met' },
    { q: 'pdfreader settings', text: 'pdfreader settings' },
    { q: 'http://example.com/2023/report', text: 'http://example.com/2023/report' },
    { q: 'notes on monday', text: 'notes on monday' },
    { q: '2026-03-14 screenshot.png', text: '2026-03-14 screenshot.png' },
    { q: 'before 2031', text: 'before 2031' },
    { q: 'after:2026-13-01', text: 'after:2026-13-01' },
    { q: 'newer_than:7x', text: 'newer_than:7x' },
    { q: 'mytype:pdf', text: 'mytype:pdf' },
  ]
  for (const c of cases) test(c.q, () => check(KOLKATA, c))
})

describe('quotes', () => {
  const cases: Case[] = [
    { q: '"last week" meeting notes', text: '"last week" meeting notes' },
    { q: 'notes "in ngo" pdf', text: 'notes "in ngo"', labels: ['PDF'], filters: { kinds: ['pdf'] } },
    { q: '“smart pdf”', text: '"smart pdf"' },
    { q: 'report "unterminated pdf', text: 'report "unterminated pdf' },
    { q: '"type:pdf"', text: '"type:pdf"' },
  ]
  for (const c of cases) test(c.q, () => check(KOLKATA, c))
})

describe('overlapping matches', () => {
  const cases: Case[] = [
    // "in March 2024" beats "in March" and "2024".
    { q: 'notes in March 2024', text: 'notes', labels: ['March 2024'], modified: ['2024-03-01T00:00+05:30', '2024-04-01T00:00+05:30'] },
    // A source named "March Reports" beats the month.
    { q: 'notes in march reports', text: 'notes', labels: ['In: March Reports'], filters: { sourceIds: [4] } },
    { q: 'notes from march reports', text: 'notes', labels: ['In: March Reports'], filters: { sourceIds: [4] } },
    // "since last week" beats "last week".
    { q: 'since last week', text: '', labels: ['Since Last week'], modified: ['2026-11-16T00:00+05:30', ''] },
    // "between ... and ..." beats its anchors.
    { q: 'between 2022 and 2024 pdfs', text: '', labels: ['2022 to 2024', 'PDF'], modified: ['2022-01-01T00:00+05:30', '2025-01-01T00:00+05:30'], filters: { kinds: ['pdf'] } },
    // Unrelated filters combine.
    {
      q: 'budget pdfs from last week in ngo',
      text: 'budget',
      labels: ['PDF', 'Last week', 'In: NGO'],
      modified: ['2026-11-16T00:00+05:30', '2026-11-23T00:00+05:30'],
      filters: { kinds: ['pdf'], contextIds: [7] },
    },
  ]
  for (const c of cases) test(c.q, () => check(KOLKATA, c))

  test('a source named like a month wins over "from <month>"', () => {
    const v = { ...KOLKATA, sources: [...KOLKATA.sources, { id: 9, name: 'September' }] }
    check(v, { q: 'notes from september', text: 'notes', labels: ['In: September'], filters: { sourceIds: [9] } })
  })

  test('Los Angeles vocabulary resolves the same phrase in its own zone', () => {
    check(LA, { q: 'yesterday', text: '', labels: ['Yesterday'], modified: ['2026-11-24T00:00-08:00', '2026-11-25T00:00-08:00'] })
  })
})

test('a preferred period stays in the text, and is left out of what pictures are compared with', () => {
  expect(parseQuery('giraffe photos 2024', KOLKATA)).toMatchObject({ text: 'giraffe 2024', shown: 'giraffe' })
  expect(parseQuery('march 2024 budget', KOLKATA)).toMatchObject({ text: 'march 2024 budget', shown: 'budget' })
  // Nothing else to compare with, or no such period: the text as it is.
  expect(parseQuery('photos 2024', KOLKATA).shown).toBeUndefined()
  expect(parseQuery('giraffe photos from 2024', KOLKATA).shown).toBeUndefined()
})

describe('seasons are those of where the clock is', () => {
  // 25 Nov 2026.
  const BERLIN = vocab('2026-11-25T12:00:00+01:00', 'Europe/Berlin')
  const SYDNEY = vocab('2026-11-25T12:00:00+11:00', 'Australia/Sydney')
  const BANGKOK = vocab('2026-11-25T12:00:00+07:00', 'Asia/Bangkok')

  test('last summer is the latest one that ended, and prefers unless asked for', () => {
    check(KOLKATA, { q: 'beach last summer', text: 'beach last summer', labels: ['Prefer Summer 2026'], prefer: ['2026-03-01T00:00+05:30', '2026-06-01T00:00+05:30'] })
    check(KOLKATA, { q: 'notes from last summer', text: 'notes', labels: ['Summer 2026'], modified: ['2026-03-01T00:00+05:30', '2026-06-01T00:00+05:30'] })
    check(BERLIN, { q: 'beach last summer', text: 'beach last summer', labels: ['Prefer Summer 2026'], prefer: ['2026-06-01T00:00+02:00', '2026-09-01T00:00+02:00'] })
    // The summer going on in Sydney started in 2025 and is not over; the last one ended in February.
    check(SYDNEY, { q: 'beach last summer', text: 'beach last summer', labels: ['Prefer Summer 2026'], prefer: ['2025-12-01T00:00+11:00', '2026-03-01T00:00+11:00'] })
  })

  test('a season over the new year is of the year it ends in', () => {
    check(BERLIN, { q: 'winter 2024', text: 'winter 2024', labels: ['Prefer Winter 2024'], prefer: ['2023-12-01T00:00+01:00', '2024-03-01T00:00+01:00'] })
    check(BERLIN, { q: 'this winter', text: 'this winter', labels: ['Prefer Winter 2027'], prefer: ['2026-12-01T00:00+01:00', '2027-03-01T00:00+01:00'] })
    check(BANGKOK, { q: 'this winter', text: 'this winter', labels: ['Prefer Winter 2027'], prefer: ['2026-11-01T00:00+07:00', '2027-03-01T00:00+07:00'] })
  })

  test('the monsoon is a season where there is one', () => {
    check(KOLKATA, { q: 'trek during the monsoon of 2024', text: 'trek', labels: ['Monsoon 2024'], modified: ['2024-06-01T00:00+05:30', '2024-10-01T00:00+05:30'] })
    check(BERLIN, { q: 'monsoon 2024 trek', text: 'monsoon 2024 trek', labels: ['Prefer 2024'], prefer: ['2024-01-01T00:00+01:00', '2025-01-01T00:00+01:00'] })
  })

  test("a season's name alone is a word", () => {
    check(KOLKATA, { q: 'summer dress', text: 'summer dress' })
  })
})

describe('chips and removeChip', () => {
  test('chip ranges point at the raw text', () => {
    const q = 'Budget PDFs from Last Week in NGO'
    const p = parseQuery(q, KOLKATA)
    expect(p.chips.map((c) => [c.kind, c.raw, c.start, c.end])).toEqual([
      ['kind', 'PDFs', 7, 11],
      ['date', 'from Last Week', 12, 26],
      ['context', 'in NGO', 27, 33],
    ])
  })

  test('removing a chip takes its words out and keeps the others', () => {
    const q = 'budget pdfs from last week'
    const p = parseQuery(q, KOLKATA)
    const dateChip = p.chips.find((c) => c.kind === 'date')!
    const next = removeChip(q, dateChip)
    expect(next).toBe('budget pdfs ')
    const again = parseQuery(next, KOLKATA)
    expect(again.text).toBe('budget')
    expect(again.chips.map((c) => c.label)).toEqual(['PDF'])
    expect(again.filters).toEqual({ kinds: ['pdf'] })
  })

  test('removing a chip leaves one space where it was, and takes a quoted value with it', () => {
    const q = 'source:"Work Docs" plan'
    const chip = parseQuery(q, KOLKATA).chips[0]!
    const next = removeChip(q, chip)
    expect(next).toBe('plan')
    const between = 'budget pdf notes'
    expect(removeChip(between, parseQuery(between, KOLKATA).chips[0]!)).toBe('budget notes')
  })

  test('a chip from another input is rejected', () => {
    const chip = parseQuery('pdf', KOLKATA).chips[0]!
    expect(() => removeChip('xx', chip)).toThrow()
  })

  test('parsing is deterministic', () => {
    const q = 'slides in ngo since monday "exact"'
    expect(parseQuery(q, KOLKATA)).toEqual(parseQuery(q, KOLKATA))
  })
})
