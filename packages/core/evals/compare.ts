// Compares two result files written by run.ts --out, query by query:
//   bun packages/core/evals/compare.ts before.json after.json
// A change counts when its interval excludes zero. On a few dozen queries a move of one or two is noise.
type Row = { q: string; tag: string; rank: number; shown: number; ms: number }
const [a, b] = (await Promise.all(process.argv.slice(2, 4).map((f) => Bun.file(f).json()))) as [Row[], Row[]]
// The media eval asks the same words of two files, under two tags.
const key = (r: Row) => `${r.tag}\n${r.q}`
const after = new Map(b.map((r) => [key(r), r]))
const pairs = a.flatMap((r) => (after.has(key(r)) ? [[r, after.get(key(r))!] as const] : []))
const unanswerable = (tag: string) => tag === 'none' || tag === 'nearmiss' || tag === 'm-none'
const rr = (r: Row) => (r.rank ? 1 / r.rank : 0)

/** Mean difference with a 95% interval (paired t, normal approximation) and a sign-flip permutation p-value. */
function paired(d: number[]) {
  const n = d.length
  const mean = d.reduce((s, x) => s + x, 0) / n
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, n - 1))
  const half = (1.96 * sd) / Math.sqrt(n)
  let extreme = 0
  const N = 5000
  let seed = 12345
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (let i = 0; i < N; i++) {
    let s = 0
    for (const x of d) s += rand() < 0.5 ? x : -x
    if (Math.abs(s / n) >= Math.abs(mean) - 1e-12) extreme++
  }
  return { mean, lo: mean - half, hi: mean + half, p: extreme / N }
}

const tags = [...new Set(pairs.map(([x]) => x.tag))].sort()
console.log('tag          n   first(before -> after)   MRR change [95% interval]      p   shown(before -> after)')
for (const tag of [...tags, 'all']) {
  const rows = pairs.filter(([x]) => (tag === 'all' ? !unanswerable(x.tag) : x.tag === tag))
  if (!rows.length) continue
  const n = rows.length
  const pct = (k: number) => `${((100 * k) / n).toFixed(0)}%`.padStart(4)
  const first = (i: 0 | 1) => rows.filter((r) => r[i].rank === 1).length
  const shown = (i: 0 | 1) => (rows.reduce((s, r) => s + r[i].shown, 0) / n).toFixed(1)
  const noAnswer = unanswerable(tag)
  const t = paired(rows.map(([x, y]) => (noAnswer ? y.shown - x.shown : rr(y) - rr(x))))
  const sign = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(3)}`
  console.log(
    `${tag.padEnd(10)} ${String(n).padStart(3)}   ${pct(first(0))} -> ${pct(first(1))}             ${sign(t.mean)} [${sign(t.lo)}, ${sign(t.hi)}]  ${t.p.toFixed(3)}   ${shown(0)} -> ${shown(1)}`,
  )
}
const moved = pairs.filter(([x, y]) => x.rank !== y.rank && !unanswerable(x.tag))
for (const [x, y] of moved.slice(0, 40)) console.log(`  ${y.rank && (!x.rank || y.rank < x.rank) ? 'better' : 'worse '} [${x.tag}] "${x.q}" ${x.rank || 'miss'} -> ${y.rank || 'miss'}`)
