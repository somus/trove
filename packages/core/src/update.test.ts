// A release as GitHub serves it, from a server on this machine.
import { afterAll, describe, expect, test } from 'bun:test'
import { generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assetName, downloadRelease, latestRelease, newerThan, signedBy, signedBytes, sumOf } from './update.ts'

const dir = mkdtempSync(join(tmpdir(), 'trove-update-'))
const archive = new TextEncoder().encode('the archive of a release')
const sha = new Bun.CryptoHasher('sha256').update(archive).digest('hex')
/** The key these releases are signed with, in place of the one a build pins. */
const pair = generateKeyPairSync('ed25519')
const key = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const signature = (version: string, sums: string, by = pair.privateKey) => `${sign(null, signedBytes(version, sums), by).toString('base64')}\n`
/** What the server gives for SHA256SUMS, its signature (that of the sums as release 0.2.0 until one is set), and the latest release. */
const served = { sums: `${sha}  trove-linux-x64.tar.gz\n`, sig: null as string | null, latest: null as unknown, status: 200, archives: 0, slow: 0 }
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/latest') return Response.json(served.latest, { status: served.status })
    if (path === '/SHA256SUMS') return new Response(served.sums)
    if (path === '/SHA256SUMS.sig') return new Response(served.sig ?? signature('0.2.0', served.sums))
    if (path === '/trove-linux-x64.tar.gz') {
      served.archives++
      // In two parts with a wait between, so two downloads started together are under way together.
      return new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(archive.subarray(0, 10))
            await Bun.sleep(served.slow)
            c.enqueue(archive.subarray(10))
            c.close()
          },
        }),
      )
    }
    return new Response('not found', { status: 404 })
  },
})
afterAll(() => {
  void server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})
