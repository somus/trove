import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { FILE_MANAGER, MACHINE } from '../platform'
import type { Engine, SearchHit } from '@trove/core/types'

import type { Actions } from '../actions'
import type { UsualFolder } from '../folders'
import { statusLine } from '../format'
import { FONT, NOTICE_MS, themeOf, type Appearance } from '../theme'
import { SearchSession } from './search-session'
import { SearchView } from './SearchView'
import { SetupView } from './SetupView'
import { SourcesView, type Pane } from './SourcesView'
import { DEFAULT_RETRY, useEngineConnection, type RetryPolicy } from './use-engine'

export const PANEL_WIDTH = 760
export const PANEL_HEIGHT = 500
/** How often the panel tells the daemon that it is on screen. */
const PANEL_SHOWN_EVERY_MS = 60_000

export type View = 'search' | 'sources'
/** `working`: something is under way, and the message stays until its outcome replaces it. */
export type Notice = { text: string; tone: 'info' | 'warn' | 'error'; working?: boolean }
export type HotkeyInfo = { label: string; registered: boolean }
/** The left of the footer: a message, or what the engine is doing. */
export type FooterInfo = { text: string; tone: 'status' | 'info' | 'warn' | 'error'; busy: boolean }
export type FileAction = 'open' | 'reveal' | 'copy' | 'quickLook'

export type AppProps = {
  connect: () => Promise<Engine>
  actions: Actions
  appearance: Appearance
  /** The window is blurred: let it show through the surface. */
  glass?: boolean
  /** Increments every time the panel is summoned. */
  summon: number
  /** Whether the panel is on screen. Absent: for as long as this process runs. */
  shown?: boolean
  view: View
  onViewChange: (view: View) => void
  /** Hide the panel. */
  onDismiss: () => void
  /** Ask the helper for a folder; null when cancelled. */
  chooseFolder: () => Promise<string | null>
  /** The system's icon for files of an extension, as a picture file. Absent where the system is not asked: a file then has the glyph of its kind. */
  iconOf?: (ext: string) => Promise<string | null>
  /** How many tiles stand on a line of the grid as the panel opens, and what to do when the user chooses another number. */
  tiles?: number
  onTiles?: (tiles: number) => void
  /** The pane of Settings that was open last, and what to do when another is chosen. */
  pane?: Pane
  onPane?: (pane: Pane) => void
  /** Increments when the menu bar asks to toggle pause. */
  pauseToggle?: number
  onPausedChange?: (paused: boolean) => void
  hotkey?: HotkeyInfo | null
  onChangeHotkey?: () => void
  /**
   * First-run setup, shown when the engine has no sources: the folders it offers, and what to do once it is finished
   * or skipped. Absent once that happened.
   */
  setup?: { folders: UsualFolder[]; onDone: () => void }
  retry?: RetryPolicy
  /** Fires after the first frame that painted summon `n` (latency probe). */
  onPainted?: (summon: number) => void
}

const OFFLINE_VERB: Record<FileAction, string> = {
  open: 'to open',
  reveal: `to show it in ${FILE_MANAGER}`,
  copy: 'to copy its path',
  quickLook: 'to preview',
}

