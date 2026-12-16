/**
 * Trove desktop entry. This process owns the single GPUIX window (shown and
 * hidden through macos-window.ts, never recreated), spawns the Swift hotkey
 * helper, and talks to the engine through engine-client.ts.
 *
 *   bun src/main.tsx                   run against the real engine
 *   TROVE_FAKE=1 bun src/main.tsx      run against the in-memory fake (`bun run dev`)
 *   TROVE_THEME=light|dark             force an appearance
 *   TROVE_BENCH=20                     toggle 20 times, print summon latency and memory, exit
 *   kill -USR1 <pid>                   toggle through the same path as the hotkey
 *   kill -USR2 <pid>                   open Settings through the menu bar item's own entry
 */
import { useSyncExternalStore } from 'react'
import { render } from '@gpuix/react'

import { type Actions, stopQuickLook, systemActions } from './actions'
import { getEngine } from './engine-client'
import { usualFolders } from './folders'
import { HotkeyHelper, type HelperEvent } from './helper'
import { PanelWindow, type ScreenFrame } from './macos-window'
import { HOTKEY_PRESETS, loadSettings, saveSettings } from './settings'
import { MAC } from './platform'
import type { Appearance } from './theme'
import { CHANGE_HOTKEY, SHOW_SETUP, settingsCommand, settingsSocket, type ToSettings } from './settings-window'
import { tell } from './single'
import { App, PANEL_HEIGHT, PANEL_WIDTH, type HotkeyInfo } from './ui/App'

const wallMs = () => performance.timeOrigin + performance.now()
const log = (...args: unknown[]) => console.error('[trove]', ...args)
const forcedTheme = process.env.TROVE_THEME as Appearance | undefined

// ---------- state shared with React ----------