const at = (path: string) => `http://localhost:${server.port}${path}`
const release = (names = ['trove-linux-x64.tar.gz', 'SHA256SUMS', 'SHA256SUMS.sig']) => ({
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

  test('a page that is not this repository\'s is not the one opened', async () => {
    served.status = 200
    for (const html_url of ['file:///Applications/Calculator.app', 'https://github.com.example.org/somus/trove/', 'C:\\Windows\\System32\\calc.exe', 42]) {
      served.latest = { tag_name: 'v0.2.0', html_url, assets: [] }
      expect((await latestRelease({ url: at('/latest') })).url).toBe('https://github.com/somus/trove/releases/tag/v0.2.0')
    }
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
    const got = await downloadRelease(release(), join(dir, 'ok'), { asset: 'trove-linux-x64.tar.gz', key })
    expect(got).toBe(join(dir, 'ok', 'trove-linux-x64.tar.gz'))
    expect(new Uint8Array(readFileSync(got))).toEqual(archive)
  })

  test('keeps nothing when the archive is not the one the release names', async () => {
    served.sums = `${'0'.repeat(64)}  trove-linux-x64.tar.gz\n`
    await expect(downloadRelease(release(), join(dir, 'bad'), { asset: 'trove-linux-x64.tar.gz', key })).rejects.toThrow(/checksum mismatch/)
    expect(existsSync(join(dir, 'bad', 'trove-linux-x64.tar.gz'))).toBe(false)
    served.sums = `${sha}  another.tar.gz\n`
    await expect(downloadRelease(release(), join(dir, 'bad'), { asset: 'trove-linux-x64.tar.gz', key })).rejects.toThrow(/no checksum for trove-linux-x64/)
  })

  test('two downloads of one release at once fetch it once, and an archive that is there is not fetched again', async () => {
    served.sums = `${sha}  trove-linux-x64.tar.gz\n`
    served.archives = 0
    served.slow = 300
    const into = join(dir, 'twice')
    const both = await Promise.all([downloadRelease(release(), into, { asset: 'trove-linux-x64.tar.gz', key }), downloadRelease(release(), into, { asset: 'trove-linux-x64.tar.gz', key })])
    served.slow = 0
    expect(both).toEqual([join(into, 'trove-linux-x64.tar.gz'), join(into, 'trove-linux-x64.tar.gz')])
    expect(new Uint8Array(readFileSync(both[0]!))).toEqual(archive)
    expect(served.archives).toBe(1)
    expect(readdirSync(into)).toEqual(['trove-linux-x64.tar.gz'])

    // A lock left by a process that died does not hold the next one up, and an archive that is not the release's is replaced.
    writeFileSync(join(into, 'trove-linux-x64.tar.gz.lock'), '999999999 gone')
    writeFileSync(join(into, 'trove-linux-x64.tar.gz'), 'the archive of a relaese')
    await downloadRelease(release(), into, { asset: 'trove-linux-x64.tar.gz', key })
    expect(new Uint8Array(readFileSync(both[0]!))).toEqual(archive)
    expect(served.archives).toBe(2)
    expect(readdirSync(into)).toEqual(['trove-linux-x64.tar.gz'])
  })

  test('says so when the release has no archive for this machine, or no checksums', async () => {
    await expect(downloadRelease(release(['SHA256SUMS']), join(dir, 'none'), { asset: 'trove-linux-x64.tar.gz', key })).rejects.toThrow(/has no trove-linux-x64.tar.gz/)
    await expect(downloadRelease(release(['trove-linux-x64.tar.gz']), join(dir, 'none'), { asset: 'trove-linux-x64.tar.gz', key })).rejects.toThrow(/has no SHA256SUMS/)
    await expect(downloadRelease(release(), join(dir, 'none'), { asset: null })).rejects.toThrow(/no build of trove/)
  })

  test('fetches nothing of a release that is not signed with the key, whatever its checksums say', async () => {
    const into = join(dir, 'unsigned')
    const get = (r = release(), k: string | null = key) => downloadRelease(r, into, { asset: 'trove-linux-x64.tar.gz', ...(k ? { key: k } : {}) })
    served.sums = `${sha}  trove-linux-x64.tar.gz\n`
    served.archives = 0
    // No signature at all.
    await expect(get(release(['trove-linux-x64.tar.gz', 'SHA256SUMS']))).rejects.toThrow(/is not signed, so it is not installed/)
    // Another key's, as whoever can change a release could make.
    served.sig = signature('0.2.0', served.sums, generateKeyPairSync('ed25519').privateKey)
    await expect(get()).rejects.toThrow(/not signed with Trove's key/)
    // The sums of an older release, rightly signed for that one, offered as this one's.
    served.sig = signature('0.1.0', served.sums)
    await expect(get()).rejects.toThrow(/not signed with Trove's key/)
    // Sums changed after they were signed.
    served.sig = signature('0.2.0', `${'0'.repeat(64)}  trove-linux-x64.tar.gz\n`)
    await expect(get()).rejects.toThrow(/not signed with Trove's key/)
    // Not a signature.
    served.sig = 'not base64 at all\n'
    await expect(get()).rejects.toThrow(/not signed with Trove's key/)
    // The key a build pins does not take this test's key for its own.
    served.sig = null
    await expect(get(release(), null)).rejects.toThrow(/not signed with Trove's key/)
    expect(served.archives).toBe(0)
    expect(existsSync(join(into, 'trove-linux-x64.tar.gz'))).toBe(false)
    await get()
    expect(served.archives).toBe(1)
  })

  test('a signature is that of the version and the sums together', () => {
    const sums = `${sha}  trove-linux-x64.tar.gz\n`
    expect(signedBy(key, '0.2.0', sums, signature('0.2.0', sums))).toBe(true)
    expect([signedBy(key, '0.2.1', sums, signature('0.2.0', sums)), signedBy(key, '0.2.0', `${sums} `, signature('0.2.0', sums)), signedBy('not a key', '0.2.0', sums, signature('0.2.0', sums))]).toEqual([false, false, false])
  })
})
