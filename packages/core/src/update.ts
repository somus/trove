// Learning of a new release and fetching it. The check asks GitHub for the latest release and sends nothing about
// this machine or its files. The archive is the one a person would download, verified against the release's
// SHA256SUMS before anything is unpacked, and those against the signature made with the key this build pins.
import { createPublicKey, verify } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type DownloadProgress, downloadVerified, ffmpegIsStatic } from './embed/model.ts'
import { RELEASE_KEY } from './release-key.ts'

const REPO = 'somus/trove'
/** TROVE_RELEASE_URL names another place that answers as GitHub does, which the update test stands in for a release with. */
export const LATEST_RELEASE_URL = process.env.TROVE_RELEASE_URL || `https://api.github.com/repos/${REPO}/releases/latest`
/**
 * The key a release must be signed with. The stand-in of the update test signs with a key of its own, which
 * TROVE_RELEASE_KEY names, and only together with its address: the key of GitHub's releases is the pinned one. Either
 * variable is the word of whoever starts Trove, who can as well start another program in its place.
 */
const TRUSTED_KEY = (process.env.TROVE_RELEASE_URL && process.env.TROVE_RELEASE_KEY) || RELEASE_KEY

export interface Release {
  /** Without the tag's `v`. */
  version: string
  /** The release's page, with what changed. */
  url: string
  assets: Array<{ name: string; url: string; size: number }>
}

/** What the daemon knows about releases. */
export interface UpdateStatus {
  /** Whether the daemon asks once a day. */
  check: boolean
  current: string
  /** A release newer than `current`, once a check found one. */
  latest?: { version: string; url: string }
  /** Unix seconds of the last check that got an answer. */
  checkedAt?: number
  /** Why the last check got none. */
  error?: string
  /** Whether a release that is found is installed without being asked, once the panel is not in use. */
  auto: boolean
  /** The panel is on screen: a release found meanwhile is installed once it is not. */
  panelShown?: true
  /** Why the release found was not installed by itself. It is tried again at the next daily check. */
  autoError?: string
  /** This trove came as the system's package: the package manager installs releases, and trove only says one is out. */
  packaged?: true
}

/** What updates a trove that came as the system's package. */
export const PACKAGE_UPDATE_COMMAND = 'sudo apt update && sudo apt install trove'

/** Where `trove update --background` notes the release it installed, for the panel to say so once. */
export const UPDATED_FILE = 'updated.json'

function numbers(version: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Whether release `a` is newer than `b`. A version that is not three numbers (a pre-release) is never newer. */
export function newerThan(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)]
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!
  return false
}

/** The release archive for a machine, as the release workflow names it; null where there is no build. */
export function assetName(platform: string = process.platform, arch: string = process.arch, musl = ffmpegIsStatic()): string | null {
  if (platform === 'darwin') return arch === 'arm64' ? 'Trove-macos-arm64.zip' : null
  if (platform === 'win32') return arch === 'x64' ? 'trove-windows-x64.zip' : null
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return `trove-linux-${arch}${musl ? '-musl' : ''}.tar.gz`
  return null
}

/** The latest published release. Drafts and pre-releases are not it. */
export async function latestRelease(opts: { url?: string; signal?: AbortSignal } = {}): Promise<Release> {
  const res = await fetch(opts.url ?? LATEST_RELEASE_URL, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'trove' }, signal: opts.signal })
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for the latest release`)
  const r = (await res.json()) as { tag_name?: unknown; html_url?: unknown; assets?: unknown }
  if (typeof r.tag_name !== 'string' || !numbers(r.tag_name)) throw new Error(`the latest release has no version in its tag: ${String(r.tag_name)}`)
  const assets = Array.isArray(r.assets) ? (r.assets as Array<{ name?: unknown; browser_download_url?: unknown; size?: unknown }>) : []
  return {
    version: r.tag_name.replace(/^v/, ''),
    // The page is opened in the browser, so it is taken only if it is a page of this repository.
    url: typeof r.html_url === 'string' && r.html_url.startsWith(`https://github.com/${REPO}/`) ? r.html_url : `https://github.com/${REPO}/releases/tag/${r.tag_name}`,
    assets: assets.flatMap((a) => (typeof a.name === 'string' && typeof a.browser_download_url === 'string' && typeof a.size === 'number' ? [{ name: a.name, url: a.browser_download_url, size: a.size }] : [])),
  }
}

/** The sum a release's SHA256SUMS gives for `name`, in the format sha256sum writes. */
export function sumOf(sums: string, name: string): string | null {
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64})[ \t]+\*?(.+)$/.exec(line.trim())
    if (m && m[2] === name) return m[1]!
  }
  return null
}

