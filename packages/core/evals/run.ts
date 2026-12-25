// Search-quality eval: indexes evals/corpus and the mail of evals/mail with the real model and scores evals/queries*.json.
//   bun packages/core/evals/run.ts [--fresh] [--verbose] [--keyword] [--no-mail] [--split dev|test|all] [--out results.json]
// --no-mail takes the mail account out of the index and scores the files alone.
// Compare two --out files with evals/compare.ts.
// The index is kept in .vendor/eval-data between runs, so only the first run (or --fresh) embeds the corpus.
//
// The same runner scores a private set built from your own files, which stays out of the repository:
//   bun packages/core/evals/run.ts --data <dir> --queries <file.json> --folder <path> [--folder <path> ...]
// There `expect` holds absolute paths, since a title can come from the document rather than the file name.
// With --frozen and no --folder, `--data` holds a copy of an index made elsewhere (index.db), scored as it is: nothing
// is indexed.
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createEngine } from '../src/engine.ts'
import { testFolderPlugin } from '../src/testing/folder-plugin.ts'
import type { SearchHit } from '../src/types.ts'
import { mailAccount, mailPath } from './mail/account.ts'

// `from` and `to`: the senders and the recipients the query must be read as naming, none when absent. `known`: why the query fails today.
type Query = { q: string; expect: string[]; tag: string; split?: 'dev' | 'test'; from?: string[]; to?: string[]; known?: string }
const here = import.meta.dir
const args = (flag: string) => process.argv.flatMap((a, i) => (a === flag && process.argv[i + 1] ? [process.argv[i + 1]!] : []))
const dataDir = args('--data')[0] ?? join(here, '..', '..', '..', '.vendor', 'eval-data')
const corpus = join(here, 'corpus')
const folders = args('--folder').length ? args('--folder') : [corpus]
const files = args('--queries').length ? args('--queries') : [join(here, 'queries.json'), join(here, 'queries-gen.json'), join(here, 'queries-dated.json'), join(here, 'queries-short.json'), ...(process.argv.includes('--no-mail') ? [] : [join(here, 'queries-mail.json')])]
// Queries without a split are the hand-written ones the ranking was tuned on. The generated ones are halved by a
// hash of their text: 'dev' to tune on, 'test' to look at rarely, so a gain there is not one that was fitted.
const split = args('--split')[0] ?? 'dev'
const queries = (await Promise.all(files.map((f) => Bun.file(f).json() as Promise<Query[]>))).flat().filter((q) => split === 'all' || (q.split ?? 'dev') === split)
const out = args('--out')[0]
const verbose = process.argv.includes('--verbose')
const mode = process.argv.includes('--keyword') ? 'keyword' : 'hybrid'
const frozen = process.argv.includes('--frozen')
if (process.argv.includes('--fresh')) rmSync(dataDir, { recursive: true, force: true })
// Paused before the engine starts, so that not one file is read.
if (frozen && !existsSync(join(dataDir, 'settings.json'))) writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ paused: true }))

