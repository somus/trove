// A release as GitHub serves it, from a server on this machine.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assetName, downloadRelease, latestRelease, newerThan, sumOf } from './update.ts'

const dir = mkdtempSync(join(tmpdir(), 'trove-update-'))
const archive = new TextEncoder().encode('the archive of a release')
const sha = new Bun.CryptoHasher('sha256').update(archive).digest('hex')
/** What the server gives for SHA256SUMS, and for the latest release. */
const served = { sums: `${sha}  trove-linux-x64.tar.gz\n`, latest: null as unknown, status: 200 }
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/latest') return Response.json(served.latest, { status: served.status })
    if (path === '/SHA256SUMS') return new Response(served.sums)
    if (path === '/trove-linux-x64.tar.gz') return new Response(archive)
    return new Response('not found', { status: 404 })
  },
})
afterAll(() => {
  void server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})
const at = (path: string) => `http://localhost:${server.port}${path}`
const release = (names = ['trove-linux-x64.tar.gz', 'SHA256SUMS']) => ({
  version: '0.2.0',
  url: 'https://example.test/v0.2.0',
  assets: names.map((name) => ({ name, url: at(`/${name}`), size: name === 'SHA256SUMS' ? served.sums.length : archive.length })),
})

describe('versions', () => {
  test('a release is newer by its numbers, not its text', () => {
    expect([newerThan('0.10.0', '0.9.9'), newerThan('v1.0.0', '0.99.99'), newerThan('0.1.1', '0.1.0')]).toEqual([true, true, true])
    expect([newerThan('0.1.0', '0.1.0'), newerThan('0.1.0', '0.2.0'), newerThan('0.9.0', '0.10.0')]).toEqual([false, false, false])
  })

  test('a pre-release is never offered', () => {
    expect([newerThan('0.2.0-rc.1', '0.1.0'), newerThan('nightly', '0.1.0')]).toEqual([false, false])
  })
})

test('each machine has the archive the release workflow makes for it, or none', () => {
  expect([
    assetName('darwin', 'arm64', false),
    assetName('linux', 'x64', false),
    assetName('linux', 'arm64', true),
    assetName('win32', 'x64', false),
    assetName('darwin', 'x64', false),
    assetName('win32', 'arm64', false),
    assetName('freebsd', 'x64', false),
  ]).toEqual(['Trove-macos-arm64.zip', 'trove-linux-x64.tar.gz', 'trove-linux-arm64-musl.tar.gz', 'trove-windows-x64.zip', null, null, null])
})

test('a checksum is read from SHA256SUMS by the whole file name', () => {
  const sums = `${'a'.repeat(64)}  trove-linux-x64-musl.tar.gz\n${'b'.repeat(64)} *trove-linux-x64.tar.gz\n`
  expect(sumOf(sums, 'trove-linux-x64.tar.gz')).toBe('b'.repeat(64))
  expect(sumOf(sums, 'trove-linux-x64-musl.tar.gz')).toBe('a'.repeat(64))
  expect(sumOf(sums, 'trove-windows-x64.zip')).toBeNull()
})

describe('the latest release', () => {
  test('is read from what GitHub answers', async () => {
    served.status = 200
    served.latest = {
      tag_name: 'v0.2.0',
      html_url: 'https://github.com/somus/trove/releases/tag/v0.2.0',
      assets: [{ name: 'SHA256SUMS', browser_download_url: at('/SHA256SUMS'), size: 90 }, { name: 'broken' }],
    }
    expect(await latestRelease({ url: at('/latest') })).toEqual({
      version: '0.2.0',
      url: 'https://github.com/somus/trove/releases/tag/v0.2.0',
      assets: [{ name: 'SHA256SUMS', url: at('/SHA256SUMS'), size: 90 }],
    })
  })

  test('an answer that is not a release is an error, not a version', async () => {
    served.latest = { tag_name: 'nightly' }
    await expect(latestRelease({ url: at('/latest') })).rejects.toThrow(/no version in its tag/)
    served.status = 403
    await expect(latestRelease({ url: at('/latest') })).rejects.toThrow(/403/)
  })
})

describe('downloading a release', () => {
  test('keeps the archive once it matches the checksum', async () => {
    const got = await downloadRelease(release(), join(dir, 'ok'), { asset: 'trove-linux-x64.tar.gz' })
    expect(got).toBe(join(dir, 'ok', 'trove-linux-x64.tar.gz'))
    expect(new Uint8Array(readFileSync(got))).toEqual(archive)
  })

  test('keeps nothing when the archive is not the one the release names', async () => {
    served.sums = `${'0'.repeat(64)}  trove-linux-x64.tar.gz\n`
    await expect(downloadRelease(release(), join(dir, 'bad'), { asset: 'trove-linux-x64.tar.gz' })).rejects.toThrow(/checksum mismatch/)
    expect(existsSync(join(dir, 'bad', 'trove-linux-x64.tar.gz'))).toBe(false)
    served.sums = `${sha}  another.tar.gz\n`
    await expect(downloadRelease(release(), join(dir, 'bad'), { asset: 'trove-linux-x64.tar.gz' })).rejects.toThrow(/no checksum for trove-linux-x64/)
  })

  test('says so when the release has no archive for this machine, or no checksums', async () => {
    await expect(downloadRelease(release(['SHA256SUMS']), join(dir, 'none'), { asset: 'trove-linux-x64.tar.gz' })).rejects.toThrow(/has no trove-linux-x64.tar.gz/)
    await expect(downloadRelease(release(['trove-linux-x64.tar.gz']), join(dir, 'none'), { asset: 'trove-linux-x64.tar.gz' })).rejects.toThrow(/has no SHA256SUMS/)
    await expect(downloadRelease(release(), join(dir, 'none'), { asset: null })).rejects.toThrow(/no build of trove/)
  })
})
