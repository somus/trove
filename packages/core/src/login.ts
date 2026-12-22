// Whether Trove starts when the user signs in, and turning that on and off. The system holds the answer, not
// settings.json: a LaunchAgent on macOS, a value under the user's Run key on Windows, the systemd user service
// being enabled on Linux. It is this install that starts, so a run from source has nothing to turn on.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { PACKAGE_DIR } from './paths.ts'

export interface LoginItem {
  /** Null where this run cannot be started at sign-in: one from source, or Linux without a systemd user session. */
  state(): boolean | null
  set(on: boolean): void
}

/** A program run to the end: its exit code and what it wrote. Injected in tests. */
type Run = (cmd: string[]) => { code: number; out: string }

const runProgram: Run = (cmd) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8', windowsHide: true })
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

const AGENT = 'dev.trove.desktop'
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const SERVICE = 'trove.service'
const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const unxml = (s: string) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

/**
 * macOS: a LaunchAgent that starts the app without its panel. launchd reads the folder at login, so writing or
 * removing the file is all it takes. It counts as on only when it starts this copy of the app, not one since moved.
 */
function macItem(execPath: string, home: string): LoginItem {
  const dir = dirname(execPath)
  const app = join(dir, 'trove-app')
  const file = join(home, 'Library', 'LaunchAgents', `${AGENT}.plist`)
  const installed = dir.endsWith('.app/Contents/MacOS') && existsSync(app)
  const starts = () => {
    try {
      const first = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(readFileSync(file, 'utf8'))?.[1]
      return first !== undefined && unxml(first) === app
    } catch {
      return false
    }
  }
  return {
    state: () => (installed ? starts() : null),
    set(on) {
      if (!installed) throw new Error('only an installed Trove can be started at login')
      if (!on) return rmSync(file, { force: true })
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(
        file,
        `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>Label</key>\n\t<string>${AGENT}</string>\n\t<key>ProgramArguments</key>\n\t<array>\n\t\t<string>${xml(app)}</string>\n\t\t<string>--hidden</string>\n\t</array>\n\t<key>RunAtLoad</key>\n\t<true/>\n</dict>\n</plist>\n`,
      )
    },
  }
}

/**
 * Windows: at sign-in a command that needs the daemon starts it when none runs, its output kept in trove.log.
 * conhost --headless keeps a console window from showing.
 */
function windowsItem(execPath: string, run: Run, exists: (path: string) => boolean): LoginItem {
  const exe = win32.join(win32.dirname(execPath), 'trove.exe')
  const installed = /^trove(-app)?\.exe$/i.test(win32.basename(execPath)) && exists(exe)
  return {
    state: () => (installed ? run(['reg.exe', 'query', RUN_KEY, '/v', 'trove']).code === 0 : null),
    set(on) {
      if (!installed) throw new Error('only an installed Trove can be started at sign-in')
      const r = on ? run(['reg.exe', 'add', RUN_KEY, '/v', 'trove', '/t', 'REG_SZ', '/d', `conhost.exe --headless "${exe}" sources`, '/f']) : run(['reg.exe', 'delete', RUN_KEY, '/v', 'trove', '/f'])
      // Taking out a value that is not there fails, and leaves what was asked for.
      if (r.code !== 0 && on) throw new Error(`could not change what starts at sign-in: ${r.out.trim()}`)
    },
  }
}

/**
 * Linux: the user service the installer wrote, enabled or not. A daemon that runs is left running either way.
 * The package's service is the system's and is on for every user, so there one user turns it off by masking it.
 */
function linuxItem(execPath: string, home: string, run: Run): LoginItem {
  const packaged = dirname(execPath) === PACKAGE_DIR
  const unit = join(home, '.config', 'systemd', 'user', SERVICE)
  const session = () => (packaged || existsSync(unit)) && run(['systemctl', '--user', 'show-environment']).code === 0
  return {
    state: () => (session() ? run(['systemctl', '--user', 'is-enabled', SERVICE]).out.trim() === 'enabled' : null),
    set(on) {
      if (!session()) throw new Error('trove is not installed as a systemd user service here')
      const steps = !packaged ? [on ? 'enable' : 'disable'] : on ? ['unmask', 'enable'] : ['disable', 'mask']
      for (const step of steps) {
        const r = run(['systemctl', '--user', step, SERVICE])
        if (r.code !== 0) throw new Error(`could not change the service: ${r.out.trim()}`)
      }
    },
  }
}

export function loginItem(opts: { platform?: NodeJS.Platform; execPath?: string; home?: string; run?: Run; exists?: (path: string) => boolean } = {}): LoginItem {
  const platform = opts.platform ?? process.platform
  const execPath = opts.execPath ?? process.execPath
  const home = opts.home ?? homedir()
  const run = opts.run ?? runProgram
  if (platform === 'darwin') return macItem(execPath, home)
  if (platform === 'win32') return windowsItem(execPath, run, opts.exists ?? existsSync)
  if (platform === 'linux') return linuxItem(execPath, home, run)
  return { state: () => null, set() {
    throw new Error('starting at sign-in is not known for this system')
  } }
}
