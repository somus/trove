/**
 * Trove on Linux and Windows: the same panel in an ordinary window. Nothing stays running between uses: the panel is
 * a process that ends when it is dismissed, and the daemon holds everything else.
 *
 *   trove-app             open the panel, or bring the open one forward
 *   trove-app --settings   open Trove's settings, a window of their own (main-settings.tsx)
 *   trove-app --toggle    close the open panel, or open one. On Linux it is bound to a key in the desktop's keyboard
 *                         settings, the one way to a global shortcut that works on both X11 and Wayland. On Windows
 *                         the installer's Start menu shortcut runs it, and carries the key.
 *   TROVE_FAKE=1          run against the in-memory fake
 *   TROVE_THEME=light|dark
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { render, useGpuixRequired, type NativeRenderer } from '@gpuix/react'
import { trovePaths } from '@trove/core/paths'

import { type Actions, systemActions } from './actions'
import { systemAppearance } from './appearance'
import { getEngine } from './engine-client'
import { pickFolder, usualFolders } from './folders'
import { SHORTCUT_ELSEWHERE } from './platform'
import { loadSettings, saveSettings } from './settings'
import { settingsCommand } from './settings-window'
import { listen, tell } from './single'
import { App, PANEL_HEIGHT, PANEL_WIDTH } from './ui/App'

const dataDir = trovePaths().dataDir
const socket = join(dataDir, 'ui.sock')
const toggle = process.argv.includes('--toggle')

if (await tell(socket, toggle ? 'toggle' : 'show')) process.exit(0)

/** The window's renderer, once the panel has mounted. */
let renderer: NativeRenderer | null = null
/** What the panel has asked of the system and not heard back about: opening a file dismisses the panel first. */
const pending = new Set<Promise<unknown>>()
const tracked = <A extends unknown[], R>(action: (...args: A) => Promise<R>) => (...args: A): Promise<R> => {
  const p = action(...args)
  pending.add(p)
  const done = () => void pending.delete(p)
  p.then(done, done)
  return p
}
const actions: Actions = {
  open: tracked(systemActions.open),
  opensAt: systemActions.opensAt,
  reveal: tracked(systemActions.reveal),
  copy: tracked(systemActions.copy),
  paste: systemActions.paste,
  quickLook: tracked(systemActions.quickLook),
  browse: tracked(systemActions.browse),
  update: systemActions.update,
  login: systemActions.login,
}
const quit = () => {
  rmSync(socket, { force: true })
  // After this turn, so what was asked together with the dismissal has started, and once it is done.
  setTimeout(() => void Promise.allSettled([...pending]).then(() => process.exit(0)), 0)
}
listen(socket, (word) => {
  if (word === 'toggle') quit()
  else renderer?.activateWindow?.()
})

/** Settings are a window of their own, and outlive this one: the panel gives way to them. */
function openSettings(pane?: string) {
  Bun.spawn(settingsCommand(pane), { stdio: ['ignore', 'ignore', 'ignore'], detached: true, windowsHide: true }).unref()
  quit()
}

const settings = loadSettings()
/** Absent once setup was finished or skipped, until it is asked for again in Settings. */
const setup = settings.setupDone && !settings.setupAgain ? undefined : { folders: usualFolders(), again: settings.setupAgain ? 1 : 0, onDone: () => saveSettings({ setupDone: true, setupAgain: false }) }
const appearance = systemAppearance()

function Root() {
  renderer = useGpuixRequired()
  return (
    <App
      connect={getEngine}
      actions={actions}
      appearance={appearance}
      summon={1}
      onOpenSettings={openSettings}
      onDismiss={quit}
      chooseFolder={() => pickFolder(renderer)}
      tiles={settings.tiles}
      onTiles={(tiles) => saveSettings({ tiles })}
      setup={setup}
      started={settings.started}
      onStarted={(started) => saveSettings({ started })}
      hotkey={{ label: SHORTCUT_ELSEWHERE.title, registered: true }}
    />
  )
}

// The same keys and the same look as on a Mac: Tab goes through the kinds, and nothing dims while the field has the keys.
render(<Root />, { title: 'Trove', appName: 'Trove', appId: 'trove', width: PANEL_WIDTH, height: PANEL_HEIGHT, resizable: false, keyboardFocusDim: false, tabNavigation: false })
process.on('SIGTERM', quit)
process.on('SIGINT', quit)
