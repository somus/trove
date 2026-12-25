// Indexing benchmark on a folder of small text files, with the real store and a fake embedder.
//   bun packages/source-folder/bench/index-bench.ts [files=20000] [burst=2000]
// Reports wall-clock and processor time for the first scan, reading the queue, scans of the folder unchanged and
// with 1% changed, and a burst of saved files seen by the watcher. Processor time is this process's alone, so it
// holds on a busy machine; compare that column between two checkouts.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '@trove/core/db/store'
import { createIndexer } from '@trove/core/index/indexer'
import { FakeEmbedder, FakeVolumes, fakeVolume } from '@trove/core/testing/fakes'
import { folderPlugin } from '../src/plugin.ts'

const FILES = Number(process.argv[2] ?? 20_000)
const BURST = Number(process.argv[3] ?? 2_000)
const PER_FOLDER = 100
const SCANS = 5

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-index-bench-')))
const library = join(dir, 'library')
const rel = (i: number) => `group-${Math.floor(i / PER_FOLDER / 10)}/folder-${Math.floor(i / PER_FOLDER)}/note-${i}.txt`
const body = (i: number, edit = 0) => `Note ${i}, edit ${edit}. ${'The quick brown fox jumps over the lazy dog. '.repeat(1 + (i % 7))}`
for (let i = 0; i < FILES; i++) {
  if (i % PER_FOLDER === 0) mkdirSync(join(library, rel(i), '..'), { recursive: true })
  writeFileSync(join(library, rel(i)), body(i))
}

const store = openStore(join(dir, 'index.db'))
const volume = fakeVolume('BENCH', dir)
store.upsertVolume({ ...volume, online: true })
const source = store.addSource({ plugin: 'folder', name: 'library', volumeUuid: 'BENCH', root: 'library', enabled: true, config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} } })
const indexer = createIndexer({ store, embedder: new FakeEmbedder(), volumes: new FakeVolumes([volume]), accounts: { store, plugins: [folderPlugin({ watchDebounceMs: 100 })], secrets: async () => ({}), dir: join(dir, 'fetched') }, power: null, heat: null })

let peak = 0
const rss = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 50)

async function measure<T>(what: string, fn: () => Promise<T>): Promise<T> {
  const cpu = process.cpuUsage()
  const t = performance.now()
  const result = await fn()
  const used = process.cpuUsage(cpu)
  console.log(`${what.padEnd(44)} ${(performance.now() - t).toFixed(0).padStart(7)} ms  ${((used.user + used.system) / 1000).toFixed(0).padStart(7)} ms cpu`)
  return result
}

const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
/** The middle one of several runs: a scan is short enough for one run to be noise. */
async function scans(what: string): Promise<void> {
  const wall: number[] = []
  const cpu: number[] = []
  for (let i = 0; i < SCANS; i++) {
    const c = process.cpuUsage()
    const t = performance.now()
    await indexer.scanSource(source.id)
    const used = process.cpuUsage(c)
    wall.push(performance.now() - t)
    cpu.push((used.user + used.system) / 1000)
  }
  console.log(`${what.padEnd(44)} ${median(wall).toFixed(0).padStart(7)} ms  ${median(cpu).toFixed(0).padStart(7)} ms cpu  (the middle of ${SCANS})`)
}

try {
  console.log(`${FILES} files in ${Math.ceil(FILES / PER_FOLDER)} folders`)
  await measure('first scan', () => indexer.scanSource(source.id))
  await measure('reading the queue', async () => {
    await indexer.start()
    await indexer.idle()
  })
  await scans('scan, nothing changed')

  const some = Math.max(1, Math.floor(FILES / 100))
  await measure(`scan, ${some} changed and ${some} gone`, async () => {
    for (let i = 0; i < some; i++) writeFileSync(join(library, rel(i * 50)), body(i * 50, 1))
    for (let i = 0; i < some; i++) unlinkSync(join(library, rel(i * 50 + 1)))
    await indexer.scanSource(source.id)
  })
  await indexer.idle()

  // The watcher debounces, so the wait for it is in the wall-clock time and not in the processor time.
  await measure(`watcher, ${BURST} files saved at once`, async () => {
    const before = store.stats().indexed
    for (let i = 0; i < BURST; i++) writeFileSync(join(library, `group-0/folder-0/burst-${i}.txt`), body(i, 2))
    while (store.stats().indexed < before + BURST) await Bun.sleep(20)
    await indexer.idle()
  })
  const s = store.stats()
  console.log(`${s.items} items, ${s.chunks} passages, peak memory ${(peak / 1e6).toFixed(0)} MB`)
} finally {
  clearInterval(rss)
  await indexer.stop()
  store.close()
  rmSync(dir, { recursive: true, force: true })
}
