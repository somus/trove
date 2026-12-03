// Volume identity and mount events. macOS: the native volume-helper (Foundation URLResourceValues + NSWorkspace).
// Linux: findmnt, from util-linux. Windows: Win32_Volume, through PowerShell.
import { win32 as winPath } from 'node:path'
import { nativePath } from '../paths.ts'
import type { Volume } from '../types.ts'

/** A mounted volume as the OS reports it. */
export type MountedVolume = Omit<Volume, 'lastSeenAt' | 'online' | 'mountPoint'> & { mountPoint: string }

export type VolumeEvent =
  | { type: 'mount'; volume: MountedVolume }
  /** Sent before an eject (stop watching so the eject is not blocked) and again after it. */
  | { type: 'unmount'; mountPoint: string }
  /** The volume was renamed in Finder, so its mount point moved (/Volumes/Old -> /Volumes/New). */
  | { type: 'rename'; volume: MountedVolume }
  /** The watch restarted after the helper died; events may have been missed, so the mount list must be re-read. */
  | { type: 'resync' }

export interface VolumeService {
  /** The volume holding `path`. Throws for paths without a volume UUID (network shares). */
  info(path: string): Promise<MountedVolume>
  listMounted(): Promise<MountedVolume[]>
  watch(onEvent: (e: VolumeEvent) => void): { stop(): void }
}

export interface HelperVolumesOptions {
  /** Where helper failures and bad output are reported. Default: stderr. */
  log?: (line: string) => void
  /** First restart delay after the watch helper exits; doubles up to 60 s. Default 1 s. */
  restartDelayMs?: number
}

interface HelperInfo {
  path: string
  error?: string
  volumeUuid?: string | null
  volumeName?: string
  mountPoint?: string
  isExternal?: boolean
  isRemovable?: boolean
  fsType?: string
}

function toVolume(h: HelperInfo): MountedVolume {
  if (h.error) throw new Error(`cannot read volume of ${h.path}: ${h.error}`)
  if (!h.volumeUuid) throw new Error(`volume of ${h.path} has no UUID (network volumes are not supported)`)
  return {
    uuid: h.volumeUuid,
    name: h.volumeName ?? '',
    mountPoint: h.mountPoint ?? '/',
    isExternal: h.isExternal ?? false,
    isRemovable: h.isRemovable ?? false,
    fsType: h.fsType ?? '',
  }
}

async function runHelper(helper: string, args: string[]): Promise<HelperInfo[]> {
  const proc = Bun.spawn([helper, ...args], { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`volume-helper ${args[0]} exited ${code}: ${err.trim()}`)
  return out.split('\n').filter(Boolean).map((l) => JSON.parse(l) as HelperInfo)
}

export function helperVolumes(helper = nativePath('volume-helper'), opts: HelperVolumesOptions = {}): VolumeService {
  const log = opts.log ?? ((line: string) => console.error(`[trove] ${line}`))
  const firstDelay = opts.restartDelayMs ?? 1000
  return {
    async info(path) {
      const [h] = await runHelper(helper, ['info', path])
      if (!h) throw new Error(`volume-helper returned nothing for ${path}`)
      return toVolume(h)
    },
    async listMounted() {
      const out: MountedVolume[] = []
      for (const h of await runHelper(helper, ['list'])) if (h.volumeUuid) out.push(toVolume(h))
      return out
    },
    watch(onEvent) {
      let stopped = false
      let proc: ReturnType<typeof spawnWatch> | null = null
      let delay = firstDelay
      let timer: ReturnType<typeof setTimeout> | null = null

      // One bad line or a throwing listener must not end the watch, and nothing here may become an unhandled rejection.
      const handle = (line: string) => {
        let e: HelperInfo & { event: string }
        try {
          e = JSON.parse(line)
        } catch {
          log(`volume-helper: ignoring malformed line: ${line.slice(0, 200)}`)
          return
        }
        try {
          if (e.event === 'ready') delay = firstDelay
          else if (e.event === 'mount' && e.volumeUuid) onEvent({ type: 'mount', volume: toVolume(e) })
          else if (e.event === 'rename' && e.volumeUuid) onEvent({ type: 'rename', volume: toVolume(e) })
          else if (e.event === 'unmount' || e.event === 'willUnmount') onEvent({ type: 'unmount', mountPoint: e.path })
        } catch (err) {
          log(`volume event ${e.event} failed: ${(err as Error).message}`)
        }
      }

      const start = (restarted: boolean) => {
        timer = null
        if (stopped) return
        const p = spawnWatch(helper)
        proc = p
        if (restarted) {
          try {
            onEvent({ type: 'resync' })
          } catch (err) {
            log(`volume resync failed: ${(err as Error).message}`)
          }
        }
        void (async () => {
          const decoder = new TextDecoder()
          let buf = ''
          for await (const chunk of p.stdout) {
            buf += decoder.decode(chunk, { stream: true })
            let nl: number
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl)
              buf = buf.slice(nl + 1)
              if (line) handle(line)
            }
          }
          const code = await p.exited
          if (stopped) return
          // The helper died (crash, killed): restart with backoff so mount tracking does not end silently.
          log(`volume-helper watch exited (${code ?? p.signalCode}); restarting in ${delay} ms`)
          timer = setTimeout(() => start(true), delay)
          delay = Math.min(delay * 2, 60_000)
        })().catch((err) => {
          log(`volume-helper watch failed: ${(err as Error).message}`)
          if (!stopped) timer = setTimeout(() => start(true), delay)
        })
      }
      start(false)
      return {
        stop() {
          stopped = true
          if (timer) clearTimeout(timer)
          // The helper exits when its stdin closes.
          proc?.stdin.end()
        },
      }
    },
  }
}

