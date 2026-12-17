/**
 * Side effects on files, injected into the UI so tests never open anything.
 * Each method rejects with a readable message when the command fails.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type LoginItem, loginItem } from '@trove/core/login'
import { COMPILED, nativeDir, trovePaths } from '@trove/core/paths'
import { pathToFileURL } from 'node:url'
import { msg } from './i18n'
import { openAt, opensAt } from './moments'

export interface Actions {
  /** Open with the default app, at `second` of a recording or a video when that app can be told the moment. */
  open(path: string, second?: number): Promise<void>
  /** Whether `open` can start a recording or a video at a moment: its default app is one that can be told. */
  opensAt(path: string): Promise<boolean>
  /** Reveal in Finder. */
  reveal(path: string): Promise<void>
  /** Put text on the general pasteboard. */
  copy(text: string): Promise<void>
  /** The text on the general pasteboard. */
  paste(): Promise<string>
  /** Quick Look preview, at the moment of a recording or a video or the page of a PDF that was found. */
  quickLook(path: string, place?: { second?: number; page?: number }): Promise<void>
  /** Open a web page in the browser. */
  browse(url: string): Promise<void>
  /** Install the latest release with `trove update`, which closes this panel and opens the new one. */
  update(): Promise<void>
  /** Whether Trove starts when the user signs in. Its state is null where this run cannot be: one from source. */
  login: LoginItem
}

async function run(cmd: string[], input?: string): Promise<void> {
  const proc = Bun.spawn(cmd, { stdin: input === undefined ? 'ignore' : 'pipe', stdout: 'ignore', stderr: 'pipe', windowsHide: true })
  if (input !== undefined && proc.stdin) {
    proc.stdin.write(input)
    await proc.stdin.end()
  }
  const code = await proc.exited
  if (code !== 0) {
    const err = (await new Response(proc.stderr).text()).trim()
    throw new Error(err.split('\n')[0] || msg('action.error.exited', { command: cmd[0]!, code: String(code) }))
  }
}

/** The first second is the start: nothing to be told. */
const atMoment = async (path: string, second: number | undefined, plain: () => Promise<void>) => {
  if (second === undefined || second < 1 || !(await openAt(path, second))) await plain()
}

let quickLookProc: ReturnType<typeof Bun.spawn> | null = null

/** The `trove` beside this panel in a build. It outlives the panel, which it closes. */
const login = loginItem()
const update = async () => {
  if (!COMPILED) throw new Error(msg('action.error.fromSource'))
  const trove = join(dirname(process.execPath), process.platform === 'win32' ? 'trove.exe' : 'trove')
  // What it says goes to a file, not a pipe to this panel: the panel is gone before the command is done. A file of
  // its own: the daemon's installer may be running too, and the two wrote over each other's lines in one.
  const log = join(trovePaths().dataDir, 'update-panel.log')
  const proc = Bun.spawn([trove, 'update'], { stdin: 'ignore', stdout: 'ignore', stderr: Bun.file(log), windowsHide: true, detached: true })
  const code = await proc.exited
  if (code !== 0) throw new Error((await Bun.file(log).text().catch(() => '')).trim().split('\n').at(-1)?.replace(/^trove: /, '') || msg('action.error.exited', { command: 'trove update', code: String(code) }))
}