export function App(props: AppProps) {
  const { actions, appearance, summon, view, onViewChange, onDismiss, chooseFolder, iconOf } = props
  const t = useMemo(() => themeOf(appearance, props.glass), [appearance, props.glass])
  const [notice, setNotice] = useState<Notice | null>(null)
  /** The pane Settings opens on: the one it was left on, or General when the update notice was clicked. */
  const [firstPane, setFirstPane] = useState<Pane>(props.pane ?? 'sources')
  const reconnectRef = useRef<() => void>(() => {})
  const session = useMemo(() => new SearchSession({ onError: () => reconnectRef.current() }), [])
  useEffect(() => () => session.dispose(), [session])
  const conn = useEngineConnection(props.connect, props.retry ?? DEFAULT_RETRY, () => session.refresh())
  reconnectRef.current = conn.reconnect
  const snap = useSyncExternalStore(session.subscribe, session.getSnapshot)

  useEffect(() => session.setEngine(conn.engine), [session, conn.engine])
  // The query model stops after ten idle minutes; start it while the user is still typing.
  useEffect(() => void conn.engine?.warm().catch(() => {}), [conn.engine, summon])

  // Any edit clears a message about the previous result.
  useEffect(() => setNotice(null), [snap.query])
  // A message is read and then it goes: what the engine is doing comes back to the footer.
  useEffect(() => {
    if (!notice || notice.working) return
    const timer = setTimeout(() => setNotice((now) => (now === notice ? null : now)), notice.tone === 'info' ? NOTICE_MS.info : NOTICE_MS.problem)
    return () => clearTimeout(timer)
  }, [notice])

  // Enter says where it will open the selected recording or video, when the app that opens it can be told.
  const chosen = snap.hits[snap.selected]
  const moment = chosen && !chosen.provenance.device && chosen.provenance.absolutePath && (chosen.loc?.second ?? 0) >= 1 ? { path: chosen.provenance.absolutePath, second: chosen.loc!.second! } : null
  const [openAt, setOpenAt] = useState<number | null>(null)
  useEffect(() => {
    setOpenAt(null)
    if (!moment) return
    let live = true
    void actions.opensAt(moment.path).then((yes) => live && yes && setOpenAt(moment.second), () => {})
    return () => {
      live = false
    }
  }, [actions, moment?.path, moment?.second])

  // Decided by the first status: an install with sources is past setup, whatever its settings say.
  const [setupOpen, setSetupOpen] = useState(false)
  const setupDecided = useRef(false)
  useEffect(() => {
    if (setupDecided.current || !conn.status) return
    setupDecided.current = true
    if (props.setup && conn.status.sources.length === 0) setSetupOpen(true)
  }, [conn.status, props.setup])

  // The daemon installs a new release only while the panel is off the screen: it is told when it is on, and told
  // again every minute, so a panel that died is not waited for.
  const shown = props.shown ?? true
  useEffect(() => {
    const engine = conn.engine
    if (!engine) return
    const say = () => void engine.updates({ panel: shown }).catch(() => {})
    say()
    if (!shown) return
    const timer = setInterval(say, PANEL_SHOWN_EVERY_MS)
    return () => clearInterval(timer)
  }, [conn.engine, shown])

  // A release that is left to the user, and the starting of its install from the row that offers it.
  const found = conn.status?.update
  const [installing, setInstalling] = useState(false)
  const fail = (e: unknown) => setNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' })
  const installUpdate = () => {
    setInstalling(true)
    setNotice({ text: 'Downloading the new version. Trove opens again when it is installed.', tone: 'info', working: true })
    actions.update().catch((e) => {
      setInstalling(false)
      fail(e)
    })
  }

  // That this build was installed by itself is said for one showing of the panel: the daemon is told once it has
  // been on screen, and the note goes at the next summon.
  const [updatedNote, setUpdatedNote] = useState<{ version: string; url: string; summon: number | null } | null>(null)
  const noted = conn.status?.updated
  useEffect(() => {
    if (noted && !updatedNote) setUpdatedNote({ ...noted, summon: null })
  }, [noted?.version])
  useEffect(() => {
    if (!updatedNote || !shown) return
    if (updatedNote.summon === null) {
      setUpdatedNote({ ...updatedNote, summon })
      void conn.engine?.updates({ seen: true }).catch(() => {})
    } else if (summon > updatedNote.summon) setUpdatedNote(null)
  }, [updatedNote, shown, summon, conn.engine])

  const paused = conn.status?.indexing.paused ?? false
  const onPausedChange = props.onPausedChange
  useEffect(() => onPausedChange?.(paused), [paused, onPausedChange])

  const setPaused = useCallback(
    async (next: boolean) => {
      if (!conn.engine) return
      await conn.engine.setPaused({ paused: next })
      await conn.refreshStatus()
    },
    [conn.engine, conn.refreshStatus],
  )

  // The menu bar's Pause/Resume item.
  const pauseToggle = props.pauseToggle ?? 0
  const lastToggle = useRef(pauseToggle)
  useEffect(() => {
    if (pauseToggle === lastToggle.current) return
    lastToggle.current = pauseToggle
    setPaused(!paused).catch((e) => setNotice({ text: String(e.message ?? e), tone: 'error' }))
  }, [pauseToggle, paused, setPaused])

  const act = useCallback(
    (kind: FileAction, hit: SearchHit | null) => {
      if (!hit) return
      const p = hit.provenance
      const fail = (e: unknown) => setNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' })
      if (p.device) {
        // A file on another device is copied here first, into Downloads, and then opened like any other.
        const from = p.device
        if (kind === 'copy' || !conn.engine) {
          setNotice({ text: `This file is on ${from.name}. Open it to copy it to this ${MACHINE}.`, tone: 'warn' })
          return
        }
        setNotice({ text: `Copying from ${from.name}…`, tone: 'info', working: true })
        conn.engine.getRemoteFile({ device: from.id, itemId: hit.itemId }).then((got) => {
          if (got.queued) return setNotice({ text: `${from.name} isn't connected. The file will be copied to Downloads when it is.`, tone: 'warn' })
          setNotice({ text: 'Saved to Downloads', tone: 'info' })
          if (kind === 'quickLook') return actions.quickLook(got.path, hit.loc ?? undefined).catch(fail)
          onDismiss()
          return (kind === 'open' ? actions.open(got.path, hit.loc?.second) : actions.reveal(got.path)).catch(fail)
        }, fail)
        return
      }
      if (!p.online || !p.absolutePath) {
        setNotice({ text: `Connect ${p.volumeName} ${OFFLINE_VERB[kind]}`, tone: 'warn' })
        return
      }
      const path = p.absolutePath
      switch (kind) {
        case 'open':
          session.opened(hit)
          onDismiss()
          actions.open(path, hit.loc?.second).catch(fail)
          break
        case 'reveal':
          session.opened(hit)
          onDismiss()
          actions.reveal(path).catch(fail)
          break
        case 'copy':
          actions.copy(path).then(() => setNotice({ text: 'Copied path', tone: 'info' }), fail)
          break
        case 'quickLook':
          actions.quickLook(path, hit.loc ?? undefined).catch(fail)
          break
      }
    },
    [actions, conn.engine, onDismiss, session],
  )

  const addFolder = useCallback(async () => {
    if (!conn.engine) return
    const path = await chooseFolder()
    if (!path) return
    try {
      const source = await conn.engine.addFolder({ path })
      setNotice({ text: `Added ${source.name}. Indexing starts now.`, tone: 'info' })
      await conn.refreshStatus()
    } catch (e) {
      setNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' })
    }
  }, [conn.engine, conn.refreshStatus, chooseFolder])

  const connectionNotice: Notice | null = conn.engine
    ? null
    : conn.error
      ? { text: `Can't reach the Trove indexer. Retrying in ${conn.retryInSec ?? 1} s.`, tone: 'warn' }
      : null
  const searchNotice: Notice | null = snap.error ? { text: `Search failed: ${snap.error}`, tone: 'error' } : null
  const hotkeyTaken = props.hotkey && !props.hotkey.registered
  const shownNotice: Notice | null =
    connectionNotice ?? notice ?? searchNotice ?? (hotkeyTaken ? { text: `${props.hotkey!.label} is taken by another app. Choose another shortcut in Settings.`, tone: 'warn' } : null)
  const strip = conn.status ? statusLine(conn.status) : conn.engine ? '' : 'Connecting'
  const footer: FooterInfo = shownNotice
    ? { text: shownNotice.text, tone: shownNotice.tone, busy: shownNotice.working ?? false }
    : { text: strip, tone: 'status', busy: conn.status?.indexing.active ?? false }

  return (
    <div
      testId="root"
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: t.surface,
        fontFamily: FONT,
      }}
    >
      {view === 'search' && setupOpen ? (
        <SetupView
          t={t}
          conn={conn}
          actions={actions}
          folders={props.setup?.folders ?? []}
          chooseFolder={chooseFolder}
          hotkey={props.hotkey ?? null}
          onChangeHotkey={props.onChangeHotkey}
          summon={summon}
          onDone={() => {
            setSetupOpen(false)
            props.setup?.onDone()
            session.refresh()
          }}
        />
      ) : view === 'search' ? (
        <SearchView
          t={t}
          session={session}
          snap={snap}
          conn={conn}
          summon={summon}
          footer={footer}
          openAt={openAt}
          iconOf={iconOf}
          tiles={props.tiles}
          onTiles={props.onTiles}
          onAction={act}
          onAddFolder={addFolder}
          onEscapeEmpty={onDismiss}
          onOpenSources={() => onViewChange('sources')}
          update={found && !found.auto ? { version: found.version, later: found.later ?? false, installing } : null}
          updated={updatedNote?.version ?? null}
          onOpenUpdate={() => {
            setFirstPane('general')
            onViewChange('sources')
          }}
          onInstallUpdate={installUpdate}
          onUpdateLater={() => found && void conn.engine?.updates({ later: found.version }).catch(fail)}
          onUpdateNotes={() => {
            const url = found && !found.auto ? found.url : updatedNote?.url
            if (url) actions.browse(url).catch(fail)
          }}
        />
      ) : (
        <SourcesView
          t={t}
          conn={conn}
          footer={footer}
          paused={paused}
          onSetPaused={(p) => setPaused(p).catch((e) => setNotice({ text: String(e.message ?? e), tone: 'error' }))}
          onAddFolder={addFolder}
          actions={actions}
          onBack={() => onViewChange('search')}
          onChanged={() => session.refresh()}
          onNotice={setNotice}
          hotkey={props.hotkey ?? null}
          onChangeHotkey={props.onChangeHotkey}
          pane={firstPane}
          onPane={(pane) => {
            setFirstPane(pane)
            props.onPane?.(pane)
          }}
        />
      )}

      {/* Latency probe: its width flips on every summon, so onLayout fires after the
          first frame that painted that summon. */}
      <div
        style={{ position: 'absolute', left: 0, bottom: 0, width: 1 + (summon % 2), height: 1 }}
        onLayout={() => props.onPainted?.(summon)}
      />
    </div>
  )
}