// The helper exits when its stdin closes, so it dies with this process.
const spawnWatch = (helper: string) => Bun.spawn([helper, 'watch'], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })


export type Mount = { uuid: string | null; target: string; fstype: string; label: string | null; source: string }
interface Findmnt {
  filesystems?: Mount[]
}

async function findmnt(args: string[]): Promise<Mount[]> {
  // A bare Alpine has no findmnt. Said in words: a missing command would otherwise read as a missing daemon.
  if (!Bun.which('findmnt')) throw new Error('findmnt is not installed: trove needs it to tell volumes apart (Alpine: apk add findmnt; elsewhere it is in util-linux)')
  const proc = Bun.spawn(['findmnt', '--json', '--list', '--output', 'UUID,TARGET,FSTYPE,LABEL,SOURCE', ...args], { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  // Exit 1 with no output is findmnt's "nothing matched".
  if (code !== 0 && (out.trim() || err.trim())) throw new Error(`findmnt exited ${code}: ${err.trim()}`)
  return out.trim() ? ((JSON.parse(out) as Findmnt).filesystems ?? []) : []
}

/** Filesystems the kernel makes up, which hold no one's files. */
const KERNEL_PSEUDO = new Set(['proc', 'sysfs', 'cgroup', 'cgroup2', 'devpts', 'devtmpfs', 'mqueue', 'debugfs', 'tracefs', 'securityfs', 'pstore', 'bpf', 'configfs', 'fusectl', 'hugetlbfs', 'autofs', 'binfmt_misc', 'nsfs', 'efivarfs', 'selinuxfs', 'rpc_pipefs'])

/** Mount events from reading the mount list again every so often, where the system has nothing to wait on. */
function pollMounts(listMounted: () => Promise<MountedVolume[]>, onEvent: (e: VolumeEvent) => void, pollMs = 30_000, log: (line: string) => void): { stop(): void } {
  let known: Map<string, MountedVolume> | null = null
  const poll = async () => {
    try {
      const now = new Map((await listMounted()).map((v) => [v.uuid, v]))
      for (const [uuid, v] of known ?? []) if (now.get(uuid)?.mountPoint !== v.mountPoint) onEvent({ type: 'unmount', mountPoint: v.mountPoint })
      for (const [uuid, v] of now) if (known && known.get(uuid)?.mountPoint !== v.mountPoint) onEvent({ type: 'mount', volume: v })
      known = now
    } catch (err) {
      log(`volumes: ${(err as Error).message}`)
    }
  }
  void poll()
  const timer = setInterval(poll, pollMs)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}

/**
 * Volumes on Linux. A filesystem is known by its UUID, as on macOS. One without (a bind mount or the overlay in a
 * container, a network share, tmpfs) is known by where it is mounted: mounted somewhere else, it is another volume.
 * Mounts are polled: there is no helper to wait on, and they change rarely.
 */
export function linuxVolumes(opts: { pollMs?: number; log?: (line: string) => void; /** Test seam: stands in for the findmnt command. */ mounts?: (args: string[]) => Promise<Mount[]> } = {}): VolumeService {
  const log = opts.log ?? ((line: string) => console.error(`[trove] ${line}`))
  const read = opts.mounts ?? findmnt
  const id = (f: Mount) => f.uuid ?? `mount:${f.target}`
  const volume = (f: Mount): MountedVolume => ({
    uuid: id(f),
    name: f.label ?? (f.target === '/' ? 'Root' : f.target.slice(f.target.lastIndexOf('/') + 1)),
    mountPoint: f.target,
    isExternal: false,
    isRemovable: false,
    fsType: f.fstype,
  })
  // A filesystem mounted in several places is one volume, at its shortest mount point.
  const listMounted = async () => {
    const byUuid = new Map<string, MountedVolume>()
    // Not `--real`: libmount counts overlay (a container's root) and virtiofs (Docker Desktop, VM shares) as pseudo
    // filesystems, so a source on one was offline after every restart.
    for (const f of await read([])) {
      if (KERNEL_PSEUDO.has(f.fstype)) continue
      if (!byUuid.has(id(f)) || byUuid.get(id(f))!.mountPoint.length > f.target.length) byUuid.set(id(f), volume(f))
    }
    return [...byUuid.values()]
  }
  return {
    async info(path) {
      const [f] = await read(['--target', path])
      if (!f) throw new Error(`${path} is not on a mounted filesystem`)
      return (await listMounted()).find((v) => v.uuid === id(f)) ?? volume(f)
    },
    listMounted,
    watch: (onEvent) => pollMounts(listMounted, onEvent, opts.pollMs, log),
  }
}


/** A volume as Windows lists it (Win32_Volume). */
export interface WindowsVolume {
  /** `\\?\Volume{GUID}\`: the same for a disk whichever letter it gets. */
  DeviceID: string
  /** Where it is mounted, with the trailing backslash: `C:\`, or a folder. Null when it has no letter or folder. */
  Name: string | null
  Label: string | null
  FileSystem: string | null
  /** 2 removable, 3 fixed, 4 network, 5 optical. */
  DriveType: number
}

async function win32Volumes(): Promise<WindowsVolume[]> {
  const script = 'Get-CimInstance Win32_Volume | Select-Object DeviceID,Name,Label,FileSystem,DriveType | ConvertTo-Json -Compress'
  const proc = Bun.spawn(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script], { stdout: 'pipe', stderr: 'pipe', windowsHide: true })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`listing volumes failed: ${err.trim().split('\n')[0]}`)
  const parsed = out.trim() ? (JSON.parse(out) as WindowsVolume | WindowsVolume[]) : []
  // One volume comes back as an object, not a list of one.
  return Array.isArray(parsed) ? parsed : [parsed]
}

