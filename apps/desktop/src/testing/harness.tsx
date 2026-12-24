/**
 * Mounts the panel (<App>) or the settings window (<SettingsApp>) in GPUIX's offscreen GPU test renderer with a FakeEngine and
 * recording actions. Shared by the tests and scripts/shot.tsx.
 */
import { useState } from 'react'
import { connectTest } from '@gpuix/react/automation'
import { createTestRoot } from '@gpuix/react/testing'
import type { Engine } from '@trove/core/types'

import type { Actions } from '../actions'
import type { UsualFolder } from '../folders'
import { MAC } from '../platform'
import type { Started } from '../settings'
import { FakeEngine, type FakeEngineOptions } from '../dev/fake-engine'
import type { Appearance } from '../theme'
import { App, PANEL_HEIGHT, PANEL_WIDTH, type AppProps } from '../ui/App'
import { SETTINGS_HEIGHT, SETTINGS_WIDTH, SettingsApp } from '../ui/SettingsApp'
import type { Pane } from '../ui/SourcesView'

/** 24 Nov 2026 12:00 UTC: fixed so dates in screenshots and tests are stable. */
export const FIXED_NOW = 1795521600

/** Which of Trove's two windows is mounted: the panel, or the settings. */
export type View = 'search' | 'sources'

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Delays before a search for tests that wait for its answer. By words still goes first. */
export const QUICK_SEARCH = { keywordDelayMs: 5, hybridDelayMs: 40 }

export type Calls = { open: string[]; openedAt: Array<number | undefined>; reveal: string[]; copy: string[]; quickLook: string[]; browse: string[]; update: number; setupDone: number; showSetup: number; started?: Started; dismiss: number; chooseFolder: number; tiles: number[]; panes: string[]; settings: Array<string | undefined>; login: boolean | null; clipboard: string }

export async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 4000): Promise<T> {
  const end = Date.now() + timeoutMs
  let last = await read()
  while (!ok(last)) {
    if (Date.now() > end) throw new Error(`timed out, last value: ${JSON.stringify(last)}`)
    await sleep(5)
    last = await read()
  }
  return last
}

