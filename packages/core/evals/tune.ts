// Fits the numbers of the relevance score (SCORING in search/searcher.ts) on the 'dev' queries of one or more
// eval sets, one number at a time. Each set must be indexed already (run.ts does that).
//   bun packages/core/evals/tune.ts [--set <dataDir> <queries.json> [<queries.json> ...]]... [--eval dev|test]
// Without --set it uses the fictional corpus. With --eval it only scores the current numbers.
// The objective per query: the reciprocal rank of the right file, or for a query with no answer, how few results
// are shown. Check what it proposes on the 'test' split with run.ts --split test and compare.ts before keeping it.
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { openStore } from '../src/db/store.ts'
import { createEmbedder } from '../src/embed/embedder.ts'
import { ensureModel } from '../src/embed/model.ts'
import { parseQuery } from '../src/query/index.ts'
import { SCORING, createSearcher, type Scoring } from '../src/search/searcher.ts'
import type { Embedder } from '../src/types.ts'

type Query = { q: string; expect: string[]; tag: string; split?: 'dev' | 'test' }
const here = import.meta.dir
const argv = process.argv.slice(2)
const sets: Array<{ data: string; files: string[] }> = []
let evalOnly: string | null = null
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--eval') evalOnly = argv[++i]!
  if (argv[i] !== '--set') continue
  const set = { data: argv[++i]!, files: [] as string[] }
  while (argv[i + 1] && !argv[i + 1]!.startsWith('--')) set.files.push(argv[++i]!)
  sets.push(set)
}
if (!sets.length) sets.push({ data: join(here, '..', '..', '..', '.vendor', 'eval-data'), files: [join(here, 'queries.json'), join(here, 'queries-gen.json'), join(here, 'queries-dated.json'), join(here, 'queries-short.json')] })
const split = evalOnly ?? 'dev'

// Query vectors do not depend on the scoring, so each query is embedded once.
const socketDir = mkdtempSync(join(tmpdir(), 'tt-'))
const model = createEmbedder({ ...(await ensureModel()), socketPath: join(socketDir, 'q.sock'), parallel: 1, concurrency: 1 })
const vectors = new Map<string, Float32Array>()
const cached = {
  modelId: model.modelId,
  embedDocuments: () => Promise.reject(new Error('not used')),
  embedQuery: async (text: string) => vectors.get(text) ?? vectors.set(text, await model.embedQuery(text)).get(text)!,
  stop: async () => {},
} satisfies Embedder

const loaded = await Promise.all(
  sets.map(async (set) => {
    const store = openStore(join(set.data, 'index.db'))
    const queries = (await Promise.all(set.files.map((f) => Bun.file(f).json() as Promise<Query[]>))).flat().filter((q) => (q.split ?? 'dev') === split)
    const vocab = { sources: store.listSources().map((s) => ({ id: s.id, name: s.name })), contexts: store.listContexts(), now: Math.floor(Date.now() / 1000), timeZone: 'Asia/Kolkata' }
    return { store, queries, vocab }
  }),
)

/** Mean objective over every query, and the two parts it is made of. */
async function score(scoring: Partial<Scoring>) {
  let sum = 0
  let n = 0
  let rr = 0
  let answerable = 0
  let shown = 0
  let unanswerable = 0
  for (const { store, queries, vocab } of loaded) {
    const searcher = createSearcher({ store, embedder: cached, scoring })
    for (const query of queries) {
      // As the engine does: a date or kind word that leaves nothing is searched as a word.
      const parsed = parseQuery(query.q, vocab)
      let res = await searcher.search({ text: parsed.text, filters: parsed.filters, limit: 20 })
      if (parsed.chips.length && !res.hits.length) res = await searcher.search({ text: query.q, filters: {}, limit: 20 })
      n++
      if (query.expect.length) {
        const rank = res.hits.findIndex((h) => query.expect.includes(h.provenance.folder ? `${h.provenance.folder}/${h.title}` : h.title) || query.expect.includes(h.provenance.absolutePath ?? '')) + 1
        const r = rank ? 1 / rank : 0
        rr += r
        answerable++
        sum += r
      } else {
        const strong = res.hits.filter((h) => !h.weak).length
        shown += strong
        unanswerable++
        sum += 1 - Math.min(strong, 5) / 5
      }
    }
  }
  return { objective: sum / n, mrr: rr / answerable, shown: shown / unanswerable, n }
}

const GRID: Partial<Record<keyof Scoring, number[]>> = {
  semanticFloor: [0.62, 0.64, 0.66, 0.68, 0.7],
  zGate: [1.5, 2, 2.5, 3, 3.5],
  coverageGate: [0.4, 0.5, 0.6, 0.7],
  coverageGateUnrelated: [0.6, 0.7, 0.8, 0.9, 1],
  wordWeight: [1, 1.5, 2, 3, 4],
  wordPower: [1, 1.5, 2, 3],
  nameWeight: [0, 0.5, 1, 2],
  nameAll: [2, 3.5, 5, 7, 9],
  namePower: [1, 2, 3, 4],
  boostWeight: [2, 4, 6],
  rankWeight: [0, 0.25, 0.5, 1],
  weakRatio: [0.4, 0.5, 0.6, 0.7],
  nearMissName: [0.35, 0.45, 0.55, 0.65],
  nearMissGap: [0.15, 0.2, 0.25, 0.3],
}

try {
  const fmt = (s: Awaited<ReturnType<typeof score>>) => `objective ${s.objective.toFixed(4)}  MRR ${s.mrr.toFixed(4)}  no-answer shown ${s.shown.toFixed(2)}  (${s.n} queries)`
  let best: Partial<Scoring> = {}
  let bestScore = await score(best)
  console.log(`current: ${fmt(bestScore)}`)
  if (!evalOnly) {
    for (let pass = 0; pass < 2; pass++) {
      for (const [key, values] of Object.entries(GRID) as Array<[keyof Scoring, number[]]>) {
        for (const value of values) {
          if (value === (best[key] ?? SCORING[key])) continue
          const s = await score({ ...best, [key]: value })
          // A candidate has to win clearly: a tie or a hair's breadth is one query, which is noise.
          if (s.objective > bestScore.objective + 0.5 / s.n) {
            best = { ...best, [key]: value }
            bestScore = s
            console.log(`  ${key} = ${value}: ${fmt(s)}`)
          }
        }
      }
    }
    console.log(`fitted: ${fmt(bestScore)}`)
    console.log(JSON.stringify(best))
  }
} finally {
  await model.stop()
  for (const { store } of loaded) store.close()
  rmSync(socketDir, { recursive: true, force: true })
}
