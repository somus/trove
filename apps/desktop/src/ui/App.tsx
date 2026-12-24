import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { extname } from 'node:path'
import { runsWhenOpened } from '@trove/core/p2p/received'
import type { Engine, SearchHit } from '@trove/core/types'
import { PACKAGE_UPDATE_COMMAND } from '@trove/core/update'

import type { Actions } from '../actions'
import type { UsualFolder } from '../folders'
import { msg, type Key } from '../i18n'
import { webAddress } from '../links'
import { mailAppLink } from '../platform'
import type { Started } from '../settings'
import { FONT, themeOf, type Appearance } from '../theme'
import { SearchSession, type SearchSessionOptions } from './search-session'
import { SearchView } from './SearchView'
import { SetupView } from './SetupView'
import type { Pane } from './SourcesView'
import { DEFAULT_RETRY, useEngineConnection, type RetryPolicy } from './use-engine'
import { footerOf, useAddFolder, useNotice, useSaysShown, useSetPaused } from './use-shell'

export const PANEL_WIDTH = 760
export const PANEL_HEIGHT = 500
/** `working`: something is under way, and the message stays until its outcome replaces it. */
export type Notice = { text: string; tone: 'info' | 'warn' | 'error'; working?: boolean }
export type HotkeyInfo = { label: string; registered: boolean }
/** The left of the footer: a message, or what the engine is doing. */
export type FooterInfo = { text: string; tone: 'status' | 'info' | 'warn' | 'error'; busy: boolean }
export type FileAction = 'open' | 'reveal' | 'copy' | 'quickLook'
/** What can be done with a result: a message is also shown, handed to the mail app or the browser, and a file that came with it opened. */
export type HitAction = FileAction | 'message' | 'mailApp' | 'browser' | 'attachment'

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
  /** Opens Settings, which is a window of its own: on the pane it was left on, or on the one named. */
  onOpenSettings: (pane?: Pane) => void
  /** Hide the panel. */
  onDismiss: () => void
  /** Ask the helper for a folder; null when cancelled. */
  chooseFolder: () => Promise<string | null>
  /** The system's icon for files of an extension, as a picture file. Absent where the system is not asked: a file then has the glyph of its kind. */
  iconOf?: (ext: string) => Promise<string | null>
  /** How many tiles stand on a line of the grid as the panel opens, and what to do when the user chooses another number. */
  tiles?: number
  onTiles?: (tiles: number) => void
  /** Increments when the menu bar asks to toggle pause. */
  pauseToggle?: number
  onPausedChange?: (paused: boolean) => void
  hotkey?: HotkeyInfo | null
  onChangeHotkey?: () => void
  /**
   * First-run setup, shown when the engine has no sources: the folders it offers, and what to do once it is finished
   * or skipped. Absent once that happened. `again` increments each time setup is asked for in Settings: it is then
   * shown whatever the engine has.
   */
  setup?: { folders: UsualFolder[]; onDone: () => void; again?: number }
  /** What of the getting-started list is behind the user, as the panel opens, and what to do when more of it is. Absent: no list. */
  started?: Started
  onStarted?: (started: Started) => void
  retry?: RetryPolicy
  /** How long a query is left alone before it is searched for, by its words and by meaning. */
  searchDelays?: Pick<SearchSessionOptions, 'keywordDelayMs' | 'hybridDelayMs'>
  /** How long a message stays in the footer. */
  noticeMs?: { info: number; problem: number }
  /** Fires after the first frame that painted summon `n` (latency probe). */
  onPainted?: (summon: number) => void
}

/** What could not be done, in front of what the system said of it. */
const FAILED = {
  open: 'panel.failed.open',
  reveal: 'panel.failed.reveal',
  copy: 'panel.failed.copy',
  quickLook: 'panel.failed.quickLook',
} as const satisfies Record<FileAction, Key>
const OFFLINE = {
  open: 'panel.offline.open',
  reveal: 'panel.offline.reveal',
  copy: 'panel.offline.copy',
  quickLook: 'panel.offline.quickLook',
} as const satisfies Record<FileAction, Key>

