// The CLI against the real engine. The default test serves an in-process engine with a fake embedder on a
// temp socket. TROVE_REAL_EMBEDDER=1 adds a test that runs `trove daemon` itself with the real pipeline
// (Xberg child, Vision OCR, llama-server) over the committed fixtures.
import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '@trove/core/engine'
import { serveEngine } from '@trove/core/rpc/index'
import { FakeEmbedder } from '@trove/core/testing/fake-embedder'
import type { SearchHit } from '@trove/core/types'
import { loadPlugins } from './engine-loader.ts'

const MAIN = join(import.meta.dir, 'main.ts')
const FIXTURES = join(import.meta.dir, '..', '..', 'core', 'test-fixtures')
const base = realpathSync(mkdtempSync(join(tmpdir(), 'trove-cli-e2e-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))

async function trove(dataDir: string, args: string[]) {
  const proc = Bun.spawn([process.execPath, MAIN, ...args], {
    env: { ...process.env, TROVE_DATA_DIR: dataDir },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

async function searchJson(dataDir: string, query: string): Promise<{ hits: SearchHit[]; keywordOnly: boolean; query: string }> {
  const r = await trove(dataDir, ['search', query, '--json', '--limit', '5'])
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}

async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs: number) {
  const end = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await Bun.sleep(250)
  }
}

describe('trove CLI with the real engine', () => {
  test('add, status, search, pause, stop over the socket', async () => {
    const dataDir = join(base, 'data')
    const corpus = join(base, 'corpus')
    mkdirSync(join(corpus, 'letters'), { recursive: true })
    writeFileSync(join(corpus, 'letters', 'harbour.txt'), 'The harbour master logged three schooners at dawn.')
    writeFileSync(join(corpus, 'recipes.md'), '# Bread\n\nKnead the dough for ten minutes.')
    const engine = await createEngine({ dataDir, embedder: new FakeEmbedder(), power: null, log: () => {}, plugins: await loadPlugins() })
    let stopped = false
    const server = await serveEngine(engine, join(dataDir, 'core.sock'), {
      onShutdown: () => {
        stopped = true
        void server.close()
      },
    })
    try {
      const add = await trove(dataDir, ['add', corpus, '--name', 'Corpus'])
      expect(add.stdout).toBe(`Added source 1 "Corpus" (${corpus}); indexing started\n`)
      await waitFor('indexing', async () => (await trove(dataDir, ['status'])).stdout.includes('indexed 2  name-only 0  pending 0'), 15_000)

      const status = await trove(dataDir, ['status'])
      expect(status.stdout).toContain('indexing: idle  embedder: fake-hashed-bow-768 (ready)')
      expect(status.stdout).toContain(`   1  Corpus  [idle]  2 indexed\n      ${corpus}`)

      const res = await searchJson(dataDir, 'schooners')
      expect(res.query).toBe('schooners')
      expect(res.hits.map((h) => h.title)).toEqual(['harbour.txt'])
      expect(res.hits[0]!.provenance.absolutePath).toBe(join(corpus, 'letters', 'harbour.txt'))

      const text = await trove(dataDir, ['search', 'knead', 'in', 'Corpus'])
      expect(text.stdout).toContain('[In: Corpus]  1 result')
      expect(text.stdout).toContain('1. recipes.md')

      expect((await trove(dataDir, ['pause'])).stdout).toBe('Indexing paused\n')
      expect((await trove(dataDir, ['status'])).stdout).toContain('indexing: paused')
      await trove(dataDir, ['resume'])

      expect((await trove(dataDir, ['stop'])).stdout).toBe('trove daemon stopped\n')
      expect(stopped).toBe(true)
    } finally {
      if (!stopped) {
        await engine.shutdown()
        await server.close()
      }
    }
  }, 60_000)

  test.skipIf(process.env.TROVE_REAL_EMBEDDER !== '1')(
    'real daemon, real model: semantic paraphrase and OCR text',
    async () => {
      const dataDir = join(base, 'real-data')
      const corpus = join(base, 'fixtures')
      cpSync(FIXTURES, corpus, { recursive: true, filter: (src) => !src.includes('/src') && !src.endsWith('.sh') })
      const daemon = Bun.spawn([process.execPath, MAIN, 'daemon'], {
        env: { ...process.env, TROVE_DATA_DIR: dataDir },
        stdout: 'ignore',
        stderr: 'pipe',
      })
      const t0 = performance.now()
      try {
        await waitFor('the daemon socket', async () => (await trove(dataDir, ['status'])).stdout.startsWith('trove '), 30_000)
        expect((await trove(dataDir, ['add', corpus])).code).toBe(0)
        await waitFor(
          'indexing with the real model',
          async () => {
            const out = (await trove(dataDir, ['status'])).stdout
            return out.includes('indexing: idle') && out.includes('(ready)') && /pending 0 .*queued 0/.test(out) && !/indexed 0 /.test(out)
          },
          240_000,
        )
        const status = await trove(dataDir, ['status'])
        console.log(`real daemon: indexed fixtures in ${((performance.now() - t0) / 1000).toFixed(1)} s\n${status.stdout}`)
        expect(status.stdout).toContain('errors 0')

        // No word of this query occurs in sample.html ("Elizabeth walked three miles across muddy fields to see her sister").
        const para = await searchJson(dataDir, 'hiking cross-country so she can nurse an ailing sibling')
        console.log('paraphrase:', para.hits.map((h) => `${h.title} ${h.matched.join('+')} ${h.score.toFixed(4)}`).join(' | '))
        expect(para.keywordOnly).toBe(false)
        const html = para.hits.findIndex((h) => h.title === 'Longbourn Letters')
        expect(html).toBeGreaterThanOrEqual(0)
        expect(html).toBeLessThan(3)
        expect(para.hits[html]!.matched).toContain('semantic')

        // The scanned PDF has no text layer: only OCR can find it.
        const ocr = await searchJson(dataDir, 'neither genius nor taste pedantic air')
        console.log('ocr:', ocr.hits.map((h) => `${h.title} ${h.matched.join('+')}`).join(' | '))
        expect(ocr.hits.some((h) => h.title === 'sample-scan.pdf' && h.matched.includes('keyword'))).toBe(true)
      } finally {
        await trove(dataDir, ['stop'])
        await daemon.exited
      }
    },
    300_000,
  )
})