const account = await mailAccount()
// An index of someone's own files is given no plugin for accounts, so those in a copy of it are left as they are.
// Frozen, it is given none at all, and no folder is listed either.
const engine = await createEngine({ dataDir, power: null, log: () => {}, plugins: frozen ? [] : [testFolderPlugin, ...(args('--folder').length ? [] : [account.plugin])] })
try {
  if (!frozen && !(await engine.status()).sources.length) for (const path of folders) await engine.addSource({ plugin: 'folder', fields: { folder: path } })
  // The mail goes with the fictional corpus, never into an index of someone's own files.
  const { sources } = await engine.status()
  const mail = !frozen && !process.argv.includes('--no-mail') && sources.some((s) => s.source.volumeUuid !== null && s.source.root && corpus.replaceAll('\\', '/').endsWith(`/${s.source.root}`))
  const held = sources.find((s) => s.source.volumeUuid === null && s.source.plugin === account.plugin.manifest.id)
  if (mail && !held) await engine.addSource({ plugin: account.plugin.manifest.id, fields: { host: 'example.org', password: 'rohan' } })
  if (!mail && held && !frozen) await engine.removeSource({ id: held.source.id })
  for (;;) {
    const s = await engine.status()
    if (mail && !account.requests.length) {
      await Bun.sleep(50)
      continue
    }
    if ((frozen || (!s.indexing.active && s.stats.queued === 0 && s.stats.pending === 0)) && s.embedder.ready) break
    await Bun.sleep(500)
  }
  // The query model starts by itself and is not part of that status: wait until it answers.
  while (mode === 'hybrid' && (await engine.search({ query: 'warm up', limit: 1, local: true })).keywordOnly) await Bun.sleep(200)
  const { stats } = await engine.status()
  console.log(`corpus: ${stats.items} ${mail ? 'files and messages' : 'files'}, ${stats.chunks} passages, ${stats.errors} errors`)

  const pathOf = (h: SearchHit) => mailPath(h) ?? (h.provenance.folder ? `${h.provenance.folder}/${h.title}` : h.title)
  type Row = { n: number; r1: number; r5: number; r10: number; mrr: number; shown: number; folded: number; ms: number }
  const tags = new Map<string, Row>()
  const perQuery: Array<{ q: string; tag: string; rank: number; shown: number; ms: number }> = []
  const row = (tag: string) => tags.get(tag) ?? tags.set(tag, { n: 0, r1: 0, r5: 0, r10: 0, mrr: 0, shown: 0, folded: 0, ms: 0 }).get(tag)!
  for (const query of queries) {
    const res = await engine.search({ query: query.q, limit: 20, local: true, mode })
    // A run where the model did not answer measures keyword search and looks like a collapse in quality.
    if (mode === 'hybrid' && res.keywordOnly) throw new Error(`the embedder did not answer for "${query.q}": run again`)
    const paths = res.hits.map(pathOf)
    const rank = res.hits.findIndex((h, i) => query.expect.includes(paths[i]!) || query.expect.includes(h.provenance.absolutePath ?? '')) + 1
    const strong = res.hits.filter((h) => !h.weak)
    perQuery.push({ q: query.q, tag: query.tag, rank, shown: strong.length, ms: res.tookMs })
    const noAnswer = query.expect.length === 0
    const total = query.tag.startsWith('m-') ? 'all mail' : 'all files'
    const named = res.parsed.chips.filter((c) => c.kind === 'from' || c.kind === 'to').map((c) => c.label)
    const wanted = [...(query.from ?? []).map((n) => `From: ${n}`), ...(query.to ?? []).map((n) => `To: ${n}`)]
    const misread = mail && [...named].sort().join() !== [...wanted].sort().join()
    const fails = misread || (noAnswer ? strong.length > 0 : rank !== 1)
    // Marks are for the full search: keyword mode misses more, and gets some of them right.
    if (query.known && mail && mode === 'hybrid') console.log(`  [${query.tag}] "${query.q}" -> ${fails ? `known failure: ${query.known}` : 'marked as a known failure and passes: remove the mark'}`)
    else if (misread) console.log(`  [${query.tag}] "${query.q}" -> read as ${named.join(', ') || 'naming nobody'}; want: ${wanted.join(', ') || 'nobody'}`)
    for (const t of [query.tag, total]) {
      if (t === total && noAnswer) continue
      const r = row(t)
      r.n++
      r.ms += res.tookMs
      r.shown += strong.length
      if (rank === 1) r.r1++
      if (rank >= 1 && rank <= 5) r.r5++
      if (rank >= 1 && rank <= 10) r.r10++
      if (rank) r.mrr += 1 / rank
      // An expected answer that was found but pushed under "weaker matches".
      if (rank && res.hits[rank - 1]!.weak) r.folded++
    }
    if (verbose && !noAnswer && rank !== 1) console.log(`  [${query.tag}] "${query.q}" -> rank ${rank || 'miss'}; top: ${paths[0] ?? 'nothing'}; want: ${query.expect[0]}`)
    if (verbose && noAnswer && strong.length) console.log(`  [${query.tag}] "${query.q}" -> ${strong.length} shown; top: ${paths[0]}`)
  }
  const pct = (a: number, n: number) => `${((100 * a) / n).toFixed(0)}%`.padStart(5)
  console.log('tag          n   R@1   R@5  R@10   MRR  shown  folded    ms')
  for (const [tag, r] of [...tags].sort((a, b) => (Number(a[0].startsWith('all ')) - Number(b[0].startsWith('all ')) || a[0].localeCompare(b[0])))) {
    console.log(
      `${tag.padEnd(10)} ${String(r.n).padStart(3)} ${pct(r.r1, r.n)} ${pct(r.r5, r.n)} ${pct(r.r10, r.n)} ${(r.mrr / r.n).toFixed(2).padStart(5)} ${(r.shown / r.n).toFixed(1).padStart(6)} ${String(r.folded).padStart(7)} ${(r.ms / r.n).toFixed(0).padStart(5)}`,
    )
  }
  console.log('shown = results per query above the "weaker matches" fold; folded = right answers below it; for "none", "nearmiss" and "m-none", shown should be 0')
  if (out) await Bun.write(out, JSON.stringify(perQuery))
} finally {
  await engine.shutdown()
}
