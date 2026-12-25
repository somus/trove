import { totalmem } from 'node:os'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { trovePaths } from './paths.ts'
import type { Group } from './p2p/group.ts'
import type { Source } from './types.ts'

export interface McpSettings {
  /** The MCP server refuses to start unless this is true. */
  enabled: boolean
  /** When set, MCP searches and fetches are limited to these contexts' sources (plus allowedSourceIds). */
  allowedContextIds?: number[]
  /** When set, MCP searches and fetches are limited to these sources (plus allowedContextIds' sources). */
  allowedSourceIds?: number[]
  /**
   * The accounts MCP may search and fetch from. Absent: none. An account is never open to MCP because no list
   * restricts it, as a folder is, and the two lists above do not open one.
   */
  allowedAccountIds?: number[]
  /**
   * Devices of the group that MCP may also search and fetch from: each wholly, or only in some of the sources it
   * shares. Absent: none, MCP stays on this machine.
   */
  allowedDevices?: Array<{ id: string; sourceIds?: number[] }>
  /** The folder MCP's get_file copies into, as an absolute path. Absent: Downloads. The agent cannot name one. */
  saveTo?: string
}

/** A change to McpSettings: what is given replaces what is held, and null takes it out, which for a list means what its absence means. */
export type McpChange = { [K in keyof McpSettings]?: McpSettings[K] | null }

/** User settings in `<dataDir>/settings.json`. Unknown keys are dropped on write. */
export interface Settings {
  /** Global hotkey for the desktop search window, e.g. "Alt+Space". */
  hotkey?: string
  /** Indexing paused by the user. */
  paused?: boolean
  /** false stops recording which results are opened and ranking by it. Default true. */
  history?: boolean
  /** False stops the daily check for a new release, the only request made besides model downloads. Default true. */
  checkUpdates?: boolean
  /** False leaves a release that is found to be installed by hand. Default true. Nothing is found while `checkUpdates` is off. */
  autoUpdate?: boolean
  /** The release whose notice in the panel was put off: it is not shown for that one again. */
  updateLater?: string
  /** When and what the daemon indexes. Every key has a default; see INDEXING_DEFAULTS. */
  indexing?: IndexingSettings
  mcp: McpSettings
  p2p?: P2pSettings
}

/**
 * When the indexer works and what it leaves out. Nothing here is fixed: each list starts as the default below and
 * a list given in settings.json replaces it whole, so an entry can be taken out as well as added.
 */
/** How long a recording takes to read, said wherever recordings are offered. Measured: see `audio` below. */
export const AUDIO_PACE = process.platform === 'darwin' ? 'about two minutes for an hour of sound' : 'about twenty minutes for an hour of sound on four processor cores, forty or more on two'

/**
 * The same for videos: a frame for every five seconds, up to 720 pictures an hour, and the whole sound. Measured: see
 * `video` below.
 */
export const VIDEO_PACE = process.platform === 'darwin' ? 'about five minutes for an hour of video' : 'about forty minutes for an hour of video on four processor cores, two hours on two'

/**
 * The same for writing down what is said. Measured with packages/cli/scripts/bench-media.ts on speech of about 160
 * words a minute, minutes for an hour: 3 on an M1 Pro with its graphics chip, 15 to 16 on four of its cores in a
 * Linux container, 41 to 43 on the two cores of a CI machine (Linux on a Xeon 8370C, Windows on an EPYC 7763).
 */
export const SPEECH_PACE = process.platform === 'darwin' ? 'about three minutes for an hour of sound' : 'about a quarter of an hour for an hour of sound on four processor cores, forty minutes on two'