/**
 * What is signed for a release: its version, then its SHA256SUMS. With the version in it, the sums of an older
 * release offered under a newer number are not taken for that release's.
 */
export const signedBytes = (version: string, sums: string): Buffer => Buffer.from(`trove ${version}\n${sums}`)

/** Whether `signature` (base64, Ed25519) over a release's version and SHA256SUMS was made with the other half of `key`. */
export function signedBy(key: string, version: string, sums: string, signature: string): boolean {
  try {
    return verify(null, signedBytes(version, sums), createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(signature.trim(), 'base64'))
  } catch {
    return false
  }
}

/**
 * Downloads this machine's archive of `release` into `dir` and returns its path. It is there only once its size
 * and SHA-256 match what the release says, and the release says so under the signature of `key`; an interrupted
 * download is carried on.
 */
export async function downloadRelease(
  release: Release,
  dir: string,
  opts: { asset?: string | null; key?: string; onProgress?: (p: DownloadProgress) => void; signal?: AbortSignal } = {},
): Promise<string> {
  const name = opts.asset === undefined ? assetName() : opts.asset
  if (!name) throw new Error(`there is no build of trove for ${process.platform} on ${process.arch}`)
  const asset = release.assets.find((a) => a.name === name)
  const sums = release.assets.find((a) => a.name === 'SHA256SUMS')
  const signature = release.assets.find((a) => a.name === 'SHA256SUMS.sig')
  if (!asset || !sums) throw new Error(`release ${release.version} has no ${asset ? 'SHA256SUMS' : name}`)
  if (!signature) throw new Error(`release ${release.version} is not signed, so it is not installed`)
  const text = async (url: string) => {
    const res = await fetch(url, { signal: opts.signal })
    if (!res.ok) throw new Error(`download ${url} failed: HTTP ${res.status}`)
    return res.text()
  }
  const listed = await text(sums.url)
  // Before a byte of the archive is fetched: sums that are not ours say nothing about it.
  if (!signedBy(opts.key ?? TRUSTED_KEY, release.version, listed, await text(signature.url))) throw new Error(`release ${release.version} is not signed with Trove's key, so it is not installed`)
  const sha256 = sumOf(listed, name)
  if (!sha256) throw new Error(`release ${release.version} gives no checksum for ${name}`)
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, name)
  // The daemon installs a release by itself and the user may ask for it at the same moment, each as a process of
  // its own. Two writing the one partial file leave an archive of the right size and the wrong bytes, so one
  // downloads at a time and the other waits, then finds the archive there.
  const unlock = await locked(`${dest}.lock`, opts.signal)
  try {
    if (!(await verified(dest, asset.size, sha256))) await downloadVerified({ name, url: asset.url, size: asset.size, sha256 }, dest, { onProgress: opts.onProgress, signal: opts.signal })
  } finally {
    unlock()
  }
  return dest
}

/** Whether the file at `path` is the one of this size and SHA-256. One that is not is deleted. */
async function verified(path: string, size: number, sha256: string): Promise<boolean> {
  if (!existsSync(path)) return false
  if (statSync(path).size === size) {
    const hasher = new Bun.CryptoHasher('sha256')
    for await (const chunk of Bun.file(path).stream()) hasher.update(chunk)
    if (hasher.digest('hex') === sha256) return true
  }
  rmSync(path, { force: true })
  return false
}

const LOCK_POLL_MS = 250

/**
 * Takes the lock file at `path`, waiting while a process that is still running holds it, and returns what gives
 * it back. The file holds its owner's pid and a number of its own, so one left by a process that died is taken over.
 */
async function locked(path: string, signal?: AbortSignal): Promise<() => void> {
  const mine = `${process.pid} ${crypto.randomUUID()}`
  for (;;) {
    signal?.throwIfAborted()
    try {
      writeFileSync(path, mine, { flag: 'wx', mode: 0o600 })
      return () => {
        try {
          if (readFileSync(path, 'utf8') === mine) rmSync(path, { force: true })
        } catch {}
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    let owner = ''
    try {
      owner = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    if (!alive(Number(owner.split(' ')[0]))) {
      // Its owner is gone. Two that find it so both delete it, and one of them then makes it anew.
      try {
        if (readFileSync(path, 'utf8') === owner) rmSync(path, { force: true })
      } catch {}
      continue
    }
    await Bun.sleep(LOCK_POLL_MS)
  }
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // No permission to signal it means it is there.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}
