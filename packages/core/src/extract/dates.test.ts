import { expect, test } from 'bun:test'
import { textDates } from './dates.ts'

const days = (text: string, dayFirst = true) =>
  textDates([text], dayFirst)
    .map((d) => `${new Date(d.day * 1000).toISOString().slice(0, 10)}${d.n > 1 ? ` x${d.n}` : ''}`)
    .sort()

test('reads the ways a date is written', () => {
  expect(days('Invoice date 2024-03-18, due 2024/04/02.')).toEqual(['2024-03-18', '2024-04-02'])
  expect(days('Date: 12 August 2025')).toEqual(['2025-08-12'])
  expect(days('Dated 3rd February, 2024 at Pune')).toEqual(['2024-02-03'])
  expect(days('Signed on August 12, 2025 and again on Aug 12 2025.')).toEqual(['2025-08-12 x2'])
  expect(days('Receipt 15-Aug-2026')).toEqual(['2026-08-15'])
  expect(days('The March 2024 budget and the plan for 2025-06')).toEqual(['2024-03-01', '2025-06-01'])
})

test('reads numeric dates in the reader’s order unless a number can only be a day', () => {
  expect(days('Meeting on 05/03/2024')).toEqual(['2024-03-05'])
  expect(days('Meeting on 05/03/2024', false)).toEqual(['2024-05-03'])
  expect(days('Paid 18/03/2024 and 03/18/2024', false)).toEqual(['2024-03-18 x2'])
})

test('reads short years, line breaks and old dates', () => {
  expect(days("Due 15-Aug-26, raised 12 Aug '25, for Mar '24")).toEqual(['2024-03-01', '2025-08-12', '2026-08-15'])
  expect(days('Held on 3 Jun\n2026 and on 8/June/2026')).toEqual(['2026-06-03', '2026-06-08'])
  expect(days('Born 1984-07-09; paid on may 30, 2026')).toEqual(['1984-07-09', '2026-05-30'])
  expect(days('Room 12 Aug 25 people')).toEqual([])
})

test('takes the day and month order from the document', () => {
  // The system says day first, but this export writes 3/18/2024, so 5/3/2024 is 3 May.
  expect(days('5/3/2024,ok\n3/18/2024,ok', true)).toEqual(['2024-03-18', '2024-05-03'])
  expect(days('05/03/2024 and 18/03/2024', false)).toEqual(['2024-03-05', '2024-03-18'])
})

test('leaves alone what only looks like a date', () => {
  expect(days('Version 2024.03.18.1 of the tool')).toEqual([])
  expect(days('Call 080-2024-0318 or see page 12 of 2024')).toEqual([])
  expect(days('The financial year 2023-24 and the year 2023')).toEqual([])
  expect(days('On 31 February 2024 nothing happened')).toEqual(['2024-02-01'])
  expect(days('May 2019 was fine; we may 2024 times retry')).toEqual(['2019-05-01'])
})

test('marks the first two dates of a document', () => {
  const found = textDates(['Date: 1 May 2025. Ref your letter of 20 April 2025.', 'Later, on 9 June 2025, and again on 1 May 2025.'])
  const lead = found.filter((d) => d.lead).map((d) => new Date(d.day * 1000).toISOString().slice(0, 10)).sort()
  expect(lead).toEqual(['2025-04-20', '2025-05-01'])
  expect(found.find((d) => !d.lead)!.n).toBe(1)
})