export interface IndexingSettings {
  /**
   * On battery: 'recent' indexes files changed in the last day and leaves the rest for mains power, 'all' goes on
   * as on power, 'nothing' waits. Under 20% everything waits, whatever this says.
   */
  onBattery?: 'recent' | 'all' | 'nothing'
  /** Wait while the machine reports that it is hot (macOS thermal pressure "heavy" or worse). */
  pauseWhenHot?: boolean
  /** Index only between these times of day, "HH:MM" local, e.g. 22:00 to 07:00. Absent: at any time. */
  hours?: { from: string; to: string }
  /** Rest after each batch for as long as it took: half the speed, and a cooler, quieter machine. */
  gentle?: boolean
  /** Rest between batches while the machine is warm, short of hot: fewer hot spells, about a quarter slower. */
  slowWhenWarm?: boolean
  /** Read scanned PDF pages, and the text in pictures while `pictures` is on. Off, a scan is found by its name only. */
  ocr?: boolean
  /**
   * Find pictures by what they show and by the text in them. Off, a picture is found by its name only. On, the
   * model's picture encoder is downloaded (555 MB) and indexing holds about 1.2 GB of memory while it reads pictures.
   */
  pictures?: boolean
  /**
   * Find recordings by how they sound: ten seconds of sound at a time are compared with the query. With `transcripts`
   * they are found by the words as well. Off, a recording is found by its name only. On, the same encoder file is used as for
   * pictures, and every recording is listened to in full: measured with bench-media.ts, minutes for an hour of
   * sound: 2 on an M1 Pro with its graphics chip, 18 to 19 on four of its cores in a Linux container, 38 on the two
   * cores of a Linux CI machine and 49 to 62 on those of a Windows one.
   */
  audio?: boolean
  /**
   * Find videos by what they show and how they sound. Off, a video is found by its name only. On, a frame
   * for every five seconds is read as a picture is, and the soundtrack as a recording is, with what those need
   * (VIDEO_PACE). Measured, minutes for an hour of video with a new frame every five seconds: 4 to 5 on an M1 Pro,
   * 39 to 43 on four cores in a Linux container, 102 on two cores of a Linux CI machine and 132 to 136 on Windows.
   */
  video?: boolean
  /**
   * Write down what is said in the recordings and videos that are read (`audio`, `video`), so they are found by the
   * words and the words show beside the result. On, a model for speech is downloaded (1.0 GB), holds about 2 GB of
   * memory while it listens, and every one of them is listened to once more (SPEECH_PACE). It writes some thirty
   * languages; speech in any other comes out as words that mean nothing.
   */
  transcripts?: boolean
  exclude?: IgnoreSettings
  unread?: UnreadSettings
}

/**
 * Files listed by name whose contents are never opened: keys, certificates, password exports. Judged by the
 * file's name alone.
 */
export interface UnreadSettings {
  extensions?: string[]
  /** The name starts with one of these. */
  nameStarts?: string[]
  /** The name has one of these anywhere in it. */
  nameHas?: string[]
}

/** What is never read or listed. A source can add patterns of its own. */
export interface IgnoreSettings {
  /** Files and folders whose name starts with a dot. */
  hidden?: boolean
  /** Folder names left out wherever they are: dependency folders, caches, version control. */
  folders?: string[]
  /** Folder names left out only inside a code project: build output, vendored code. */
  projectFolders?: string[]
  /** A folder holding one of these files or folders is a code project. */
  projectMarkers?: string[]
  /** Extensions of folders that are one thing to the user (apps, libraries, bundles) and are not opened. */
  packages?: string[]
  /** Glob patterns, matched against the path inside each source, such as "Archive/**" or "*.log". */
  patterns?: string[]
}