export async function mount(opts: {
  engine?: FakeEngine
  engineOptions?: FakeEngineOptions
  connect?: () => Promise<Engine>
  appearance?: Appearance
  view?: View
  folder?: string | null
  /** The system's icons, as the macOS app has them. Absent: every file has the glyph of its kind. */
  iconOf?: (ext: string) => Promise<string | null>
  tiles?: number
  pane?: Pane
  hotkeyRegistered?: boolean
  /** The folders first-run setup offers. Absent: setup was done before, as in every test that is not about it. */
  setup?: UsualFolder[]
  /** Setup was asked for again in Settings: it is shown whatever the engine has. */
  setupAgain?: boolean
  /** What of the getting-started list is behind the user. Absent: no list, as in every test that is not about it. */
  started?: Started
  /** Whether Trove starts at sign-in as the panel opens. Null: this run cannot be, as one from source. */
  login?: boolean | null
  /** Absent: the app's own times, as in the pictures. */
  searchDelays?: AppProps['searchDelays']
  noticeMs?: AppProps['noticeMs']
  devicesRefreshMs?: number
} = {}) {
  const engine = opts.engine ?? new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, ...opts.engineOptions })
  const calls: Calls = { open: [], openedAt: [], reveal: [], copy: [], quickLook: [], browse: [], update: 0, setupDone: 0, showSetup: 0, dismiss: 0, chooseFolder: 0, tiles: [], panes: [], settings: [], clipboard: '', login: opts.login === undefined ? false : opts.login }
  const actions: Actions = {
    open: async (p, second) => {
      calls.open.push(p)
      calls.openedAt.push(second)
    },
    opensAt: async (p) => p.endsWith('.m4a'),
    reveal: async (p) => void calls.reveal.push(p),
    copy: async (p) => void calls.copy.push(p),
    paste: async () => calls.clipboard,
    quickLook: async (p) => void calls.quickLook.push(p),
    browse: async (url) => void calls.browse.push(url),
    update: async () => void calls.update++,
    login: { state: () => calls.login, set: (on) => void (calls.login = on) },
  }
  const connect = opts.connect ?? (() => Promise.resolve(engine))
  const chooseFolder = async () => {
    calls.chooseFolder++
    return opts.folder ?? null
  }
  let setViewOutside: (v: View) => void = () => {}
  let summonOutside: () => void = () => {}
  let hideOutside: () => void = () => {}
  const setup = opts.setup && { folders: opts.setup, again: opts.setupAgain ? 1 : 0, onDone: () => void calls.setupDone++ }
  function Harness() {
    const [view, setView] = useState<View>(opts.view ?? 'search')
    const [summon, setSummon] = useState(0)
    setViewOutside = setView
    const [shown, setShown] = useState(true)
    summonOutside = () => (setShown(true), setSummon((n) => n + 1))
    hideOutside = () => setShown(false)
    if (view === 'sources') {
      return (
        <SettingsApp
          connect={connect}
          actions={actions}
          appearance={opts.appearance ?? 'dark'}
          chooseFolder={chooseFolder}
          hotkey={{ label: '⌥ Space', registered: opts.hotkeyRegistered ?? true }}
          onChangeHotkey={() => {}}
          onShowSetup={() => void calls.showSetup++}
          pane={opts.pane}
          onPane={(p) => void calls.panes.push(p)}
          retry={{ initialMs: 50, maxMs: 200 }}
          devicesRefreshMs={opts.devicesRefreshMs}
        />
      )
    }
    return (
      <App
        connect={connect}
        actions={actions}
        appearance={opts.appearance ?? 'dark'}
        summon={summon}
        shown={shown}
        onOpenSettings={(pane) => void calls.settings.push(pane)}
        onDismiss={() => calls.dismiss++}
        chooseFolder={chooseFolder}
        iconOf={opts.iconOf}
        tiles={opts.tiles}
        onTiles={(n) => void calls.tiles.push(n)}
        hotkey={{ label: '⌥ Space', registered: opts.hotkeyRegistered ?? true }}
        onChangeHotkey={() => {}}
        setup={setup}
        started={opts.started}
        onStarted={(started) => void (calls.started = started)}
        searchDelays={opts.searchDelays}
        noticeMs={opts.noticeMs}
        retry={{ initialMs: 50, maxMs: 200 }}
      />
    )
  }
  const settings = opts.view === 'sources'
  const { render, renderer } = createTestRoot({ width: settings ? SETTINGS_WIDTH : PANEL_WIDTH, height: settings ? SETTINGS_HEIGHT : PANEL_HEIGHT })
  render(<Harness />)
  const app = await connectTest(renderer)
  const text = (id: string) => app.getByTestId(id).textContent()
  const exists = async (id: string) => (await app.getByTestId(id).count()) > 0
  return {
    app,
    engine,
    calls,
    text,
    exists,
    input: app.getByTestId('query'),
    /** A key for whatever has the keys: a locator's `press` gives them to its own element first. */
    key: async (keys: string) => {
      renderer.simulateKeystrokes(keys)
      // AppKit takes Cmd+. as its cancel command as well: a window gets the key, and then Escape.
      if (MAC && keys === 'cmd-.') renderer.simulateKeystrokes('escape')
      await renderer.flush?.()
    },
    /** A key pressed and let go on one element: what Space needs, which presses a control as it is let go. */
    tap: async (testId: string, keystroke: string) => {
      const { id } = await app.getByTestId(testId).element()
      renderer.nativeSimulateKeyDown(id, keystroke)
      renderer.nativeSimulateKeyUp(id, keystroke)
      await renderer.flush?.()
    },
    setView: (v: View) => setViewOutside(v),
    /** The panel is shown again, as by its shortcut. */
    summon: () => summonOutside(),
    /** The panel goes off the screen, as when it is dismissed on macOS. */
    hide: () => hideOutside(),
    close: async () => {
      await app.close()
      await engine.shutdown()
    },
  }
}
