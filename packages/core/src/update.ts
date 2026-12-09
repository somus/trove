// Learning of a new release and fetching it. The check asks GitHub for the latest release and sends nothing about
// this machine or its files. The archive is the one a person would download, verified against the release's
// SHA256SUMS before anything is unpacked.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type DownloadProgress, downloadVerified, ffmpegIsStatic } from './embed/model.ts'

const REPO = 'somus/trove'
export const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO}/releases/latest`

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
}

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
    url: typeof r.html_url === 'string' ? r.html_url : `https://github.com/${REPO}/releases/tag/${r.tag_name}`,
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
 * Downloads this machine's archive of `release` into `dir` and returns its path. It is there only once its size
 * and SHA-256 match what the release says; an interrupted download is carried on.
 */
export async function downloadRelease(
  release: Release,
  dir: string,
  opts: { asset?: string | null; onProgress?: (p: DownloadProgress) => void; signal?: AbortSignal } = {},
): Promise<string> {
  const name = opts.asset === undefined ? assetName() : opts.asset
  if (!name) throw new Error(`there is no build of trove for ${process.platform} on ${process.arch}`)
  const asset = release.assets.find((a) => a.name === name)
  const sums = release.assets.find((a) => a.name === 'SHA256SUMS')
  if (!asset || !sums) throw new Error(`release ${release.version} has no ${asset ? 'SHA256SUMS' : name}`)
  const res = await fetch(sums.url, { signal: opts.signal })
  if (!res.ok) throw new Error(`download ${sums.url} failed: HTTP ${res.status}`)
  const sha256 = sumOf(await res.text(), name)
  if (!sha256) throw new Error(`release ${release.version} gives no checksum for ${name}`)
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, name)
  await downloadVerified({ name, url: asset.url, size: asset.size, sha256 }, dest, { onProgress: opts.onProgress, signal: opts.signal })
  return dest
}