export const INDEXING_DEFAULTS = {
  onBattery: 'recent',
  pauseWhenHot: true,
  gentle: false,
  slowWhenWarm: false,
  // Apple Vision is light. PaddleOCR holds up to 1 GB while it reads a scan: too much for a small machine.
  ocr: process.platform === 'darwin' || totalmem() >= 4 * 1024 ** 3,
  pictures: false,
  audio: false,
  video: false,
  transcripts: false,
  exclude: {
    hidden: true,
    folders: [
      'node_modules', '.git', '.hg', '.svn', '__pycache__', '.Trash', '.Trashes', '.Spotlight-V100', '.fseventsd',
      '.DocumentRevisions-V100', '.TemporaryItems', 'bower_components', 'venv', 'site-packages', 'DerivedData', 'Pods',
      'Carthage',
    ],
    projectFolders: ['vendor', 'Vendor', 'third_party', 'build', 'Build', 'dist', 'out', 'target', 'obj', 'coverage', 'wandb', 'mlruns', 'lightning_logs'],
    projectMarkers: [
      '.git', 'package.json', 'Package.swift', 'pyproject.toml', 'setup.py', 'requirements.txt', 'Cargo.toml', 'go.mod',
      'pom.xml', 'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'CMakeLists.txt',
    ],
    packages: [
      'app', 'bundle', 'framework', 'plugin', 'kext', 'appex', 'xpc', 'pkg', 'mpkg', 'prefpane', 'qlgenerator', 'mdimporter',
      'photoslibrary', 'musiclibrary', 'tvlibrary', 'imovielibrary', 'fcpbundle', 'logicx', 'band', 'photolibrary', 'aplibrary',
      'xcodeproj', 'xcworkspace', 'xcarchive', 'playground', 'dsym', 'lproj', 'nib', 'storyboardc', 'car', 'sparsebundle',
      'pages', 'numbers', 'key', 'rtfd', 'scriptd', 'workflow', 'vmwarevm', 'pvm', 'utm',
    ],
    patterns: [] as string[],
  },
  unread: {
    extensions: ['pem', 'key', 'p12', 'pfx', 'keystore', 'jks', 'ppk', 'kdbx', 'gpg', 'asc', 'crt', 'cer', 'der', 'p8', 'mobileprovision'],
    nameStarts: ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', '.env', 'secret', 'credential', 'password', '.netrc', '.npmrc', '.pypirc', 'htpasswd', '.htpasswd'],
    // Password manager and browser exports ("Chrome Passwords.csv", "bitwarden_export_2026.csv"), and recovery keys,
    // backup codes and emergency kits, with a space, dash or underscore between the words.
    nameHas: [
      'password', 'passwd', 'credential', 'bitwarden', '1password', 'lastpass', 'keepass', 'logins.',
      ...['recovery key', 'recovery code', 'backup code', 'emergency kit', 'seed phrase', 'secret key'].flatMap((w) => [w, w.replace(' ', '-'), w.replace(' ', '_')]),
    ],
  },
} satisfies Required<Omit<IndexingSettings, 'hours' | 'exclude' | 'unread'>> & { exclude: Required<IgnoreSettings>; unread: Required<UnreadSettings> }

/** The settings in force: what settings.json says, and the default for everything it does not. */
export function indexingInForce(s: IndexingSettings = {}) {
  return { ...INDEXING_DEFAULTS, ...s, exclude: { ...INDEXING_DEFAULTS.exclude, ...s.exclude }, unread: { ...INDEXING_DEFAULTS.unread, ...s.unread } }
}

/** Device sharing. Absent or disabled means the daemon opens no network endpoint. */
export interface P2pSettings {
  enabled: boolean
  /** Name other devices show for this one. Defaults to the host name. */
  name?: string
  /** false stays off the public relays and discovery servers. Default true. */
  relay?: boolean
  /** A fixed `ip:port` the group reaches this device on (a tailnet address). The endpoint binds its port. */
  address?: string
  /** false stops looking for this device's address on a tailnet, which is announced when no `address` is set. Default true. */
  tailscale?: boolean
  /** true keeps the text of what the other devices share, to search it while they are away. For a device that is always on. */
  keepText?: boolean
  /** Sources the other devices in the group may search and fetch from. Absent shares nothing. */
  sharedSourceIds?: number[]
  /** Shared accounts whose subjects and senders the other devices keep, to find them while this one is away. Absent: none. */
  catalogAccountIds?: number[]
  /** The device group and its signed records. Absent while this device is in none. */
  group?: Group
}

export function defaultSettings(): Settings {
  return { mcp: { enabled: false } }
}

export function settingsFile(dataDir = trovePaths().dataDir): string {
  return join(dataDir, 'settings.json')
}

const MCP_KEYS = new Set(['enabled', 'allowedContextIds', 'allowedSourceIds', 'allowedAccountIds', 'allowedDevices', 'saveTo'])

function idList(v: unknown, field: string): number[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || !v.every((n) => Number.isInteger(n))) throw new Error(`settings: ${field} must be an array of integer ids`)
  return v as number[]
}

