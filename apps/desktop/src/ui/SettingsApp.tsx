import { useEffect, useMemo } from 'react'
import type { Engine } from '@trove/core/types'

import type { Actions } from '../actions'
import { FONT, themeOf, type Appearance } from '../theme'
import type { HotkeyInfo } from './App'
import { TabStops } from './components'
import { SourcesView, type Pane } from './SourcesView'
import { DEFAULT_RETRY, useEngineConnection, type RetryPolicy } from './use-engine'
import { footerOf, useAddFolder, useNotice, useSaysShown, useSetPaused } from './use-shell'

export const SETTINGS_WIDTH = 860
export const SETTINGS_HEIGHT = 600
/** Narrower or shorter than this, a pane no longer holds a row with its control. */
export const SETTINGS_MIN_WIDTH = 680
export const SETTINGS_MIN_HEIGHT = 420

export type SettingsAppProps = {
  connect: () => Promise<Engine>
  actions: Actions
  appearance: Appearance
  /** Ask the system for a folder; null when cancelled. `prompt` is what its dialog says, when not to add one. */
  chooseFolder: (prompt?: string) => Promise<string | null>
  hotkey?: HotkeyInfo | null
  onChangeHotkey?: () => void
  onShowSetup?: () => void
  /** The pane to show: the one that was open last, or the one that was asked for. */
  pane?: Pane
  /** Increments each time a pane is asked for from outside, so the same one can be asked for twice. */
  asked?: number
  onPane?: (pane: Pane) => void
  retry?: RetryPolicy
  /** How often the group of devices is read again while the window is open. */
  devicesRefreshMs?: number
}

/** Settings, in a window of its own: it holds its own connection to the daemon, and its footer its own messages. */
export function SettingsApp(props: SettingsAppProps) {
  const { actions, appearance, chooseFolder } = props
  const t = useMemo(() => themeOf(appearance), [appearance])
  const [notice, setNotice] = useNotice()
  const conn = useEngineConnection(props.connect, props.retry ?? DEFAULT_RETRY)
  // A window of Trove's is on screen: a new release is not installed under it.
  useSaysShown(conn.engine, true)
  // The model is not needed here, but what the daemon knows of its sources changes while this window is open.
  useEffect(() => void conn.refreshStatus().catch(() => {}), [conn.engine]) // eslint-disable-line react-hooks/exhaustive-deps
  const setPaused = useSetPaused(conn)
  const addFolder = useAddFolder(conn, chooseFolder, setNotice)
  const fail = (e: unknown) => setNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' })
  return (
    <div testId="settings-root" style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', backgroundColor: t.surface, fontFamily: FONT }}>
      <TabStops.Provider value>
      <SourcesView
        key={props.asked ?? 0}
        t={t}
        conn={conn}
        footer={footerOf(conn, notice)}
        paused={conn.status?.indexing.paused ?? false}
        onSetPaused={(p) => setPaused(p).catch(fail)}
        onAddFolder={addFolder}
        chooseFolder={chooseFolder}
        actions={actions}
        onNotice={setNotice}
        hotkey={props.hotkey ?? null}
        onChangeHotkey={props.onChangeHotkey}
        onShowSetup={props.onShowSetup}
        pane={props.pane}
        onPane={props.onPane}
        devicesRefreshMs={props.devicesRefreshMs}
      />
      </TabStops.Provider>
    </div>
  )
}
