// Searches that mention time, end to end through createEngine with a fixed clock: 25 Nov 2026, 12:00 UTC.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { testFolderPlugin } from './testing/folder-plugin.ts'
import { createEngine } from './engine.ts'
import { FakeVolumes, fakeVolume } from './testing/fakes.ts'
import { FakeEmbedder } from './testing/fake-embedder.ts'
import type { Engine } from './types.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'trove-temporal-')))
const NOW = Date.UTC(2026, 10, 25, 12) / 1000
let engine: Engine

/** `created` first, then `modified`: on APFS a file's creation time follows the earliest modification time it has had. */
function write(path: string, body: string, modified: string, created = modified) {
  const full = join(base, 'main/corpus', path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, body)
  for (const day of [created, modified]) utimesSync(full, new Date(`${day}T10:00:00Z`), new Date(`${day}T10:00:00Z`))
}

beforeAll(async () => {
  write('taxes/itr-notes.md', 'Income tax return for the assessment year 2023. The refund arrived in August.', '2026-02-10')
  write('taxes/itr-old.md', 'Income tax return notes for an older assessment year, with deductions.', '2023-05-01')
  write('reports/budget.md', 'Budget for the school library and the reading room.', '2025-08-01', '2024-03-10')
  write('scans/2024-03-15 electricity bill.txt', 'Electricity bill, amount due and meter reading.', '2025-01-05')
  write('scans/electricity bill latest.txt', 'Electricity bill, amount due and meter reading for the flat.', '2025-06-05')
  write('meetings/minutes-a.md', 'Volunteer meeting minutes: attendance, the weekend timetable and snacks.', '2026-01-10')
  write('meetings/minutes-b.md', 'Volunteer meeting minutes: attendance, the annual day and transport.', '2026-06-12')
  write('meetings/minutes-c.md', 'Volunteer meeting minutes: attendance, the winter camp and blankets.', '2026-11-20')
  write('notes/garden plan.md', 'Garden plan: tomatoes along the wall, beans near the gate.', '2026-06-02')
  write('reports/donations-early.md', 'Quarterly report on donations received and receipts issued.', '2024-02-20')
  write('reports/donations-late.md', 'Quarterly report on donations received and receipts sent.', '2025-09-20')
  write('audit/audit-new.md', 'Audit of the accounts with the observations of the auditor.', '2023-09-01')
  write('audit/audit-old.md', 'Audit of the accounts with the remarks of the auditor.', '2021-09-01')
  write('invoices/acme.txt', 'Invoice date 2024-03-18 for consulting hours.', '2026-05-01')
  write('invoices/globex.txt', 'Invoice date 2025-07-02 for consulting hours.', '2026-05-02')
  write('letters/school.txt', 'Date: 12 August 2025\n\nTo the principal, regarding the opening hours of the library.', '2026-03-01')
  write('letters/council.txt', 'Dated 3rd February, 2024\n\nTo the council, regarding the opening hours of the library.', '2026-03-02')
  // A file that mentions many days is not about any one of them.
  const days = Array.from({ length: 40 }, (_, i) => `${(i % 27) + 1} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October'][i % 10]} 2025: went to the library, opening hours as usual.`)
  write('letters/diary.txt', `Diary of the year, a letter to myself.\n\n${days.join('\n')}`, '2026-03-03')
  const volumes = new FakeVolumes([fakeVolume('MAIN', join(base, 'main'))])
  engine = await createEngine({ dataDir: join(base, 'data'), embedder: new FakeEmbedder(), volumes, power: null, timeZone: 'UTC', now: () => NOW, log: () => {}, plugins: [testFolderPlugin] })
  await engine.addSource({ plugin: 'folder', fields: { folder: join(base, 'main/corpus') } })
  for (;;) {
    const s = await engine.status()
    if (!s.indexing.active && s.stats.queued === 0 && s.stats.pending === 0) break
    await Bun.sleep(25)
  }
})
afterAll(async () => {
  await engine.shutdown()
  rmSync(base, { recursive: true, force: true })
})