/** Validates parsed JSON into Settings. Throws on wrong types so a broken file never silently enables anything. */
export function parseSettings(raw: unknown): Settings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('settings: expected a JSON object')
  const r = raw as Record<string, unknown>
  const s = defaultSettings()
  if (r.hotkey !== undefined) {
    if (typeof r.hotkey !== 'string') throw new Error('settings: hotkey must be a string')
    s.hotkey = r.hotkey
  }
  if (r.paused !== undefined) {
    if (typeof r.paused !== 'boolean') throw new Error('settings: paused must be a boolean')
    s.paused = r.paused
  }
  if (r.history !== undefined) {
    if (typeof r.history !== 'boolean') throw new Error('settings: history must be a boolean')
    s.history = r.history
  }
  if (r.checkUpdates !== undefined) {
    if (typeof r.checkUpdates !== 'boolean') throw new Error('settings: checkUpdates must be a boolean')
    s.checkUpdates = r.checkUpdates
  }
  if (r.autoUpdate !== undefined) {
    if (typeof r.autoUpdate !== 'boolean') throw new Error('settings: autoUpdate must be a boolean')
    s.autoUpdate = r.autoUpdate
  }
  if (r.updateLater !== undefined) {
    if (typeof r.updateLater !== 'string') throw new Error('settings: updateLater must be a string')
    s.updateLater = r.updateLater
  }
  if (r.mcp !== undefined) {
    if (typeof r.mcp !== 'object' || r.mcp === null || Array.isArray(r.mcp)) throw new Error('settings: mcp must be an object')
    const m = r.mcp as Record<string, unknown>
    // A misspelt key (allowedSourceIDs) would otherwise be dropped and leave MCP unrestricted.
    const unknown = Object.keys(m).filter((k) => !MCP_KEYS.has(k))
    if (unknown.length) throw new Error(`settings: unknown key${unknown.length > 1 ? 's' : ''} under mcp: ${unknown.join(', ')} (expected ${[...MCP_KEYS].join(', ')})`)
    if (m.enabled !== undefined && typeof m.enabled !== 'boolean') throw new Error('settings: mcp.enabled must be a boolean')
    s.mcp.enabled = m.enabled === true
    const contexts = idList(m.allowedContextIds, 'mcp.allowedContextIds')
    const sources = idList(m.allowedSourceIds, 'mcp.allowedSourceIds')
    const accounts = idList(m.allowedAccountIds, 'mcp.allowedAccountIds')
    if (m.saveTo !== undefined) {
      if (typeof m.saveTo !== 'string' || !isAbsolute(m.saveTo)) throw new Error('settings: mcp.saveTo must be the full path of a folder')
      s.mcp.saveTo = m.saveTo
    }
    if (contexts) s.mcp.allowedContextIds = contexts
    if (sources) s.mcp.allowedSourceIds = sources
    if (accounts) s.mcp.allowedAccountIds = accounts
    if (m.allowedDevices !== undefined) {
      if (!Array.isArray(m.allowedDevices)) throw new Error('settings: mcp.allowedDevices must be an array')
      s.mcp.allowedDevices = m.allowedDevices.map((d: unknown) => {
        const v = d as { id?: unknown; sourceIds?: unknown } | null
        if (typeof v !== 'object' || v === null || typeof v.id !== 'string') throw new Error('settings: every entry of mcp.allowedDevices needs a device id')
        const sourceIds = idList(v.sourceIds, 'mcp.allowedDevices sourceIds')
        return { id: v.id, ...(sourceIds ? { sourceIds } : {}) }
      })
    }
  }
  if (r.indexing !== undefined) s.indexing = parseIndexing(r.indexing)
  if (r.p2p !== undefined) s.p2p = parseP2p(r.p2p)
  return s
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

