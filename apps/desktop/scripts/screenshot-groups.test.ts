import { expect, test } from 'bun:test'
import { type Changed, groupShots } from './screenshot-groups.ts'

/** A picture of ten pixels in which those listed changed. */
const changed = (...pixels: number[]): Changed => {
  const differs = new Uint8Array(10)
  for (const pixel of pixels) differs[pixel] = 1
  return { differs, count: pixels.length }
}
const shown = (groups: ReturnType<typeof groupShots>) => groups.map((g) => [g.shot.name, ...g.same])

test('a new screen shows one of its two appearances', () => {
  const shots = [
    { name: 'devices-error-dark', status: 'added' },
    { name: 'devices-error-light', status: 'added' },
    { name: 'welcome-dark', status: 'added' },
  ]
  expect(shown(groupShots(shots, false))).toEqual([['devices-error-dark', 'devices-error-light'], ['welcome-dark']])
})

test('a change to the colours shows a new screen in each appearance', () => {
  const shots = [
    { name: 'devices-error-dark', status: 'added' },
    { name: 'devices-error-light', status: 'added' },
  ]
  expect(shown(groupShots(shots, true))).toEqual([['devices-error-dark'], ['devices-error-light']])
})

test('pictures with the same changed pixels show once, others on their own', () => {
  const shots = [
    { name: 'search-dark', status: 'modified', changed: changed(1, 2, 3) },
    { name: 'search-light', status: 'modified', changed: changed(1, 2, 3) },
    { name: 'settings-dark', status: 'modified', changed: changed(7, 8) },
  ]
  expect(shown(groupShots(shots, false))).toEqual([['search-dark', 'search-light'], ['settings-dark']])
})

test('a new screen and a removed one of the same name are two changes', () => {
  const shots = [
    { name: 'devices-dark', status: 'removed' },
    { name: 'devices-light', status: 'added' },
  ]
  expect(shown(groupShots(shots, false))).toEqual([['devices-dark'], ['devices-light']])
})
