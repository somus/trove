// Drives the real windows of this system through GPUIX automation, against the fake engine and a data directory of
// its own: the panel searches and opens Settings, and Settings are a window of their own, one at a time.
//   bun scripts/window-check.ts                      from source
//   bun scripts/window-check.ts <path to trove-app>  a compiled app
// Prints a line to a check, `ok` or `FAIL`, and exits non-zero when one failed. WINDOW_SHOTS names a folder for
// pictures of the windows. On Linux it needs a display: `xvfb-run -a` with a software Vulkan driver will do.
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { launch } from '@gpuix/react/automation'

import { settingsSocket } from '../src/settings-window'
import { tell } from '../src/single'

const MAC = process.platform === 'darwin'
const MOD = MAC ? 'cmd' : 'ctrl'
const binary = process.argv[2] && path.resolve(process.argv[2])
const src = path.resolve(import.meta.dir, '../src')
const dataDir = mkdtempSync(path.join(tmpdir(), 'trove-window-check-'))
// The socket is found the way the windows find it.
process.env.TROVE_DATA_DIR = dataDir
const env = { TROVE_FAKE: '1', GPUIX_BACKGROUND: '1', TROVE_DATA_DIR: dataDir }
const shots = process.env.WINDOW_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const panelCommand = binary ? [binary] : ['bun', path.join(src, MAC ? 'main.tsx' : 'main-window.tsx')]
const settingsCommand = binary ? [binary, '--settings'] : ['bun', path.join(src, 'main-settings.tsx'), '--settings']
const start = (command: string[], args: string[] = []) => launch({ command: command[0]!, args: [...command.slice(1), ...args], cwd: dataDir, env })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => Promise<boolean> | boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await Promise.resolve().then(ok).catch(() => false)) return true
  return false
}
/** The settings windows of this run: the one the panel starts is not a child of this script. */
const settingsPids = () => {
  // Windows has no pgrep: its own list of processes, by the last word every settings window is started with.
  if (process.platform === 'win32') {
    const ask = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--settings*' -and $_.Name -ne 'powershell.exe' -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { $_.ProcessId }`
    return Bun.spawnSync(['powershell', '-NoProfile', '-Command', ask]).stdout.toString().split(/\r?\n/).filter(Boolean).map(Number)
  }
  return Bun.spawnSync(['pgrep', '-f', settingsCommand.join(' ')]).stdout.toString().split('\n').filter(Boolean).map(Number)
}
let failed = 0
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`)
}
const shot = async (app: Awaited<ReturnType<typeof start>>, name: string) => {
  if (shots) await app.screenshot({ path: path.join(shots, `${process.platform}-${binary ? 'compiled' : 'source'}-${name}.png`) }).catch((e) => console.log(`no picture of ${name}: ${e}`))
}

console.log(`${process.platform} ${process.arch}, ${binary ?? 'from source'}`)

// ---------- the panel ----------
const panel = await start(panelCommand)
check('the panel opens', await until(async () => (await panel.getByTestId('query').count()) === 1, 30_000))
await panel.getByTestId('query').fill('budget')
check('a search shows results', await until(async () => (await panel.getByTestId('preview-title').count()) === 1))
await shot(panel, 'panel')
await panel.getByTestId('query').press(`${MOD}-,`)
check(`${MOD}-, opens Settings, a process of their own`, await until(() => tell(settingsSocket(), 'show indexing')), `${settingsPids().length} running`)
for (const pid of settingsPids()) process.kill(pid)
check('that window closes', await until(() => settingsPids().length === 0 && !existsSync(settingsSocket())), `${settingsPids().length} running, socket ${existsSync(settingsSocket()) ? 'left' : 'gone'}`)
if (MAC) {
  // The menu bar's Settings entry, run through the item itself: USR2 asks the panel's helper for that.
  const panelPid = Number(Bun.spawnSync(['pgrep', '-f', `${panelCommand.join(' ')}$`]).stdout.toString().split('\n')[0])
  process.kill(panelPid, 'SIGUSR2')
  check("the menu bar's Settings entry opens them", await until(() => tell(settingsSocket(), 'show general')), `${settingsPids().length} running`)
  for (const pid of settingsPids()) process.kill(pid)
  check('and that window closes', await until(() => settingsPids().length === 0 && !existsSync(settingsSocket())))
}
await panel.close().catch(() => {})

// ---------- Settings ----------
const settings = await start(settingsCommand)
const title = () => settings.getByTestId('pane-title').textContent()
check('Settings open', await until(async () => (await settings.getByTestId('sources-view').count()) === 1, 30_000))
check('on Sources, with its folders', await until(async () => (await title()) === 'Sources' && (await settings.getByTestId('source-1').count()) === 1))
await settings.getByTestId('find-setting').press(`${MOD}-3`)
check(`${MOD}-3 opens the third pane`, await until(async () => (await title()) === 'Indexing'), await title())
await settings.getByTestId('find-setting').press('down')
check('the down arrow goes to the next pane', await until(async () => (await title()) === 'Exclusions'), await title())
await settings.getByTestId('tab-sources').click()
await until(async () => (await title()) === 'Sources')
await settings.getByTestId('pause').click()
check('a click pauses indexing', await until(async () => (await settings.getByTestId('pause').textContent()) === 'Resume Indexing'))
await settings.getByTestId('find-setting').fill('fan')
check('typing finds a setting', await until(async () => (await settings.getByTestId('found-0').count()) === 1))
await settings.getByTestId('find-setting').fill('')
await shot(settings, 'settings')

const second = Bun.spawn([...settingsCommand, '--pane', 'devices'], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'ignore'] })
const code = await Promise.race([second.exited, sleep(5000).then(() => null)])
if (code === null) second.kill()
check('a second launch ends at once', code === 0, `exit ${code}`)
check('and the open window goes to the pane it asked for', await until(async () => (await title()) === 'Devices'), await title())
check('one settings window is running', settingsPids().length === 1, String(settingsPids().length))
await shot(settings, 'settings-devices')
await settings.close().catch(() => {})
for (const pid of settingsPids()) process.kill(pid)
check('its socket goes with it', await until(() => !existsSync(settingsSocket())))

console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