/** Validates the indexing section. A wrong key or value is an error, not a setting silently left at its default. */
export function parseIndexing(raw: unknown): IndexingSettings {
  const object = (v: unknown, what: string) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`settings: ${what} must be an object`)
    return v as Record<string, unknown>
  }
  const known = (v: Record<string, unknown>, keys: string[], what: string) => {
    const unknown = Object.keys(v).filter((k) => !keys.includes(k))
    if (unknown.length) throw new Error(`settings: unknown key under ${what}: ${unknown.join(', ')} (expected ${keys.join(', ')})`)
  }
  const flag = (v: unknown, what: string) => {
    if (typeof v !== 'boolean') throw new Error(`settings: ${what} must be true or false`)
    return v
  }
  const list = (v: unknown, what: string) => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) throw new Error(`settings: ${what} must be a list of names`)
    return v as string[]
  }
  const i = object(raw, 'indexing')
  known(i, ['onBattery', 'pauseWhenHot', 'hours', 'gentle', 'slowWhenWarm', 'ocr', 'pictures', 'audio', 'video', 'transcripts', 'exclude', 'unread'], 'indexing')
  const out: IndexingSettings = {}
  if (i.onBattery !== undefined) {
    if (i.onBattery !== 'recent' && i.onBattery !== 'all' && i.onBattery !== 'nothing') throw new Error('settings: indexing.onBattery must be recent, all or nothing')
    out.onBattery = i.onBattery
  }
  if (i.pauseWhenHot !== undefined) out.pauseWhenHot = flag(i.pauseWhenHot, 'indexing.pauseWhenHot')
  if (i.gentle !== undefined) out.gentle = flag(i.gentle, 'indexing.gentle')
  if (i.slowWhenWarm !== undefined) out.slowWhenWarm = flag(i.slowWhenWarm, 'indexing.slowWhenWarm')
  if (i.ocr !== undefined) out.ocr = flag(i.ocr, 'indexing.ocr')
  if (i.pictures !== undefined) out.pictures = flag(i.pictures, 'indexing.pictures')
  if (i.audio !== undefined) out.audio = flag(i.audio, 'indexing.audio')
  if (i.video !== undefined) out.video = flag(i.video, 'indexing.video')
  if (i.transcripts !== undefined) out.transcripts = flag(i.transcripts, 'indexing.transcripts')
  if (i.hours !== undefined) {
    const h = object(i.hours, 'indexing.hours')
    known(h, ['from', 'to'], 'indexing.hours')
    if (typeof h.from !== 'string' || typeof h.to !== 'string' || !TIME.test(h.from) || !TIME.test(h.to)) throw new Error('settings: indexing.hours needs from and to as HH:MM, e.g. 22:00 and 07:00')
    out.hours = { from: h.from, to: h.to }
  }
  if (i.exclude !== undefined) {
    const g = object(i.exclude, 'indexing.exclude')
    known(g, ['hidden', 'folders', 'projectFolders', 'projectMarkers', 'packages', 'patterns'], 'indexing.exclude')
    out.exclude = {}
    if (g.hidden !== undefined) out.exclude.hidden = flag(g.hidden, 'indexing.exclude.hidden')
    for (const key of ['folders', 'projectFolders', 'projectMarkers', 'packages', 'patterns'] as const) if (g[key] !== undefined) out.exclude[key] = list(g[key], `indexing.exclude.${key}`)
  }
  if (i.unread !== undefined) {
    const u = object(i.unread, 'indexing.unread')
    known(u, ['extensions', 'nameStarts', 'nameHas'], 'indexing.unread')
    out.unread = {}
    for (const key of ['extensions', 'nameStarts', 'nameHas'] as const) if (u[key] !== undefined) out.unread[key] = list(u[key], `indexing.unread.${key}`)
  }
  // A list edited back to its default is not a change: it follows the default again.
  for (const group of ['exclude', 'unread'] as const) {
    const lists = out[group] as Record<string, unknown> | undefined
    if (!lists) continue
    for (const [key, value] of Object.entries(lists)) {
      const d = (INDEXING_DEFAULTS[group] as Record<string, unknown>)[key]
      if (Array.isArray(value) && Array.isArray(d) && value.length === d.length && value.every((x) => d.includes(x))) delete lists[key]
    }
    if (!Object.keys(lists).length) delete out[group]
  }
  return out
}

function parseP2p(raw: unknown): P2pSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('settings: p2p must be an object')
  const p = raw as Record<string, unknown>
  if (typeof p.enabled !== 'boolean') throw new Error('settings: p2p.enabled must be a boolean')
  if (p.name !== undefined && typeof p.name !== 'string') throw new Error('settings: p2p.name must be a string')
  if (p.relay !== undefined && typeof p.relay !== 'boolean') throw new Error('settings: p2p.relay must be a boolean')
  if (p.address !== undefined && typeof p.address !== 'string') throw new Error('settings: p2p.address must be a string')
  if (p.tailscale !== undefined && typeof p.tailscale !== 'boolean') throw new Error('settings: p2p.tailscale must be a boolean')
  if (p.keepText !== undefined && typeof p.keepText !== 'boolean') throw new Error('settings: p2p.keepText must be a boolean')
  // The records inside are signed; the transport checks every one it is handed.
  const g = p.group as Group | undefined
  if (g !== undefined && (typeof g !== 'object' || g === null || typeof g.id !== 'string' || !Array.isArray(g.adds) || !Array.isArray(g.removals) || !Array.isArray(g.infos))) {
    throw new Error('settings: p2p.group must be a device group')
  }
  const shared = idList(p.sharedSourceIds, 'p2p.sharedSourceIds')
  const listed = idList(p.catalogAccountIds, 'p2p.catalogAccountIds')
  return {
    enabled: p.enabled,
    ...(shared ? { sharedSourceIds: shared } : {}),
    ...(listed?.length ? { catalogAccountIds: listed } : {}),
    ...(p.keepText ? { keepText: true } : {}),
    ...(p.name !== undefined ? { name: p.name } : {}),
    ...(p.relay !== undefined ? { relay: p.relay } : {}),
    ...(p.address !== undefined ? { address: p.address } : {}),
    ...(p.tailscale === false ? { tailscale: false } : {}),
    ...(g !== undefined ? { group: { id: g.id, adds: g.adds, removals: g.removals, infos: g.infos, ...(g.recovery ? { recovery: g.recovery } : {}) } } : {}),
  }
}

