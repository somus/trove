// End to end over the committed fixtures: real crawl, real extractor child (and Vision OCR when the helper is built),
// fake store. The embedder is fake unless TROVE_REAL_EMBEDDER=1.
import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmbedder } from '../embed/embedder.ts'
import { ensureModel } from '../embed/model.ts'
import { defaultOcr } from '../extract/ocr.ts'
import type { Embedder } from '../types.ts'
import { createIndexer } from './indexer.ts'
import { FakeStore } from '../testing/fake-store.ts'
import { testFolderPlugin } from '../testing/folder-plugin.ts'
import { FakeEmbedder, FakeVolumes, fakeVolume } from '../testing/fakes.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

async function indexFixtures(embedder: Embedder) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-pipe-')))
  dirs.push(dir)
  cpSync(fixtures, dir, { recursive: true, filter: (src) => !src.includes('/src') && !src.endsWith('.sh') })
  const store = new FakeStore()
  const vol = fakeVolume('VOL-P', dir)
  store.upsertVolume({ ...vol, online: true })
  const source = store.addSource({
    plugin: 'folder', name: 'fixtures', volumeUuid: 'VOL-P', root: '', enabled: true, config: { settings: { exclude: [], includeCode: false, readAnyway: [] }, collections: {} },
  })
  const indexer = createIndexer({ store, embedder, volumes: new FakeVolumes([vol]), accounts: { store, plugins: [testFolderPlugin], secrets: async () => ({}), dir: `${dir}-fetched` }, power: null })
  const t0 = performance.now()
  await indexer.start()
  await indexer.idle()
  const seconds = (performance.now() - t0) / 1000
  await indexer.stop()
  return { store, source, seconds }
}

const expected: Record<string, string> = {
  'sample.txt': 'This was invitation enough',
  'sample.md': 'waited on Mr. Bingley',
  'sample.html': 'muddy fields',
  'sample.docx': 'truth universally acknowledged',
  'sample.rtf': 'Netherfield Park is let',
  'sample-text.pdf': 'single man in possession',
  'sample.xlsx': 'Carriage to Netherfield',
  'sample.pptx': 'Mr. Darcy declines to dance',
}
if (defaultOcr()) expected['sample-scan.pdf'] = 'Mary had neither genius nor taste'

function check(store: FakeStore, sourceId: number) {
  for (const [path, needle] of Object.entries(expected)) {
    const it = store.item(sourceId, path)
    expect({ path, state: it.state, error: it.error }).toEqual({ path, state: 'indexed', error: null })
    const text = store.chunks.get(it.id)!.map((c) => c.text).join(' ').replace(/\s+/g, ' ')
    expect(text).toContain(needle)
  }
  const pdf = store.chunks.get(store.item(sourceId, 'sample-text.pdf').id)!
  expect(pdf[0]!.loc.page).toBe(1)
  // The file name stays the title, whatever the document calls itself.
  expect(store.item(sourceId, 'sample.html').title).toBe('sample.html')
}

describe('pipeline on fixtures', () => {
  test('fake embedder', async () => {
    const embedder = new FakeEmbedder()
    const { store, source, seconds } = await indexFixtures(embedder)
    check(store, source.id)
    const s = store.stats()
    console.log(`pipeline (fake embedder): ${s.indexed} files, ${s.chunks} chunks in ${seconds.toFixed(2)} s`)
  }, 120_000)

  test.skipIf(process.env.TROVE_REAL_EMBEDDER !== '1')('real embedder', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-sock-')))
    dirs.push(dir)
    const embedder = createEmbedder({ ...(await ensureModel()), socketPath: join(dir, 'llama.sock') })
    try {
      await embedder.start()
      const { store, source, seconds } = await indexFixtures(embedder)
      check(store, source.id)
      const s = store.stats()
      console.log(`pipeline (real embedder, warm server): ${s.indexed} files, ${s.chunks} chunks in ${seconds.toFixed(2)} s, ${(s.chunks / seconds).toFixed(1)} chunks/s`)

      // The best chunk for a paraphrased question comes from the right file.
      const q = await embedder.embedQuery('who walked across muddy fields to visit her sick sister')
      let best = { score: -1, itemId: 0 }
      for (const [itemId, chunks] of store.chunks) {
        for (const c of chunks) {
          const score = (c.vector as Float32Array).reduce((sum, x, i) => sum + x * q[i]!, 0)
          if (score > best.score) best = { score, itemId }
        }
      }
      expect(store.getItem(best.itemId)!.path).toBe('sample.html')
    } finally {
      await embedder.stop()
    }
  }, 300_000)
})
