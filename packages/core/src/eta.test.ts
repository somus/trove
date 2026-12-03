import { expect, test } from 'bun:test'
import { formatEta, formatReading } from './eta.ts'

test('formatEta rounds more coarsely as the estimate grows', () => {
  expect(formatEta(20)).toBe('under a minute left')
  expect(formatEta(700)).toBe('about 12 min left')
  expect(formatEta(89 * 60)).toBe('about 89 min left')
  expect(formatEta(2 * 3600 + 8 * 60)).toBe('about 2 h 10 min left')
  expect(formatEta(3 * 3600 + 120)).toBe('about 3 h left')
})

test('formatReading names the part being read, the moment and the length when known', () => {
  expect(formatReading({ part: 'speech', second: 750 })).toBe('writing down what is said, at 12:30')
  expect(formatReading({ part: 'audio', second: 3725 })).toBe('listening to how it sounds, at 1:02:05')
  expect(formatReading({ part: 'picture', second: 750, duration: 2890.4 })).toBe('looking at what it shows, at 12:30 of 48:10')
  expect(formatReading({ part: 'speech', second: 750, duration: 3725 })).toBe('writing down what is said, at 12:30 of 1:02:05')
})
