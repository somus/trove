/**
 * Opening a recording or a video at the moment that was found, in the app that opens it by default, when that app
 * can be told where to start. Any other app just opens the file.
 */
import { basename, extname } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * What a player is given to start at a moment, by the name of its program or, on Linux, of its launcher entry.
 * Null for an app that is not known to take one.
 */
export function playerArgs(app: string, path: string, second: number): string[] | null {
  const name = basename(app.replaceAll('\\', '/')).toLowerCase().replace(/\.(exe|desktop)$/, '')
  if (name === 'vlc' || name === 'org.videolan.vlc') return [`--start-time=${second.toFixed(1)}`, path]
  if (name === 'mpv' || name === 'io.mpv.mpv') return [`--start=${second.toFixed(1)}`, path]
  if (/^mpc-(hc|be)(64)?$/.test(name)) return [path, '/start', String(Math.round(second * 1000))]
  return null
}

const QUICKTIME = 'com.apple.QuickTimePlayerX'
const IINA = 'com.colliderli.iina'

/** Asks nothing of another app, so macOS has no question about it. */
const DEFAULT_APP_SCRIPT = `
ObjC.import('AppKit')
function run(argv) {
  const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.fileURLWithPath(argv[0]))
  return app.isNil() ? '' : ObjC.unwrap($.NSBundle.bundleWithURL(app).bundleIdentifier) || ''
}`

/** The time goes over as whole milliseconds: a decimal point depends on the language of the system. */
const QUICKTIME_SCRIPT = `
on run argv
  set theFile to POSIX file (item 1 of argv)
  set theTime to (item 2 of argv as integer) / 1000
  tell application "QuickTime Player"
    activate
    set theDocument to open theFile
    -- Newer systems hand back nothing from open: the document is looked for by its file, once it is up.
    repeat 50 times
      if theDocument is not missing value then exit repeat
      delay 0.1
      try
        set theDocument to first document whose file is theFile
      end try
    end repeat
    set current time of theDocument to theTime
    play theDocument
  end tell
end run`

async function output(cmd: string[]): Promise<string> {
  const proc = Bun.spawn(cmd, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', windowsHide: true })
  const text = await new Response(proc.stdout).text()
  return (await proc.exited) === 0 ? text.trim() : ''
}

/** Started and left to run: a player stays open long after the panel is gone. */
function start(cmd: string[]): boolean {
  Bun.spawn(cmd, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref()
  return true
}

/** How to open `path` at `second`, when its default app can be told the moment; null when it cannot. */
type Plan = (() => Promise<boolean> | boolean) | null

async function macPlan(path: string, second: number): Promise<Plan> {
  const app = await output(['osascript', '-l', 'JavaScript', '-e', DEFAULT_APP_SCRIPT, path])
  if (app === IINA) {
    const link = new URL('iina://open')
    link.searchParams.set('url', pathToFileURL(path).href)
    link.searchParams.set('mpv_start', second.toFixed(1))
    return async () => (await Bun.spawn(['open', link.href]).exited) === 0
  }
  if (app !== QUICKTIME) return null
  // macOS asks once whether Trove may control QuickTime Player. Refused or left unanswered, the script fails and the
  // file is opened the plain way.
  return async () => (await Bun.spawn(['osascript', '-e', QUICKTIME_SCRIPT, path, String(Math.round(second * 1000))], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).exited) === 0
}

async function linuxPlan(path: string, second: number): Promise<Plan> {
  const type = await output(['xdg-mime', 'query', 'filetype', path])
  const entry = type && (await output(['xdg-mime', 'query', 'default', type]))
  const args = entry ? playerArgs(entry, path, second) : null
  // A player installed as a Flatpak has no program of its name to start.
  const program = args && Bun.which(/vlc/i.test(entry) ? 'vlc' : 'mpv')
  return program ? () => start([program, ...args!]) : null
}

/** The program Windows opens files of this extension with. */
export async function windowsDefaultApp(ext: string): Promise<string> {
  const { dlopen, FFIType } = await import('bun:ffi')
  const lib = dlopen('shlwapi.dll', { AssocQueryStringW: { args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } })
  try {
    const out = new Uint16Array(1024)
    const length = new Uint32Array([out.length])
    const ASSOCSTR_EXECUTABLE = 2
    const failed = lib.symbols.AssocQueryStringW(0, ASSOCSTR_EXECUTABLE, Uint16Array.from(`${ext}\0`, (c) => c.charCodeAt(0)), null, out, length)
    return failed ? '' : String.fromCharCode(...out.subarray(0, Math.max(0, length[0]! - 1)))
  } finally {
    lib.close()
  }
}

async function windowsPlan(path: string, second: number): Promise<Plan> {
  const program = await windowsDefaultApp(extname(path))
  const args = program ? playerArgs(program, path, second) : null
  return args ? () => start([program, ...args]) : null
}

const plan = (path: string, second: number) => (process.platform === 'darwin' ? macPlan : process.platform === 'win32' ? windowsPlan : linuxPlan)(path, second)

/**
 * Opens `path` at `second` in its default app when that app can be told the moment. False when it cannot, or when
 * telling it failed: the caller opens the file the plain way.
 */
export async function openAt(path: string, second: number): Promise<boolean> {
  try {
    return (await (await plan(path, second))?.()) ?? false
  } catch {
    return false
  }
}

const told = new Map<string, Promise<boolean>>()
/** Whether opening `path` goes to a moment. Asked once for each kind of file: its app is the same for all of them. */
export function opensAt(path: string): Promise<boolean> {
  const ext = extname(path).toLowerCase()
  let known = told.get(ext)
  if (!known) told.set(ext, (known = plan(path, 1).then((p) => p !== null, () => false)))
  return known
}

/** 75 as "1:15", 3725 as "1:02:05". */
export function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const mm = String(Math.floor(s / 60) % 60)
  const ss = String(s % 60).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}
