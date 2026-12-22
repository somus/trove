import { afterEach, describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loginItem } from './login.ts'

let dir: string | undefined
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))
const temp = () => (dir = mkdtempSync(join(tmpdir(), 'trove-login-')))

describe('starting at sign-in', () => {
  // The Mac's is told by the path of the app, with the slashes of a Mac: not something to make up on Windows.
  const onMac = it.skipIf(process.platform === 'win32')
  onMac('on a Mac writes a LaunchAgent that starts this copy of the app without its panel, and takes it away again', () => {
    const home = temp()
    const bin = join(home, 'Apps & more', 'Trove.app', 'Contents', 'MacOS')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'trove-app'), '')
    chmodSync(join(bin, 'trove-app'), 0o755)
    const file = join(home, 'Library', 'LaunchAgents', 'dev.trove.desktop.plist')
    // Asked from the command or from the panel, the app is what starts.
    for (const exe of ['trove', 'trove-app']) {
      const item = loginItem({ platform: 'darwin', execPath: join(bin, exe), home })
      expect(item.state()).toBe(false)
      item.set(true)
      expect(item.state()).toBe(true)
      const plist = readFileSync(file, 'utf8')
      expect(plist).toContain(`<string>${join(bin, 'trove-app').replace('&', '&amp;')}</string>\n\t\t<string>--hidden</string>`)
      expect(plist).toContain('<key>RunAtLoad</key>\n\t<true/>')
      item.set(false)
      expect(existsSync(file)).toBe(false)
      item.set(false)
      expect(item.state()).toBe(false)
    }
  })

  onMac('on a Mac an agent for a copy of the app that is elsewhere does not count, and a run from source has nothing to turn on', () => {
    const home = temp()
    const bin = join(home, 'Trove.app', 'Contents', 'MacOS')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'trove-app'), '')
    const item = loginItem({ platform: 'darwin', execPath: join(bin, 'trove'), home })
    item.set(true)
    writeFileSync(join(home, 'Library', 'LaunchAgents', 'dev.trove.desktop.plist'), readFileSync(join(home, 'Library', 'LaunchAgents', 'dev.trove.desktop.plist'), 'utf8').replace('Trove.app', 'Old.app'))
    expect(item.state()).toBe(false)
    const source = loginItem({ platform: 'darwin', execPath: '/opt/homebrew/bin/bun', home })
    expect(source.state()).toBe(null)
    expect(() => source.set(true)).toThrow('installed')
  })

  it('on Windows it is a value under the Run key of the user that starts the daemon with no console', () => {
    const calls: string[][] = []
    let there = false
    const run = (cmd: string[]) => {
      calls.push(cmd)
      if (cmd[1] === 'add') there = true
      if (cmd[1] === 'delete') there = false
      return { code: cmd[1] === 'query' && !there ? 1 : 0, out: '' }
    }
    const execPath = 'C:\\Users\\A B\\AppData\\Local\\Programs\\trove\\trove-app.exe'
    const item = loginItem({ platform: 'win32', execPath, run, exists: () => true })
    expect(item.state()).toBe(false)
    item.set(true)
    expect(calls.at(-1)).toEqual(['reg.exe', 'add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'trove', '/t', 'REG_SZ', '/d', 'conhost.exe --headless "C:\\Users\\A B\\AppData\\Local\\Programs\\trove\\trove.exe" sources', '/f'])
    expect(item.state()).toBe(true)
    item.set(false)
    expect(item.state()).toBe(false)
    expect(loginItem({ platform: 'win32', execPath: 'C:\\tools\\bun\\bun.exe', run, exists: () => true }).state()).toBe(null)
  })

  it('on Linux it is the user service enabled or not, and nothing where there is no service', () => {
    const home = temp()
    const calls: string[] = []
    let enabled = true
    const run = (cmd: string[]) => {
      calls.push(cmd.slice(2).join(' '))
      if (cmd[2] === 'enable') enabled = true
      if (cmd[2] === 'disable') enabled = false
      return { code: 0, out: cmd[2] === 'is-enabled' ? (enabled ? 'enabled\n' : 'disabled\n') : '' }
    }
    const item = loginItem({ platform: 'linux', home, run })
    expect(item.state()).toBe(null)
    expect(() => item.set(true)).toThrow('systemd')
    mkdirSync(join(home, '.config', 'systemd', 'user'), { recursive: true })
    writeFileSync(join(home, '.config', 'systemd', 'user', 'trove.service'), '')
    expect(item.state()).toBe(true)
    item.set(false)
    expect(calls.at(-1)).toBe('disable trove.service')
    expect(item.state()).toBe(false)
    item.set(true)
    expect(item.state()).toBe(true)
  })

  it('on Linux the package\'s service, which is on for every user, is masked by the one who turns it off', () => {
    const calls: string[] = []
    let state = 'enabled'
    const run = (cmd: string[]) => {
      calls.push(cmd.slice(2).join(' '))
      if (cmd[2] === 'mask') state = 'masked'
      if (cmd[2] === 'unmask') state = 'enabled'
      return { code: 0, out: cmd[2] === 'is-enabled' ? `${state}\n` : '' }
    }
    const item = loginItem({ platform: 'linux', execPath: '/usr/lib/trove/trove', home: temp(), run })
    expect(item.state()).toBe(true)
    item.set(false)
    expect(calls.slice(-2)).toEqual(['disable trove.service', 'mask trove.service'])
    expect(item.state()).toBe(false)
    item.set(true)
    expect(calls.slice(-2)).toEqual(['unmask trove.service', 'enable trove.service'])
    expect(item.state()).toBe(true)
  })
})