const search = async (query: string) => {
  const res = await engine.search({ query, limit: 20, local: true })
  return { titles: res.hits.filter((h) => !h.weak).map((h) => h.title), res }
}

test('a bare year is a word and a preference, not a filter', async () => {
  // The file about 2023 was edited in 2026; the one edited in 2023 is about another year.
  expect((await search('taxes 2023')).titles[0]).toBe('itr-notes.md')
  expect((await search('tax return 2023')).titles).toContain('itr-old.md')
})

test('an explicit "in <year>" stays a filter', async () => {
  expect((await search('tax return in 2023')).titles).toEqual(['itr-old.md'])
  expect((await search('tax return before 2024')).titles).toEqual(['itr-old.md'])
})

test('a period matches a file created in it, not only one modified in it', async () => {
  expect((await search('budget in march 2024')).titles).toEqual(['budget.md'])
})

test('a period matches a date in the file name', async () => {
  expect((await search('electricity bill in march 2024')).titles).toEqual(['2024-03-15 electricity bill.txt'])
})

test('"latest" and "oldest" order the matches by date', async () => {
  expect((await search('latest meeting minutes')).titles.slice(0, 3)).toEqual(['minutes-c.md', 'minutes-b.md', 'minutes-a.md'])
  expect((await search('most recent volunteer minutes')).titles[0]).toBe('minutes-c.md')
  expect((await search('oldest meeting minutes')).titles[0]).toBe('minutes-a.md')
  expect((await search('newest minutes')).res.parsed.chips.map((c) => c.label)).toEqual(['Newest first'])
})

test('a word like "last" inside a name is left alone', async () => {
  expect((await search('electricity bill latest')).titles[0]).toBe('electricity bill latest.txt')
})

test('a date filter that leaves nothing is reported, not hidden', async () => {
  const { titles, res } = await search('garden plan last week')
  expect(titles).toEqual(['garden plan.md'])
  expect(res.parsed.dropped?.map((c) => c.label)).toEqual(['Last week'])
  expect((await search('minutes last week')).res.parsed.dropped).toBeUndefined()
})

test('a filter the user has settled on is kept when it leaves nothing', async () => {
  // As the panel asks with "last week" standing as a token before the words.
  const res = await engine.search({ query: 'last week garden plan', settled: 'last week '.length })
  expect(res.hits).toEqual([])
  expect(res.parsed.dropped).toBeUndefined()
  expect(res.parsed.chips.map((c) => c.label)).toEqual(['Last week'])
  expect((await engine.search({ query: 'last week garden plan' })).parsed.dropped?.map((c) => c.label)).toEqual(['Last week'])
})

test('quarters and two-year spans', async () => {
  expect((await search('donations report q1 2024')).titles[0]).toBe('donations-early.md')
  expect((await search('donations report in q1 2024')).titles).toEqual(['donations-early.md'])
  expect((await search('audit 2023-24')).titles[0]).toBe('audit-new.md')
})

test('a month and year also match the way dates are written in text', async () => {
  expect((await search('invoice march 2024')).titles[0]).toBe('acme.txt')
})

test('a period prefers the files whose text is dated in it', async () => {
  expect((await search('library letter august 2025')).titles[0]).toBe('school.txt')
  expect((await search('library letter q1 2024')).titles[0]).toBe('council.txt')
  // The diary is preferred when the period covers most of what it mentions.
  expect((await search('library letter 2024-25')).titles.slice(0, 3).sort()).toEqual(['council.txt', 'diary.txt', 'school.txt'])
})

test('relative periods still filter', async () => {
  expect((await search('minutes last week')).titles).toEqual(['minutes-c.md'])
  expect((await search('minutes this year')).titles.sort()).toEqual(['minutes-a.md', 'minutes-b.md', 'minutes-c.md'])
})
