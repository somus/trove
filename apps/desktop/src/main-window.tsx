/**
 * Trove on Linux and Windows: the same panel in an ordinary window. Nothing stays running between uses: the panel is
 * a process that ends when it is dismissed, and the daemon holds everything else.
 *
 *   trove-app             open the panel, or bring the open one forward
 *   trove-app --toggle    close the open panel, or open one. On Linux it is bound to a key in the desktop's keyboard
 *                         settings, the one way to a global shortcut that works on both X11 and Wayland. On Windows
 *                         the installer's Start menu shortcut runs it, and carries the key.
 *   TROVE_FAKE=1          run against the in-memory fake
 *   TROVE_THEME=light|dark
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { useSyncExternalStore } from 'react'
import { render, useGpuixRequired, type NativeRenderer } from '@gpuix/react'
import { trovePaths } from '@trove/core/paths'

import { type Actions, systemActions } from './actions'
import { getEngine } from './engine-client'
import { usualFolders } from './folders'
import { loadSettings, saveSettings } from './settings'
import type { Appearance } from './theme'
import { PANES } from './ui/SourcesView'
import { App, PANEL_HEIGHT, PANEL_WIDTH, type View } from './ui/App'

const dataDir = trovePaths().dataDir
const socket = join(dataDir, 'ui.sock')
const toggle = process.argv.includes('--toggle')

/** Tells the open panel what was asked. False when there is none. */
const tellOpenPanel = (word: string) =>
  new Promise<boolean>((resolve) => {
    if (!existsSync(socket)) return resolve(false)
    const none = () => resolve(false)
    Bun.connect({ unix: socket, socket: { open: (s) => void (s.write(word), s.end(), resolve(true)), data() {}, error: none, connectError: none } }).catch(none)
    setTimeout(none, 1000)
  })

if (await tellOpenPanel(toggle ? 'toggle' : 'show')) process.exit(0)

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
mkdirSync(dataDir, { recursive: true, mode: 0o700 })
rmSync(socket, { force: true }) // left by a panel that was killed
Bun.listen({
  unix: socket,
  socket: {
    data(_s, word) {
      if (word.toString() === 'toggle') quit()
      else renderer?.activateWindow?.()
    },
  },
})

const WINDOWS = process.platform === 'win32'

/** GNOME's setting, which KDE and others mirror, or the app theme of Windows; dark when nothing says. */
function systemAppearance(): Appearance {
  try {
    if (WINDOWS) {
      const theme = Bun.spawnSync(['reg', 'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'], { timeout: 500, windowsHide: true }).stdout.toString()
      return /0x1/.test(theme) ? 'light' : 'dark'
    }
    const scheme = Bun.spawnSync(['gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme'], { timeout: 500 }).stdout.toString()
    return /default|light/.test(scheme) ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

/**
 * The desktop's own folder dialog: GNOME's zenity or KDE's kdialog, whichever is installed. The toolkit's picker
 * goes through the desktop portal, which a bare window manager does not run, so it is the last one tried.
 */
async function chooseFolder(): Promise<string | null> {
  for (const cmd of WINDOWS ? [] : [['zenity', '--file-selection', '--directory', '--title=Add Folder'], ['kdialog', '--getexistingdirectory', process.env.HOME ?? '/']]) {
    if (!Bun.which(cmd[0]!)) continue
    const proc = Bun.spawn(cmd, { stdin: 'ignore', stderr: 'ignore' })
    const path = (await new Response(proc.stdout).text()).trim()
    // A cancelled dialog exits non-zero with nothing printed.
    return (await proc.exited) === 0 && path ? path : null
  }
  return (await renderer?.promptForPaths?.({ directories: true, prompt: 'Add Folder' }))?.[0] ?? null
}

const settings = loadSettings()
/** Absent once setup was finished or skipped. */
const setup = settings.setupDone
  ? undefined
  : {
      folders: usualFolders(),
      onDone: () => {
        settings.setupDone = true
        saveSettings(settings)
      },
    }
const onTiles = (tiles: number) => {
  settings.tiles = tiles
  saveSettings(settings)
}
const onPane = (pane: string) => {
  settings.pane = pane
  saveSettings(settings)
}

let view: View = 'search'
const listeners = new Set<() => void>()
const setView = (next: View) => {
  view = next
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const appearance = (process.env.TROVE_THEME as Appearance | undefined) ?? systemAppearance()

function Root() {
  const current = useSyncExternalStore(subscribe, () => view)
  renderer = useGpuixRequired()
  return (
    <App
      connect={getEngine}
      actions={actions}
      appearance={appearance}
      summon={1}
      view={current}
      onViewChange={setView}
      onDismiss={quit}
      chooseFolder={chooseFolder}
      tiles={settings.tiles}
      onTiles={onTiles}
      pane={PANES.find((p) => p === settings.pane)}
      onPane={onPane}
      setup={setup}
      hotkey={{ label: WINDOWS ? 'Ctrl+Shift+Space, set in the properties of the Trove shortcut in the Start menu' : 'Bind a key to "trove-app --toggle" in your keyboard settings', registered: true }}
    />
  )
}

// The same keys and the same look as on a Mac: Tab goes through the kinds, and nothing dims while the field has the keys.
render(<Root />, { title: 'Trove', appName: 'Trove', appId: 'trove', width: PANEL_WIDTH, height: PANEL_HEIGHT, resizable: false, keyboardFocusDim: false, tabNavigation: false })
process.on('SIGTERM', quit)
process.on('SIGINT', quit)
