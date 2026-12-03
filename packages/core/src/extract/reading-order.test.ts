import { expect, test } from 'bun:test'
import { type LineBox, readingOrder } from './reading-order.ts'

const line = (x0: number, x1: number, y: number): LineBox => ({ x0, x1, y0: y, y1: y + 0.02 })

test('a single column is read top to bottom', () => {
  const boxes = [line(0.1, 0.9, 0.5), line(0.1, 0.9, 0.1), line(0.1, 0.9, 0.3)]
  expect(readingOrder(boxes)).toEqual([1, 2, 0])
})

test('two columns of prose are read one after the other, under a heading that spans both', () => {
  const boxes: LineBox[] = [line(0.1, 0.9, 0.05)]
  for (let r = 0; r < 6; r++) boxes.push(line(0.1, 0.47, 0.1 + r * 0.05), line(0.53, 0.9, 0.1 + r * 0.05))
  const order = readingOrder(boxes)
  expect(order[0]).toBe(0)
  // Left column (odd indexes) first, then the right (even).
  expect(order.slice(1, 7)).toEqual([1, 3, 5, 7, 9, 11])
  expect(order.slice(7)).toEqual([2, 4, 6, 8, 10, 12])
})

test('a table of short cells is read row by row', () => {
  const boxes: LineBox[] = []
  for (let r = 0; r < 6; r++) boxes.push(line(0.1, 0.2, 0.1 + r * 0.05), line(0.6, 0.7, 0.1 + r * 0.05))
  expect(readingOrder(boxes)).toEqual(boxes.map((_, i) => i))
})