/**
 * Volumes on Windows. A disk is known by its volume GUID, so it is the same volume under another drive letter. What
 * Windows does not list as a volume (a mapped network drive, a share opened by its \\server\share name) is known by
 * its root, as a filesystem with no UUID is on Linux. Polled, as there.
 */
export function windowsVolumes(opts: { pollMs?: number; log?: (line: string) => void; /** Test seam: stands in for the PowerShell query. */ list?: () => Promise<WindowsVolume[]> } = {}): VolumeService {
  const log = opts.log ?? ((line: string) => console.error(`[trove] ${line}`))
  const read = opts.list ?? win32Volumes
  const bare = (mount: string) => (mount.length > 3 ? mount.replace(/\\$/, '') : mount)
  const listMounted = async (): Promise<MountedVolume[]> =>
    (await read())
      .filter((v) => v.Name && v.DriveType !== 5 && !v.Name.startsWith('\\\\?\\'))
      .map((v) => ({
        uuid: v.DeviceID.replace(/^\\\\\?\\Volume\{|\}\\$/g, '').toLowerCase(),
        name: v.Label || bare(v.Name!),
        mountPoint: bare(v.Name!),
        isExternal: v.DriveType === 2,
        isRemovable: v.DriveType === 2,
        fsType: v.FileSystem ?? '',
      }))
  return {
    async info(path) {
      const lower = path.toLowerCase()
      const under = (mount: string) => lower === mount.toLowerCase() || lower.startsWith(mount.toLowerCase().replace(/\\?$/, '\\'))
      const found = (await listMounted()).filter((v) => under(v.mountPoint)).sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0]
      if (found) return found
      const root = winPath.parse(path).root
      if (!root) throw new Error(`${path} is not on a drive`)
      return { uuid: `mount:${root.toLowerCase()}`, name: bare(root), mountPoint: bare(root), isExternal: false, isRemovable: false, fsType: '' }
    },
    listMounted,
    watch: (onEvent) => pollMounts(listMounted, onEvent, opts.pollMs, log),
  }
}
