/**
 * Trove's settings, in a window of their own: an ordinary window that can be resized, moved and left open beside
 * other work. One at a time: a second launch brings the open one forward, on the pane it asks for.
 *
 *   trove-app --settings [--pane general]
 *   --hotkey JSON  started by the Mac panel, which holds the shortcut: it says here what the shortcut is, and on this
 *                  window's socket when that changes, and is asked on stdout to change it. The toolkit takes stdin
 *                  for itself where that is not a terminal, so nothing is said there.
 *   TROVE_FAKE=1   run against the in-memory fake
 */
import { rmSync } from 'node:fs'
import { useEffect, useSyncExternalStore } from 'react'
import { render, useGpuixRequired, type NativeRenderer } from '@gpuix/react'

import { systemActions } from './actions'
import { systemAppearance } from './appearance'
import { getEngine } from './engine-client'
import { pickFolder } from './folders'
import { msg } from './i18n'
import { SHORTCUT_ELSEWHERE, MAC } from './platform'
import { loadSettings, saveSettings } from './settings'
import { CHANGE_HOTKEY, SHOW_SETUP, panelCommand, settingsSocket, type ToSettings } from './settings-window'
import { listen, tell } from './single'
import type { Appearance } from './theme'
import type { HotkeyInfo } from './ui/App'
import { SETTINGS_HEIGHT, SETTINGS_MIN_HEIGHT, SETTINGS_MIN_WIDTH, SETTINGS_WIDTH, SettingsApp } from './ui/SettingsApp'
import { PANES, type Pane } from './ui/SourcesView'

const paneOf = (name: string | undefined) => PANES.find((p) => p === name)
const asked = paneOf(process.argv[process.argv.indexOf('--pane') + 1])
/** What the panel that started this window said of its shortcut. Absent: no panel did. */
const said = process.argv.indexOf('--hotkey')
const fromPanel = said > 0 ? (JSON.parse(process.argv[said + 1]!) as HotkeyInfo) : null
const socket = settingsSocket()

if (await tell(socket, `show ${asked ?? ''}`)) process.exit(0)

type State = { pane: Pane | undefined; asked: number; appearance: Appearance; hotkey: HotkeyInfo | null }
let state: State = {
  pane: asked ?? paneOf(loadSettings().pane),
  asked: 0,
  appearance: systemAppearance(),
  // On a Mac the shortcut is the panel's to say. Elsewhere the system holds it, and the row says where.
  hotkey: MAC ? fromPanel : { label: SHORTCUT_ELSEWHERE.title, registered: true },
}
const listeners = new Set<() => void>()
const setState = (patch: Partial<State>) => {
  state = { ...state, ...patch }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

let renderer: NativeRenderer | null = null
// Before the socket is there: a window that is ended as it opens still takes its socket with it.
process.on('exit', () => rmSync(socket, { force: true }))
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
listen(socket, (word) => {
  // The panel, of its shortcut or of the system's appearance.
  if (word.startsWith('{')) {
    const said = JSON.parse(word) as ToSettings
    return setState({ ...(said.hotkey ? { hotkey: said.hotkey } : {}), ...(said.appearance && !process.env.TROVE_THEME ? { appearance: said.appearance } : {}) })
  }
  const pane = paneOf(word.split(' ')[1])
  if (pane) setState({ pane, asked: state.asked + 1 })
  renderer?.activateWindow?.()
})

/**
 * On a Mac the panel that started this window shows setup. Elsewhere the panel is a window that is opened when
 * wanted: it is told to open on setup, and opened.
 */
const showSetup = MAC
  ? fromPanel
    ? () => void process.stdout.write(`${SHOW_SETUP}\n`)
    : undefined
  : () => {
      saveSettings({ setupAgain: true })
      Bun.spawn(panelCommand(), { stdio: ['ignore', 'ignore', 'ignore'], detached: true, windowsHide: true }).unref()
    }

const onPane = (pane: Pane) => {
  state = { ...state, pane }
  saveSettings({ pane })
}

function Root() {
  const s = useSyncExternalStore(subscribe, () => state)
  const window = useGpuixRequired()
  renderer = window
  // Started from a panel that has just gone, or from a terminal: either way it is what was asked for.
  useEffect(() => window.activateWindow?.(), [window])
  return (
    <SettingsApp
      connect={getEngine}
      actions={systemActions}
      appearance={s.appearance}
      chooseFolder={(prompt) => pickFolder(renderer, prompt)}
      hotkey={s.hotkey}
      onChangeHotkey={fromPanel ? () => void process.stdout.write(`${CHANGE_HOTKEY}\n`) : undefined}
      onShowSetup={showSetup}
      pane={s.pane}
      asked={s.asked}
      onPane={onPane}
    />
  )
}

render(<Root />, { title: msg('window.settingsTitle'), appName: 'Trove', appId: 'trove-settings', width: SETTINGS_WIDTH, height: SETTINGS_HEIGHT, minWidth: SETTINGS_MIN_WIDTH, minHeight: SETTINGS_MIN_HEIGHT, resizable: true, keyboardFocusDim: false })
// The app is one that hides from the Dock; this window is an ordinary one, with its place there while it is open.
if (MAC) (await import('./macos-window')).PanelWindow.setAccessoryPolicy(false)
