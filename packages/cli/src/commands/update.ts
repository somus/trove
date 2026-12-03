// `trove update`: fetch the latest release and put it where this one is installed.
//
// Each platform's archive is the one a person downloads, and it is installed the way they would install it:
// Trove.app is swapped on macOS, and on Linux and Windows the installer inside the archive is run, which already
// installs over an earlier version and restarts the daemon.
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { COMPILED, trovePaths } from '@trove/core/paths'
import { type Release, downloadRelease, latestRelease, newerThan } from '@trove/core/update'
import { VERSION } from '@trove/core/version'
import { clean } from '../format.ts'
import { UsageError, args, runningEngine, withEngine } from './shared.ts'

async function run(command: string[], what: string): Promise<void> {
  const proc = Bun.spawn(command, { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`${what} failed (exit ${code})`)
}

/** The panel of this install, by the path it was started from: another install's panel is left alone. */
const panelPattern = (path: string) => `^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`

/** Closes the panel when it is open, and says whether it was, so it can be opened again as the new version. */
async function closePanel(path: string): Promise<boolean> {
  const proc = Bun.spawn(['pkill', '-f', panelPattern(path)], { stdout: 'ignore', stderr: 'ignore' })
  return (await proc.exited) === 0
}

async function stopDaemon(): Promise<void> {
  const e = await runningEngine()
  if (!e) return
  try {
    await e.shutdown()
  } finally {
    e.close()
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

async function installMac(app: string, archive: string, work: string): Promise<void> {
  const unpacked = join(work, 'unpacked')
  rmSync(unpacked, { recursive: true, force: true })
  await run(['ditto', '-x', '-k', archive, unpacked], 'unpacking the release')
  const next = join(unpacked, 'Trove.app')
  if (!existsSync(join(next, 'Contents', 'MacOS', 'trove'))) throw new Error('the release has no Trove.app in it')
  // The panel goes first: left open, it would start the daemon again while the app is being swapped.
  const panel = await closePanel(join(app, 'Contents', 'MacOS', 'trove-app'))
  await stopDaemon()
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
    throw err
  }
  rmSync(old, { recursive: true, force: true })
  if (panel) await run(['open', app], 'opening Trove')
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
 * waits for this command to end, and writes what it did to a log.
 */
function installWindows(dest: string, archive: string, work: string): string {
  const unpacked = join(work, 'unpacked')
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked, { recursive: true })
  // The tar that comes with Windows reads zips.
  const tar = Bun.spawnSync(['tar', '-xf', archive, '-C', unpacked])
  if (tar.exitCode !== 0) throw new Error(`unpacking the release failed (exit ${tar.exitCode})`)
  const [folder] = readdirSync(unpacked)
  const installer = join(unpacked, folder ?? '', 'install.ps1')
  if (!existsSync(installer)) throw new Error('the release has no install.ps1 in it')
  const log = join(work, 'install.log')
  const quoted = (s: string) => `'${s.replaceAll("'", "''")}'`
  const script = [
    `$panel = [bool](Get-Process trove-app -ErrorAction SilentlyContinue)`,
    `Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue`,
    `& ${quoted(installer)} *> ${quoted(log)}`,
    `if ($panel) { Start-Process ${quoted(join(dest, 'trove-app.exe'))} }`,
  ].join('; ')
  Bun.spawn(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    windowsHide: true,
    detached: true,
  }).unref()
  return log
}

/** The latest release when it is newer than this build, with a line said either way. */
async function newer(): Promise<Release | null> {
  const release = await latestRelease()
  if (newerThan(release.version, VERSION)) return release
  console.log(`trove ${VERSION} is the latest.`)
  return null
}

async function install(): Promise<void> {
  if (!COMPILED) throw new Error('this trove runs from its source: update it with git pull')
  const release = await newer()
  if (!release) return
  const where = installed()
  if (!where) throw new Error(`trove ${release.version} is out, but this trove is not where its installer puts it, so it is not replaced. Download it from ${release.url}`)

  const root = join(trovePaths().dataDir, 'update')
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

  if (where.kind === 'windows') {
    const log = installWindows(where.dest, archive, work)
    console.log(`trove ${release.version} is downloaded and is being installed. What the installer did is written to ${log}`)
    return
  }
  if (where.kind === 'mac') await installMac(where.app, archive, work)
  else await installLinux(where.lib, archive, work)
  rmSync(root, { recursive: true, force: true })
  console.log(`trove is now ${release.version}. What changed: ${release.url}`)
}

export async function update(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { check: { type: 'boolean' } })
  const [action, ...more] = positionals
  if (more.length || (action !== undefined && (values.check || !['on', 'off'].includes(action)))) throw new UsageError('usage: trove update [--check | on | off]')
  if (action) {
    return withEngine(async (e) => {
      const u = await e.updates({ check: action === 'on' })
      console.log(u.check ? 'trove asks GitHub once a day whether there is a new release.' : 'trove does not look for new releases. To look once: trove update --check')
    })
  }
  if (!values.check) return install()
  // Through the daemon, so the app learns of it too.
  return withEngine(async (e) => {
    const u = await e.updates({ now: true })
    if (u.error) throw new Error(`could not ask for the latest release: ${u.error}`)
    if (!u.latest) return console.log(`trove ${clean(u.current)} is the latest.`)
    console.log(`trove ${clean(u.latest.version)} is out (this is ${clean(u.current)}). To install it: trove update\nWhat changed: ${clean(u.latest.url)}`)
  })
}