type State = { summon: number; shown: boolean; appearance: Appearance; pauseToggle: number; hotkey: HotkeyInfo; setupAgain: number }
const settings = loadSettings()
let state: State = {
  summon: 0,
  shown: false,
  appearance: forcedTheme ?? 'dark',
  pauseToggle: 0,
  hotkey: { label: HOTKEY_PRESETS[settings.hotkey]!.label, registered: true },
  setupAgain: 0,
}
const listeners = new Set<() => void>()
function setState(patch: Partial<State>) {
  state = { ...state, ...patch }
  for (const l of listeners) l()
  if (patch.hotkey || patch.appearance) saySettings(patch)
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

// ---------- window ----------

let panel: PanelWindow | null = null
let visible = false
let pendingSummonAt: number | null = null
let launchedAt = 0
const latencies: number[] = []

function show(screen: ScreenFrame | undefined, t: number) {
  if (!panel) return
  if (screen) panel.centerOn(screen, PANEL_WIDTH, PANEL_HEIGHT)
  panel.show()
  visible = true
  pendingSummonAt = t
  setState({ summon: state.summon + 1, shown: true })
}

function hide() {
  if (!panel || !visible) return
  panel.hide()
  visible = false
  setState({ shown: false })
}

function onPainted(summon: number) {
  if (summon !== state.summon || pendingSummonAt === null) return
  const ms = wallMs() - pendingSummonAt
  pendingSummonAt = null
  latencies.push(ms)
  if (benchRuns > 0) log(`summon #${summon} painted ${ms.toFixed(1)} ms after hotkey`)
}

// ---------- helper ----------

let lastScreen: ScreenFrame | undefined
const helper = new HotkeyHelper(HOTKEY_PRESETS[settings.hotkey]!, onHelperEvent)

function onHelperEvent(e: HelperEvent) {
  switch (e.type) {
    case 'ready':
      lastScreen = e.screen
      sayLogin()
      if (!forcedTheme) setState({ appearance: e.dark ? 'dark' : 'light' })
      setState({ hotkey: { ...state.hotkey, registered: e.hotkeyRegistered } })
      if (!e.hotkeyRegistered) log(`hotkey ${state.hotkey.label} could not be registered`)
      if (benchRuns > 0) runBench()
      // Started at login (--hidden): stay out of the way until the shortcut or the menu asks.
      else if (!process.argv.includes('--hidden')) {
        show(e.screen, wallMs())
        launchedAt = wallMs()
      }
      break
    case 'hotkey':
      lastScreen = e.screen
      if (visible) hide()
      else show(e.screen, e.t)
      break
    case 'showSearch':
      show(e.screen, e.t)
      break
    case 'showSources':
      openSettings()
      break
    case 'togglePause':
      setState({ pauseToggle: state.pauseToggle + 1 })
      break
    case 'toggleLogin':
      try {
        actions.login.set(!actions.login.state())
      } catch (err) {
        console.error('[trove] start at login:', err)
        sayLogin()
      }
      break
    case 'menu':
      sayLogin()
      break
    case 'hotkeyRegistered':
      setState({ hotkey: { ...state.hotkey, registered: e.ok } })
      break
    case 'appActivated':
      // Another app took focus: get out of the way. The helper activates itself
      // for the folder picker, which must not count.
      // The launching app is often reactivated just after launch; ignore that.
      if (visible && e.pid !== process.pid && e.pid !== helper.pid && wallMs() - launchedAt > 1000) {
        panel?.hide()
        visible = false
        setState({ shown: false })
      }
      break
    case 'appearance':
      if (!forcedTheme) setState({ appearance: e.dark ? 'dark' : 'light' })
      break
    case 'screen':
      lastScreen = e.screen
      break
    case 'quit':
      quit()
      break
    case 'folderChosen':
      break
  }
}

const iconOf = (ext: string) => helper.icon(ext)

// ---------- settings ----------

/** The settings window this panel started, while it is open: a process of its own, which this one tells of the shortcut. */
let settingsWindow: Bun.Subprocess<'ignore', 'pipe', 'inherit'> | null = null

const saySettings = (said: ToSettings) => void (settingsWindow && tell(settingsSocket(), JSON.stringify(said)))

function openSettings(pane?: string) {
  hide()
  // With a window open already, a second launch brings it forward on the pane asked for, and ends.
  if (settingsWindow) return void Bun.spawn(settingsCommand(pane), { stdio: ['ignore', 'ignore', 'ignore'] })
  const opened = Bun.spawn([...settingsCommand(pane), '--hotkey', JSON.stringify(state.hotkey)], { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit' })
  settingsWindow = opened
  void opened.exited.then(() => {
    if (settingsWindow === opened) settingsWindow = null
  })
  void (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of opened.stdout) {
      const said = decoder.decode(chunk)
      if (said.includes(CHANGE_HOTKEY)) changeHotkey()
      if (said.includes(SHOW_SETUP)) showSetup()
    }
  })()
}

async function chooseFolder(): Promise<string | null> {
  // runModal puts the open panel below the status window level, so step aside.
  hide()
  const path = await helper.chooseFolder()
  show(lastScreen, wallMs())
  return path
}

function changeHotkey() {
  settings.hotkey = (settings.hotkey + 1) % HOTKEY_PRESETS.length
  const preset = HOTKEY_PRESETS[settings.hotkey]!
  saveSettings({ hotkey: settings.hotkey })
  setState({ hotkey: { label: preset.label, registered: true } })
  helper.send({ cmd: 'setHotkey', key: preset.key, modifiers: preset.modifiers })
}

/** Setup again, asked for in Settings: the panel comes up on it. */
function showSetup() {
  setState({ setupAgain: state.setupAgain + 1 })
  show(lastScreen, wallMs())
}

const setupFolders = usualFolders()
const setupDone = () => saveSettings({ setupDone: true })

function quit() {
  stopQuickLook()
  helper.kill()
  settingsWindow?.kill()
  process.exit(0)
}

// ---------- benchmark ----------

const benchRuns = Number(process.env.TROVE_BENCH ?? 0)

async function runBench() {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const footprint = (pid: number) =>
    Bun.spawnSync(['footprint', String(pid)]).stdout.toString().match(/Footprint:\s*([\d.]+\s*[KMG]B)/)?.[1] ?? 'n/a'
  await sleep(1500)
  const idle = { ui: footprint(process.pid), helper: footprint(helper.pid) }
  for (let i = 0; i < benchRuns; i++) {
    helper.send({ cmd: 'simulateHotkey' }) // show
    await sleep(350)
    helper.send({ cmd: 'simulateHotkey' }) // hide
    await sleep(250)
  }
  helper.send({ cmd: 'simulateHotkey' })
  await sleep(600)
  const shown = { ui: footprint(process.pid), helper: footprint(helper.pid) }
  const s = [...latencies].sort((a, b) => a - b)
  const q = (p: number) => +s[Math.min(s.length - 1, Math.floor(p * s.length))]!.toFixed(1)
  console.log(JSON.stringify({ summonLatencyMs: { n: s.length, min: q(0), p50: q(0.5), p90: q(0.9), max: q(1) }, footprint: { idle, shown } }, null, 2))
  quit()
}

// ---------- mount ----------

const onPausedChange = (paused: boolean) => helper.send({ cmd: 'setPaused', paused })
/** The menu shows what is so: it is told when it opens, and when the panel or the menu changes it. */
const sayLogin = () => helper.send({ cmd: 'setLogin', on: systemActions.login.state() })
const actions: Actions = {
  ...systemActions,
  login: {
    state: systemActions.login.state,
    set(on) {
      systemActions.login.set(on)
      sayLogin()
    },
  },
}

function Root() {
  const s = useSyncExternalStore(subscribe, () => state)
  return (
    <App
      connect={getEngine}
      actions={actions}
      appearance={s.appearance}
      glass={MAC}
      summon={s.summon}
      shown={s.shown}
      onOpenSettings={openSettings}
      onDismiss={hide}
      chooseFolder={chooseFolder}
      iconOf={iconOf}
      tiles={settings.tiles}
      onTiles={(tiles) => saveSettings({ tiles })}
      pauseToggle={s.pauseToggle}
      onPausedChange={onPausedChange}
      hotkey={s.hotkey}
      onChangeHotkey={changeHotkey}
      setup={settings.setupDone && !s.setupAgain ? undefined : { folders: setupFolders, again: s.setupAgain, onDone: setupDone }}
      started={settings.started}
      onStarted={(started) => saveSettings({ started })}
      onPainted={onPainted}
    />
  )
}

render(<Root />, {
  title: 'Trove',
  appName: 'Trove',
  width: PANEL_WIDTH,
  height: PANEL_HEIGHT,
  resizable: false,
  titlebarTransparent: true,
  windowBackground: 'blurred',
  show: false, // hidden until summoned
  focus: false,
  keyboardFocusDim: false,
  tabNavigation: false,
})

panel = PanelWindow.attach()
if (!panel) throw new Error('GPUI window not found')
PanelWindow.setAccessoryPolicy(true) // no Dock icon, no menu bar; can float over full-screen Spaces
panel.configureAsPanel()
// Dev affordance: `kill -USR1 <pid>` goes through the same path as the hotkey.
process.on('SIGUSR1', () => helper.send({ cmd: 'simulateHotkey' }))
// And USR2 through the same path as Settings… in the menu bar, the second entry of its menu.
process.on('SIGUSR2', () => helper.send({ cmd: 'simulateMenu', index: 1 }))
process.on('SIGTERM', quit)
process.on('SIGINT', quit)
process.on('exit', () => (helper.kill(), settingsWindow?.kill()))
