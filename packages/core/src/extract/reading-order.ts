// The order to read OCR lines in. The same rule as readingOrder() in native/ocr-helper/main.swift, for engines that
// hand back line boxes in no useful order.

/** A line's box as fractions of the page, origin top left. */
export interface LineBox {
  x0: number
  x1: number
  y0: number
  y1: number
}

/**
 * Indexes into `boxes` in reading order. Top to bottom alone weaves side-by-side columns together line by line, so
 * the page is first cut at its gutters: vertical strips almost no line crosses, with a column of prose on each side.
 * A line that does cross one (a heading, a paragraph across the page) closes the columns above it. Table columns
 * are not prose: their cells are short, and a table is read row by row.
 */
export function readingOrder(boxes: LineBox[]): number[] {
  const n = boxes.length
  const midY = (b: LineBox) => (b.y0 + b.y1) / 2
  const topDown = boxes.map((_, i) => i).sort((a, b) => (Math.abs(midY(boxes[a]!) - midY(boxes[b]!)) > 0.005 ? midY(boxes[a]!) - midY(boxes[b]!) : boxes[a]!.x0 - boxes[b]!.x0))
  if (n < 8) return topDown
  const bins = 200
  const cover = new Array<number>(bins).fill(0)
  for (const b of boxes) {
    const lo = Math.max(0, Math.floor(b.x0 * bins))
    const hi = Math.min(bins - 1, Math.floor(b.x1 * bins))
    for (let i = lo; i <= hi; i++) cover[i]!++
  }
  /** Prose: at least four lines, and the typical one a fifth of the page wide. */
  const prose = (lines: LineBox[]) => lines.length >= 4 && lines.map((l) => l.x1 - l.x0).sort((a, b) => a - b)[Math.floor(lines.length / 2)]! >= 0.2
  const few = Math.max(1, Math.floor(n / 10))
  const gutters: number[] = []
  let start: number | null = null
  for (let i = 0; i <= bins; i++) {
    if (i < bins && cover[i]! <= few) {
      start ??= i
    } else if (start !== null) {
      const s = start
      start = null
      const mid = (s + i) / 2 / bins
      if ((i - s) / bins < 0.015 || mid <= 0.15 || mid >= 0.85) continue
      const last = gutters[gutters.length - 1] ?? 0
      const left = boxes.filter((b) => b.x1 <= mid && b.x0 >= last)
      const right = boxes.filter((b) => b.x0 >= mid)
      if (prose(left) && prose(right)) gutters.push(mid)
    }
  }
  if (!gutters.length) return topDown
  const order: number[] = []
  const columns: number[][] = gutters.map(() => [])
  columns.push([])
  const flush = () => {
    for (const c of columns) order.push(...c.splice(0))
  }
  for (const i of topDown) {
    const b = boxes[i]!
    if (gutters.some((g) => b.x0 < g - 0.01 && b.x1 > g + 0.01)) {
      flush()
      order.push(i)
    } else {
      columns[gutters.filter((g) => g <= (b.x0 + b.x1) / 2).length]!.push(i)
    }
  }
  flush()
  return order
}
