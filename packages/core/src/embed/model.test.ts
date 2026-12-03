import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vendorDir } from '../paths.ts'
import { downloadProgress, downloadVerified, ensureModel, MODEL_ID, type PinnedFile } from './model.ts'

const dir = mkdtempSync(join(tmpdir(), 'trove-dl-'))
const payload = new Uint8Array(300_000).map((_, i) => (i * 31) % 251)
const sha = new Bun.CryptoHasher('sha256').update(payload).digest('hex')
let ranges: (string | null)[] = []

// Serves `payload` with Range support, like Hugging Face and GitHub release CDNs.
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch(req) {
    const range = req.headers.get('range')
    ranges.push(range)
    const m = range && /^bytes=(\d+)-$/.exec(range)
    if (m) return new Response(payload.slice(Number(m[1])), { status: 206 })
    return new Response(payload)
  },
})
afterAll(() => {
  server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

const file = (over: Partial<PinnedFile> = {}): PinnedFile => ({
  name: 'blob.bin', url: `http://127.0.0.1:${server.port}/blob.bin`, size: payload.length, sha256: sha, ...over,
})

describe('downloadVerified', () => {
  test('downloads, verifies and reports progress', async () => {
    ranges = []
    const dest = join(dir, 'a.bin')
    let last = 0
    await downloadVerified(file(), dest, { onProgress: (p) => (last = p.received) })
    expect(readFileSync(dest)).toEqual(Buffer.from(payload))
    expect(last).toBe(payload.length)
    expect(existsSync(dest + '.part')).toBe(false)
    expect(ranges).toEqual([null])
  })

  test('resumes a partial download with a Range request', async () => {
    ranges = []
    const dest = join(dir, 'b.bin')
    writeFileSync(dest + '.part', payload.slice(0, 123_456))
    await downloadVerified(file(), dest)
    expect(ranges).toEqual(['bytes=123456-'])
    expect(readFileSync(dest)).toEqual(Buffer.from(payload))
  })

  test('a checksum mismatch deletes the partial file and throws', async () => {
    const dest = join(dir, 'c.bin')
    await expect(downloadVerified(file({ sha256: '0'.repeat(64) }), dest)).rejects.toThrow(/checksum mismatch/)
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(dest + '.part')).toBe(false)
  })
})

describe('ensureModel', () => {
  const vendored = existsSync(join(vendorDir()!, 'models', 'embeddinggemma-2-Q8_0.gguf'))
  test.skipIf(!vendored)('uses the vendored copies in development', async () => {
    const m = await ensureModel()
    expect(m.modelId).toBe(MODEL_ID)
    expect(m.modelPath.startsWith(vendorDir()!)).toBe(true)
    expect(existsSync(m.serverPath)).toBe(true)
  })
})

test('the progress of several files is one figure that only grows, told once for each whole percent', () => {
  const file = (name: string, size: number): PinnedFile => ({ name, url: '', size, sha256: '' })
  const told: number[] = []
  const p = downloadProgress([file('a', 300), file('b', 100)], (n) => told.push(n))
  for (let r = 1; r <= 300; r++) p.onProgress({ file: 'a', received: r, total: 300 })
  for (let r = 1; r <= 100; r++) p.onProgress({ file: 'b', received: r, total: 100 })
  expect(p.received()).toBe(p.total)
  expect(told).toEqual(Array.from({ length: 101 }, (_, i) => i))
})