const macActions: Actions = {
  open: (path, second) => atMoment(path, second, () => run(['open', path])),
  opensAt,
  reveal: (path) => run(['open', '-R', path]),
  copy: (text) => run(['pbcopy'], text),
  paste: () => new Response(Bun.spawn(['pbpaste'], { stdin: 'ignore', stderr: 'ignore' }).stdout).text(),
  async quickLook(path, place) {
    // Either keeps running while its preview window is open; one at a time.
    quickLookProc?.kill()
    // qlmanage starts at the beginning. Trove's own helper shows the same panel and tells it where to go.
    const helper = join(nativeDir(), 'ocr-helper')
    const at = (place?.second ?? 0) >= 1 ? ['--at', String(place!.second)] : (place?.page ?? 1) > 1 ? ['--page', String(place!.page)] : null
    quickLookProc = Bun.spawn(at && existsSync(helper) ? [helper, '--preview', path, ...at] : ['qlmanage', '-p', path], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  },
  browse: (url) => run(['open', url]),
  update,
  login,
}

/** The clipboard tool of the session: Wayland's or X11's. Neither is part of a desktop, so a missing one is said. */
const clipboard = (read: boolean): string[] => (process.env.WAYLAND_DISPLAY ? [read ? 'wl-paste' : 'wl-copy', ...(read ? ['--no-newline'] : [])] : ['xclip', '-selection', 'clipboard', ...(read ? ['-o'] : [])])
const needsTool = (e: unknown) => {
  const tool = process.env.WAYLAND_DISPLAY ? 'wl-clipboard' : 'xclip'
  return new Error(e instanceof Error && !/ENOENT|not found/i.test(e.message) ? msg('action.error.clipboardToolDetail', { tool, error: e.message }) : msg('action.error.clipboardTool', { tool }))
}

const linuxActions: Actions = {
  open: (path, second) => atMoment(path, second, () => run(['xdg-open', path])),
  opensAt,
  // The file managers of GNOME, KDE and others answer this call by opening the folder with the file selected.
  reveal: (path) =>
    run(['dbus-send', '--session', '--print-reply', '--dest=org.freedesktop.FileManager1', '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1.ShowItems', `array:string:${pathToFileURL(path).href}`, 'string:']).catch(() => run(['xdg-open', dirname(path)])),
  copy: async (text) => {
    try {
      // xclip keeps running to serve the selection: it is not waited for.
      if (process.env.WAYLAND_DISPLAY) return await run(clipboard(false), text)
      const proc = Bun.spawn(clipboard(false), { stdin: 'pipe', stdout: 'ignore', stderr: 'ignore' })
      proc.stdin.write(text)
      await proc.stdin.end()
      proc.unref()
    } catch (e) {
      throw needsTool(e)
    }
  },
  paste: async () => {
    try {
      return await new Response(Bun.spawn(clipboard(true), { stdin: 'ignore', stderr: 'ignore' }).stdout).text()
    } catch (e) {
      throw needsTool(e)
    }
  },
  // There is no Quick Look: the file is opened.
  quickLook: (path) => run(['xdg-open', path]),
  browse: (url) => run(['xdg-open', url]),
  update,
  login,
}

/** PowerShell with text in and out as UTF-8, which it does not use by itself. */
const powershell = (script: string) => ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `[Console]::InputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`]

/**
 * Explorer opens a file with its app and a folder in a window. Not hidden like the rest, and its exit code says
 * nothing. It is waited for: it ends as soon as it has passed the request on, and dies with the panel before that.
 */
const explorer = async (arg: string) => void (await Bun.spawn(['explorer.exe', arg], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).exited)

const windowsActions: Actions = {
  open: (path, second) => atMoment(path, second, () => explorer(path)),
  opensAt,
  reveal: (path) => explorer(`/select,${path}`),
  copy: (text) => run(powershell('Set-Clipboard -Value ([Console]::In.ReadToEnd())'), text),
  paste: () => new Response(Bun.spawn(powershell('[Console]::Out.Write((Get-Clipboard -Raw))'), { stdin: 'ignore', stderr: 'ignore', windowsHide: true }).stdout).text(),
  // There is no Quick Look: the file is opened.
  quickLook: explorer,
  browse: explorer,
  update,
  login,
}

export const systemActions: Actions = process.platform === 'darwin' ? macActions : process.platform === 'win32' ? windowsActions : linuxActions

export function stopQuickLook() {
  quickLookProc?.kill()
  quickLookProc = null
}