/** Reads settings; a missing file yields defaults, a malformed one throws. */
export function readSettings(dataDir?: string): Settings {
  const file = settingsFile(dataDir)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultSettings()
    throw err
  }
  try {
    return parseSettings(JSON.parse(text))
  } catch (err) {
    throw new Error(`${file}: ${(err as Error).message}`)
  }
}

/** Writes settings atomically with mode 0600, creating the data dir with mode 0700. */
export function writeSettings(settings: Settings, dataDir = trovePaths().dataDir): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const file = settingsFile(dataDir)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(parseSettings(settings), null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, file)
}

export function updateSettings(change: (s: Settings) => void, dataDir?: string): Settings {
  const s = readSettings(dataDir)
  change(s)
  writeSettings(s, dataDir)
  return s
}

/** The settings with a change made to them. */
export function withMcpChange(mcp: McpSettings, change: McpChange): McpSettings {
  const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined))
  return { enabled: false, ...Object.fromEntries(Object.entries({ ...mcp, ...given }).filter(([, v]) => v !== null)) }
}

/** Refuses an id in the list for the other kind of source: each list opens one kind, so it would silently open nothing. */
export function checkMcpChange(change: McpChange, sources: Array<Pick<Source, 'id' | 'name' | 'volumeUuid'>>): void {
  for (const s of sources) {
    if (s.volumeUuid === null && change.allowedSourceIds?.includes(s.id)) throw new Error(`${s.name} is an account: allow it with \`trove mcp allow-account ${s.id}\``)
    if (s.volumeUuid !== null && change.allowedAccountIds?.includes(s.id)) throw new Error(`${s.name} is a folder: allow it with \`trove mcp allow-source ${s.id}\``)
  }
}

/** Changes what agents may do and reach. The engine's `setMcp`, and what the CLI falls back on when no daemon runs. */
export function changeMcp(change: McpChange, dataDir?: string): void {
  updateSettings((s) => {
    s.mcp = withMcpChange(s.mcp, change)
  }, dataDir)
}

/**
 * Drops removed source and context ids from the MCP allow-lists. A list that becomes empty stays as an empty
 * list, which allows nothing. Does nothing when no list names a removed id; throws like readSettings on a
 * malformed file.
 */
export function pruneMcpAllowList(removed: { sourceIds?: number[]; contextIds?: number[] }, dataDir?: string): void {
  const { mcp } = readSettings(dataDir)
  const stale = (list: number[] | undefined, ids: number[] | undefined) => !!list && !!ids && list.some((id) => ids.includes(id))
  if (!stale(mcp.allowedSourceIds, removed.sourceIds) && !stale(mcp.allowedAccountIds, removed.sourceIds) && !stale(mcp.allowedContextIds, removed.contextIds)) return
  updateSettings((s) => {
    if (s.mcp.allowedSourceIds && removed.sourceIds) s.mcp.allowedSourceIds = s.mcp.allowedSourceIds.filter((id) => !removed.sourceIds!.includes(id))
    if (s.mcp.allowedAccountIds && removed.sourceIds) s.mcp.allowedAccountIds = s.mcp.allowedAccountIds.filter((id) => !removed.sourceIds!.includes(id))
    if (s.mcp.allowedContextIds && removed.contextIds) s.mcp.allowedContextIds = s.mcp.allowedContextIds.filter((id) => !removed.contextIds!.includes(id))
  }, dataDir)
}
