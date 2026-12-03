// Tries values of one number of the relevance score (SCORING in src/search/searcher.ts) on both splits of the media
// eval and prints, for each split, every row a value moves: first result right (and in the first five), then the
// counts of media shown where none should be. The first value is what the others are compared with, so give the
// number as it stands first.
//   bun packages/core/evals/media/sweep.ts <name> <value> <value>... [--transcripts] [--only <set>]... [--all]
//   bun packages/core/evals/media/sweep.ts longSound 0.5 0 0.65 --only audio --only none --only docs
// Choose on `dev`; a value is worth keeping when `test` moves the same way. A run takes about a minute.
import { join } from 'node:path'

const argv = process.argv.slice(2)
const flags = ['--transcripts', '--all']
const only = argv.flatMap((a, i) => (a === '--only' ? ['--only', argv[i + 1]!] : []))
const [name, ...values] = argv.filter((a, i) => !flags.includes(a) && a !== '--only' && argv[i - 1] !== '--only')
if (!name || values.length < 2) throw new Error('usage: sweep.ts <name> <value> <value>... [--transcripts] [--only <set>]... [--all]')
const transcripts = argv.includes('--transcripts') ? ['--transcripts'] : []

for (const split of ['dev', 'test']) {
  // Row name to what each value gave.
  const table = new Map<string, string[]>()
  for (const [i, value] of values.entries()) {
    const p = Bun.spawnSync(['bun', join(import.meta.dir, 'run.ts'), '--split', split, '--scoring', `${name}=${value}`, ...transcripts, ...only], { stdout: 'pipe', stderr: 'pipe' })
    if (p.exitCode !== 0) throw new Error(p.stderr.toString().slice(-600))
    const cell = (row: string, text: string) => ((table.get(row) ?? table.set(row, []).get(row)!)[i] = text)
    for (const line of p.stdout.toString().split('\n')) {
      const scored = /^([a-z0-9-]+)\s+(\d+)\s+(\d+%)\s+(\d+%)\s+\d+%\s+[\d.]+/.exec(line)
      if (scored) cell(`${scored[1]} (${scored[2]})`, `${scored[3]} ${scored[4]}`)
      // "things no photo shows: media shown above the fold for 4 of 20 queries" and the like: a row for each count.
      const [about, counts] = line.split(': ')
      if (counts && /^(things|documents)/.test(line)) for (const m of counts.matchAll(/([a-z ,]+?) for (\d+)/g)) cell(`${about}: ${m[1]!.replace(/^[;, ]*(queries[, ]*)?/, '')}`, m[2]!)
    }
  }
  const moved = [...table].filter(([, cells]) => argv.includes('--all') || cells.some((c) => c !== cells[0]))
  const wide = Math.max(...moved.map(([row]) => row.length), 10)
  console.log(`\n${split}${transcripts.length ? ', with transcripts' : ''}: first result right and in the first five, by ${name}`)
  console.log(`${''.padEnd(wide)}  ${values.map((v) => v.padStart(9)).join('')}`)
  for (const [row, cells] of moved) console.log(`${row.padEnd(wide)}  ${values.map((_, i) => (cells[i] ?? '-').padStart(9)).join('')}`)
  if (!moved.length) console.log('nothing moved')
}