export function App(props: AppProps) {
  const { actions, appearance, summon, onOpenSettings, onDismiss, chooseFolder, iconOf } = props
  const t = useMemo(() => themeOf(appearance, props.glass), [appearance, props.glass])
  const [notice, setNotice] = useNotice(props.noticeMs)
  const reconnectRef = useRef<() => void>(() => {})
  const session = useMemo(() => new SearchSession({ ...props.searchDelays, onError: () => reconnectRef.current() }), [])
  useEffect(() => () => session.dispose(), [session])
  const conn = useEngineConnection(props.connect, props.retry ?? DEFAULT_RETRY, () => session.refresh())
  reconnectRef.current = conn.reconnect
  const snap = useSyncExternalStore(session.subscribe, session.getSnapshot)

  useEffect(() => session.setEngine(conn.engine), [session, conn.engine])
  // The query model stops after ten idle minutes; start it while the user is still typing.
  useEffect(() => void conn.engine?.warm().catch(() => {}), [conn.engine, summon])
  // Sources and contexts are changed in the settings window, which is another process: they are read again each
  // time the panel comes up.
  useEffect(() => {
    if (!summon) return
    void conn.refreshContexts().catch(() => {})
    session.refresh()
  }, [summon]) // eslint-disable-line react-hooks/exhaustive-deps

  /** The result whose message is read in place of the results. */
  const [reading, setReading] = useState<SearchHit | null>(null)
  const stopReading = useCallback(() => setReading(null), [])
  // The panel comes up with the keys in its field.
  useEffect(stopReading, [summon, stopReading])

  // Any edit clears a message about the previous result.
  useEffect(() => setNotice(null), [snap.query])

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
  useEffect(() => {
    if (props.setup?.again) setSetupOpen(true)
  }, [props.setup?.again])
  const [started, setStarted] = useState(props.started)
  const markStarted = (change: Started) => {
    const next = { ...started, ...change }
    setStarted(next)
    props.onStarted?.(next)
  }

  const shown = props.shown ?? true
  useSaysShown(conn.engine, shown)

  // A release that is left to the user, and the starting of its install from the row that offers it.
  const found = conn.status?.update
  const [installing, setInstalling] = useState(false)
  const fail = (e: unknown) => setNotice({ text: msg('panel.failed.install', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' })
  const installUpdate = () => {
    // A package is the system's to update: the command that does it now is copied.
    if (found?.packaged) return void actions.copy(PACKAGE_UPDATE_COMMAND).then(() => setNotice({ text: msg('panel.update.copied'), tone: 'info' }), fail)
    setInstalling(true)
    setNotice({ text: msg('panel.installing'), tone: 'info', working: true })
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

  const setPaused = useSetPaused(conn)

  // The menu bar's Pause/Resume item.
  const pauseToggle = props.pauseToggle ?? 0
  const lastToggle = useRef(pauseToggle)
  useEffect(() => {
    if (pauseToggle === lastToggle.current) return
    lastToggle.current = pauseToggle
    setPaused(!paused).catch((e) => setNotice({ text: msg(paused ? 'panel.failed.resume' : 'panel.failed.pause', { error: String(e.message ?? e) }), tone: 'error' }))
  }, [pauseToggle, paused, setPaused])

  /** A web address written in a message, opened in the browser. Nothing else of what a message says is handed to the system. */
  const openLink = useCallback(
    (written: string) => {
      const address = webAddress(written)
      if (!address) return
      onDismiss()
      void actions.browse(address).catch((e) => setNotice({ text: msg('panel.failed.openLink', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' }))
    },
    [actions, onDismiss],
  )

  const act = useCallback(
    (asked: HitAction, hit: SearchHit | null) => {
      if (!hit) return
      const p = hit.provenance
      if (asked === 'message' || (asked === 'open' && hit.kind === 'message')) {
        session.opened(hit)
        setNotice(null)
        return setReading(hit)
      }
      const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
      if (asked === 'mailApp' || asked === 'browser') {
        const link = asked === 'browser' ? hit.webLink : hit.link && mailAppLink(hit.link)
        if (!link) return
        session.opened(hit)
        onDismiss()
        return void actions.browse(link).catch((e) => setNotice({ text: msg('panel.failed.openMessage', { error: message(e) }), tone: 'error' }))
      }
      const kind: FileAction = asked === 'attachment' ? 'open' : asked
      const fail = (e: unknown) => setNotice({ text: msg(FAILED[kind], { error: message(e) }), tone: 'error' })
      if (p.account) {
        // A message is in no folder, and its text is beside the list already.
        if (hit.kind === 'message' && (kind === 'reveal' || kind === 'quickLook')) return
        if (kind === 'copy') {
          // The page of the account's webmail where it has one, else the message in this system's mail application.
          const link = hit.webLink ?? (hit.link ? mailAppLink(hit.link) : undefined)
          if (!link) return setNotice({ text: msg('panel.mail.noLink'), tone: 'warn' })
          return void actions.copy(link).then(() => setNotice({ text: msg('panel.copiedLink'), tone: 'info' }), (e) => setNotice({ text: msg('panel.failed.copyLink', { error: message(e) }), tone: 'error' }))
        }
      }
      if (p.device) {
        // A file on another device is copied here first, into Downloads, and then opened like any other.
        const from = p.device
        if (kind === 'copy' || !conn.engine) {
          setNotice({ text: msg('panel.remote.copyHere', { device: from.name }), tone: 'warn' })
          return
        }
        setNotice({ text: msg('panel.remote.copying', { device: from.name }), tone: 'info', working: true })
        conn.engine.getRemoteFile({ device: from.id, itemId: hit.itemId, name: hit.title }).then((got) => {
          if (got.queued) return setNotice({ text: msg('panel.remote.queued', { device: from.name }), tone: 'warn' })
          // The other device's word is not enough to run something: a file of a kind that runs, or one that is
          // not the kind the result said, is shown in its folder and left for the user to open.
          if (kind !== 'reveal' && (runsWhenOpened(got.path) || extname(got.path).toLowerCase() !== extname(hit.title).toLowerCase())) {
            setNotice({ text: msg('panel.remote.notOpened'), tone: 'warn' })
            return actions.reveal(got.path).catch(fail)
          }
          setNotice({ text: msg('panel.remote.copied'), tone: 'info' })
          if (kind === 'quickLook') return actions.quickLook(got.path, hit.loc ?? undefined).catch(fail)
          onDismiss()
          return (kind === 'open' ? actions.open(got.path, hit.loc?.second) : actions.reveal(got.path)).catch(fail)
        }, fail)
        return
      }
      if (p.account) {
        if (!conn.engine) return
        setNotice({ text: msg('panel.mail.downloading', { account: p.sourceName }), tone: 'info', working: true })
        conn.engine.getAccountFile({ itemId: hit.itemId }).then((got) => {
          // What came by mail is not run on the sender's word: a file of a kind that runs is shown in its folder.
          if (kind !== 'reveal' && runsWhenOpened(got.path)) {
            setNotice({ text: msg('panel.mail.notOpened'), tone: 'warn' })
            return actions.reveal(got.path).catch(fail)
          }
          setNotice(null)
          if (kind === 'quickLook') return actions.quickLook(got.path, hit.loc ?? undefined).catch(fail)
          session.opened(hit)
          onDismiss()
          return (kind === 'open' ? actions.open(got.path, hit.loc?.second) : actions.reveal(got.path)).catch(fail)
        }, fail)
        return
      }
      if (!p.online || !p.absolutePath) {
        setNotice({ text: msg(OFFLINE[kind], { volume: p.volumeName }), tone: 'warn' })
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
          actions.copy(path).then(() => setNotice({ text: msg('panel.copiedPath'), tone: 'info' }), fail)
          break
        case 'quickLook':
          actions.quickLook(path, hit.loc ?? undefined).catch(fail)
          break
      }
    },
    [actions, conn.engine, onDismiss, session],
  )

  const addFolder = useAddFolder(conn, chooseFolder, setNotice)

  const searchNotice: Notice | null = snap.error ? { text: msg('panel.failed.search', { error: snap.error }), tone: 'error' } : null
  const hotkeyTaken = props.hotkey && !props.hotkey.registered
  const footer = footerOf(conn, notice ?? searchNotice ?? (hotkeyTaken ? { text: msg('panel.shortcutTaken', { shortcut: props.hotkey!.label }), tone: 'warn' } : null))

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
      {setupOpen ? (
        <SetupView
          t={t}
          conn={conn}
          actions={actions}
          folders={props.setup?.folders ?? []}
          chooseFolder={chooseFolder}
          hotkey={props.hotkey ?? null}
          onChangeHotkey={props.onChangeHotkey}
          summon={summon}
          onDone={(query) => {
            setSetupOpen(false)
            props.setup?.onDone()
            // Someone who has been through setup has the list of what to try next, until they have tried it.
            if (!started) markStarted({})
            if (query) session.setQuery(query)
            else session.refresh()
          }}
        />
      ) : (
        <SearchView
          t={t}
          session={session}
          snap={snap}
          conn={conn}
          summon={summon}
          footer={footer}
          started={started}
          onStarted={markStarted}
          openAt={openAt}
          iconOf={iconOf}
          tiles={props.tiles}
          onTiles={props.onTiles}
          onAction={act}
          onOpenLink={openLink}
          reading={reading}
          onBack={stopReading}
          onAddFolder={addFolder}
          onEscapeEmpty={onDismiss}
          onOpenSources={() => onOpenSettings()}
          update={found && !found.auto ? { version: found.version, later: found.later ?? false, installing, packaged: found.packaged ?? false } : null}
          updated={updatedNote?.version ?? null}
          onOpenUpdate={() => onOpenSettings('general')}
          onInstallUpdate={installUpdate}
          onUpdateLater={() => found && void conn.engine?.updates({ later: found.version }).catch(fail)}
          onUpdateNotes={() => {
            const url = found && !found.auto ? found.url : updatedNote?.url
            if (url) actions.browse(url).catch(fail)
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
