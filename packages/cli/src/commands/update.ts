// `trove update`: fetch the latest release and put it where this one is installed.
//
// Each platform's archive is the one a person downloads, and it is installed the way they would install it:
// Trove.app is swapped on macOS, and on Linux and Windows the installer inside the archive is run, which already
// installs over an earlier version and restarts the daemon.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { COMPILED, PACKAGED, trovePaths } from '@trove/core/paths'
import { PACKAGE_UPDATE_COMMAND, type Release, UPDATED_FILE, downloadRelease, latestRelease, newerThan } from '@trove/core/update'
import { VERSION } from '@trove/core/version'
import { clean } from '../format.ts'
import { UsageError, args, engine, runningEngine, withEngine } from './shared.ts'

async function run(command: string[], what: string): Promise<void> {
  const proc = Bun.spawn(command, { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${what} failed (exit ${code})`)
}

/** The panel of this install, by the path it was started from: another install's panel is left alone. */
const panelPattern = (path: string) => `^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`

/** How long a panel that was told to end is waited for before it is ended outright. */
const PANEL_EXIT_MS = 10_000

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Closes the panel when it is open and waits until it is gone, and says whether it was open, so it can be opened
 * again as the new version: `open` on macOS starts nothing while the old one is still there. A search that cannot be
 * made, or a panel that cannot be told to end, stops the install, as the old panel would otherwise be left running
 * beside the new daemon.
 */
async function closePanel(path: string): Promise<boolean> {
  // The pgrep of macOS leaves out its own ancestors unless told not to, and the panel is one: it started the daemon
  // that started this command, or this command itself.
  const proc = Bun.spawn(['pgrep', ...(process.platform === 'darwin' ? ['-a'] : []), '-f', panelPattern(path)], { stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  // 1 is none found.
  if (code > 1) throw new Error(`looking for the open panel failed (pgrep exit ${code}): ${err.trim()}`)
  const pids = out.split('\n').map(Number).filter((pid) => pid > 0)
  // Kept in update.log for an update nobody watched: what was taken for the open panel says why one was left running.
  console.error(pids.length ? `trove: closing the open panel (pid ${pids.join(', ')})` : `trove: no open panel found (${panelPattern(path)})`)
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw new Error(`the open panel (pid ${pid}) could not be closed: ${(e as Error).message}`)
    }
  }
  const until = Date.now() + PANEL_EXIT_MS
  while (pids.some(alive) && Date.now() < until) await Bun.sleep(100)
  for (const pid of pids.filter(alive)) {
    console.error(`trove: the panel (pid ${pid}) did not close in ${PANEL_EXIT_MS / 1000} s and was ended`)
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  while (pids.some(alive) && Date.now() < until + 2000) await Bun.sleep(100)
  return pids.length > 0
}

/** Stops the daemon when one runs, and says whether one did. */
async function stopDaemon(): Promise<boolean> {
  const e = await runningEngine()
  if (!e) return false
  try {
    await e.shutdown()
  } finally {
    e.close()
  }
  return true
}

/** How often an update that installs by itself asks whether the panel is still on screen, and how long it asks for. */
const PANEL_POLL_MS = 30_000
const PANEL_WAIT_MS = 24 * 60 * 60 * 1000

/**
 * Waits for the panel to be off the screen, so that a search is not cut short. False when there is nothing left to
 * do: installing by itself was turned off meanwhile, or the release was installed by hand. With no daemon running
 * there is no panel at work either.
 */
async function panelOutOfUse(version: string): Promise<boolean> {
  const until = Date.now() + PANEL_WAIT_MS
  for (;;) {
    const e = await runningEngine()
    if (!e) return true
    try {
      const u = await e.updates({})
      if (!u.auto || !newerThan(version, u.current)) return false
      if (!u.panelShown) return true
    } finally {
      e.close()
    }
    if (Date.now() > until) throw new Error('the panel stayed on screen for a day')
    await Bun.sleep(PANEL_POLL_MS)
  }
}

/** Where this command runs from, when it is an install this command knows how to replace. */
function installed(): { kind: 'mac'; app: string } | { kind: 'linux'; lib: string } | { kind: 'windows'; dest: string } | null {
  const exe = realpathSync(process.execPath)
  if (process.platform === 'darwin') {
    const m = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe)
    return m ? { kind: 'mac', app: m[1]! } : null
  }
  if (process.platform === 'linux') {
    const lib = join(homedir(), '.local', 'lib', 'trove')
    return existsSync(lib) && exe === join(realpathSync(lib), 'trove') ? { kind: 'linux', lib } : null
  }
  if (process.platform === 'win32') {
    const dest = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'trove')
    return dirname(exe).toLowerCase() === dest.toLowerCase() ? { kind: 'windows', dest } : null
  }
  return null
}

/** `background`: nobody asked for it now, so the panel that was running comes back hidden, and a daemon that ran without one is started again. */
async function installMac(app: string, archive: string, work: string, background: boolean): Promise<void> {
  const unpacked = join(work, 'unpacked')
  rmSync(unpacked, { recursive: true, force: true })
  await run(['ditto', '-x', '-k', archive, unpacked], 'unpacking the release')
  const next = join(unpacked, 'Trove.app')
  if (!existsSync(join(next, 'Contents', 'MacOS', 'trove'))) throw new Error('the release has no Trove.app in it')
  // The panel goes first: left open, it would start the daemon again while the app is being swapped.
  const panel = await closePanel(join(app, 'Contents', 'MacOS', 'trove-app'))
  const daemon = await stopDaemon()
  // What was running runs again whether the new app or the old one is there in the end.
  const again = async () => {
    if (panel) await run(['open', app, ...(background ? ['--args', '--hidden'] : [])], 'opening Trove')
    else if (daemon && background) (await engine()).close()
  }
  // The app in use is moved aside, not written over: a copy that fails half way leaves it to be put back.
  const old = `${app}.old`
  rmSync(old, { recursive: true, force: true })
  renameSync(app, old)
  try {
    try {
      renameSync(next, app)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
      // The data directory is on another volume than the app.
      await run(['ditto', next, app], 'copying the new app')
    }
  } catch (err) {
    rmSync(app, { recursive: true, force: true })
    renameSync(old, app)
    await again().catch(() => {})
    throw err
  }
  rmSync(old, { recursive: true, force: true })
  await again()
}

async function installLinux(lib: string, archive: string, work: string): Promise<void> {
  const unpacked = join(work, 'unpacked')
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked, { recursive: true })
  await run(['tar', '-xzf', archive, '-C', unpacked], 'unpacking the release')
  const [folder] = readdirSync(unpacked)
  const installer = join(unpacked, folder ?? '', 'install.sh')
  if (!existsSync(installer)) throw new Error('the release has no install.sh in it')
  const panel = existsSync(join(lib, 'trove-app')) && (await closePanel(join(lib, 'trove-app')))
  await run(['sh', installer], 'the installer')
  if (panel) {
    Bun.spawn([join(lib, 'trove-app')], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref()
  }
}

/**
 * Windows does not let a running program be written over, and this is one: the installer is started on its own,
 * waits for this command to end, and writes what it did to a log. `background`: as in installMac.
 */
async function installWindows(dest: string, archive: string, work: string, background: boolean): Promise<string> {
  const unpacked = join(work, 'unpacked')
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked, { recursive: true })
  // The tar that comes with Windows reads zips. It is named in full: a trove started from Git Bash would find
  // that shell's tar first, which does not.
  const tar = Bun.spawnSync([join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), '-xf', archive, '-C', unpacked])
  if (tar.exitCode !== 0) throw new Error(`unpacking the release failed (exit ${tar.exitCode})`)
  const [folder] = readdirSync(unpacked)
  const installer = join(unpacked, folder ?? '', 'install.ps1')
  if (!existsSync(installer)) throw new Error('the release has no install.ps1 in it')
  const log = join(work, 'install.log')
  const inner = (s: string) => s.replaceAll("'", "''")
  const quoted = (s: string) => `'${inner(s)}'`
  const app = join(dest, 'trove-app.exe')
  // The daemon is started as it is at sign-in (see install-windows.ps1).
  const again = background
    ? `if ($panel) { Start-Process ${quoted(app)} -ArgumentList '--hidden' } else { Start-Process conhost.exe -WindowStyle Hidden -ArgumentList '--headless "${inner(join(dest, 'trove.exe'))}" sources' }`
    : `if ($panel) { Start-Process ${quoted(app)} }`
  // An installer that stops at an error says so in the log, and what ran before runs again as the version that is
  // there. What was downloaded goes either way; the log stays.
  // In a file, with the mark that has Windows PowerShell read it as UTF-8: a path may have any letter in it.
  const script = join(work, 'install.run.ps1')
  writeFileSync(
    script,
    `\ufeff${[`$panel = [bool](Get-Process trove-app -ErrorAction SilentlyContinue)`, `Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue`, `try { & ${quoted(installer)} *> ${quoted(log)} } catch { $_ | Out-File -Append ${quoted(log)} }`, again, `Remove-Item -Recurse -Force ${quoted(unpacked)}, ${quoted(archive)} -ErrorAction SilentlyContinue`].join('\r\n')}\r\n`,
  )
  // PowerShell does not run without a console, which is what a detached start leaves it. So one with a hidden
  // console starts the one that stays, in a hidden window of its own, and ends.
  const start = `Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File "${inner(script)}"'`
  const proc = Bun.spawn(['powershell.exe', '-NoProfile', '-Command', start], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', windowsHide: true })
  const code = await proc.exited
  if (code !== 0) throw new Error(`starting the installer failed (exit ${code})`)
  return log
}

export class UpdateRunning extends Error {
  constructor(pid: number) {
    super(`another update is being installed (pid ${pid})`)
  }
}

/**
 * Holds the data directory's updates for this process, and returns what lets go of them. Two updates at once (one
 * asked for while the daemon installs the same release by itself) unpack into the same folder, and each clears away
 * what the other is reading. Throws while another one runs. A lock left by a process that is gone is taken over.
 */
export function lockUpdate(dataDir: string): () => void {
  const lock = join(dataDir, 'update.lock')
  for (let tries = 0; ; tries++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
      return () => rmSync(lock, { force: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || tries) throw err
      const pid = Number(readFileSync(lock, 'utf8'))
      if (pid > 0 && pid !== process.pid && alive(pid)) throw new UpdateRunning(pid)
      rmSync(lock, { force: true })
    }
  }
}

/** The latest release when it is newer than this build, with a line said either way. */
async function newer(): Promise<Release | null> {
  const release = await latestRelease()
  if (newerThan(release.version, VERSION)) return release
  console.log(`trove ${VERSION} is the latest.`)
  return null
}

async function install(background = false): Promise<void> {
  if (!COMPILED) throw new Error('this trove runs from its source: update it with git pull')
  const release = await newer()
  if (!release) return
  // What apt installed is apt's to replace: it is in the system's folders, and the package says which version is there.
  if (PACKAGED) return console.log(`trove ${release.version} is out (this is ${VERSION}). This trove was installed as a package, so apt updates it: ${PACKAGE_UPDATE_COMMAND}\nWhat changed: ${release.url}`)
  const where = installed()
  if (!where) throw new Error(`trove ${release.version} is out, but this trove is not where its installer puts it, so it is not replaced. Download it from ${release.url}`)

  const dataDir = trovePaths().dataDir
  mkdirSync(dataDir, { recursive: true })
  let unlock = lockUpdate(dataDir)
  try {
    const root = join(dataDir, 'update')
    const work = join(root, release.version)
    // What an earlier update left behind.
    if (existsSync(root)) for (const name of readdirSync(root)) if (name !== release.version) rmSync(join(root, name), { recursive: true, force: true })
    mkdirSync(work, { recursive: true })
    const tty = process.stderr.isTTY
    let shown = -1
    const archive = await downloadRelease(release, work, {
      onProgress: (p) => {
        const percent = Math.floor((100 * p.received) / p.total)
        if (percent === shown) return
        shown = percent
        if (tty) process.stderr.write(`\rDownloading trove ${release.version}: ${percent}%`)
      },
    })
    if (tty && shown >= 0) process.stderr.write('\n')

    if (background) {
      // Let go of while the panel is in use, which may be for hours: an Install asked for meanwhile goes ahead, and
      // this one finds the release installed when it comes back.
      unlock()
      unlock = () => {}
      if (!(await panelOutOfUse(release.version))) return console.log(`trove ${release.version} is not installed by itself: that was turned off, or it was installed meanwhile.`)
      try {
        unlock = lockUpdate(dataDir)
      } catch (err) {
        if (err instanceof UpdateRunning) return console.log(`trove ${release.version} is not installed by itself: ${err.message}.`)
        throw err
      }
      // An install that ran meanwhile clears away what was downloaded.
      if (!existsSync(archive)) return console.log(`trove ${release.version} is not installed by itself: it was installed meanwhile.`)
      // For the panel of the new version to say once that it was installed. A build that is not that version drops it.
      writeFileSync(join(dataDir, UPDATED_FILE), JSON.stringify({ version: release.version, url: release.url }), { mode: 0o600 })
    }
    await installRelease(release, where, root, work, archive, background)
  } finally {
    unlock()
  }
}

async function installRelease(release: Release, where: NonNullable<ReturnType<typeof installed>>, root: string, work: string, archive: string, background: boolean): Promise<void> {
  if (where.kind === 'windows') {
    const log = await installWindows(where.dest, archive, work, background)
    console.log(`trove ${release.version} is downloaded and is being installed. What the installer did is written to ${log}`)
    return
  }
  if (where.kind === 'mac') await installMac(where.app, archive, work, background)
  else await installLinux(where.lib, archive, work)
  rmSync(root, { recursive: true, force: true })
  console.log(`trove is now ${release.version}. What changed: ${release.url}`)
}

export async function update(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { check: { type: 'boolean' }, background: { type: 'boolean' } })
  const usage = new UsageError('usage: trove update [--check | on | off | auto on | auto off]')
  if (positionals[0] === 'auto') {
    const [, to, ...more] = positionals
    if (more.length || values.check || values.background || (to !== 'on' && to !== 'off')) throw usage
    return withEngine(async (e) => {
      const u = await e.updates({ auto: to === 'on' })
      console.log(u.packaged ? `This trove was installed as a package, so apt installs a new release: ${PACKAGE_UPDATE_COMMAND}` : !u.auto ? 'trove says when a new release is out, and leaves installing it to you: trove update' : u.check ? 'trove installs a new release by itself, while the panel is not in use.' : 'trove installs a new release by itself once it looks for one: trove update on')
    })
  }
  const [action, ...more] = positionals
  if (more.length || (values.check && values.background) || (action !== undefined && (values.check || values.background || !['on', 'off'].includes(action)))) throw usage
  if (action) {
    return withEngine(async (e) => {
      const u = await e.updates({ check: action === 'on' })
      console.log(u.check ? 'trove asks GitHub once a day whether there is a new release.' : 'trove does not look for new releases. To look once: trove update --check')
    })
  }
  if (!values.check) return install(values.background)
  // Through the daemon, so the app learns of it too.
  return withEngine(async (e) => {
    const u = await e.updates({ now: true })
    if (u.error) throw new Error(`could not ask for the latest release: ${u.error}`)
    if (!u.latest) return console.log(`trove ${clean(u.current)} is the latest.`)
    console.log(`trove ${clean(u.latest.version)} is out (this is ${clean(u.current)}). ${u.packaged ? `To install it: ${PACKAGE_UPDATE_COMMAND}` : u.auto && !u.autoError ? 'It is installed by itself while the panel is not in use, or now with: trove update' : 'To install it: trove update'}\nWhat changed: ${clean(u.latest.url)}`)
  })
}
