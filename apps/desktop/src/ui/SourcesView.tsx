import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { caps, keys, MAC, mod, SHORTCUT_ELSEWHERE } from '../platform'
import { useGpuixRequired, type KeyEvent, type PublicInstance } from '@gpuix/react'
import type { FolderStatus, HistoryStatus, SourceStatus } from '@trove/core/types'
import { PACKAGE_UPDATE_COMMAND, type UpdateStatus } from '@trove/core/update'

import { accountSources, folderSources, sourceLocation, sourceStateLabel } from '../format'
import { msg } from '../i18n'
import { RADIUS, SPACE, TYPE, type Theme } from '../theme'
import type { FooterInfo, HotkeyInfo, Notice } from './App'
import { Badge, Button, Card, Checkbox, EmptyState, Footer, Hint, Icon, Keys, Muted, PaneBody, PAST_ICON, SectionTitle, SettingRow, SourceRow, StatusDot, Switch, TextField, WarningIcon } from './components'
import { ICONS, type IconName } from './icons'
import type { Connection } from './use-engine'
import type { Actions } from '../actions'
import { AccountsPane, kindName } from './AccountsSection'
import { agentRows, useAgents } from './AgentsSection'
import { deviceRows, sharedRows, useDevices } from './DevicesSection'
import { audioCost, indexingRows, PICTURES_COST, TRANSCRIPTS_COST, useIndexing, videoCost } from './IndexingSection'

type Props = {
  t: Theme
  conn: Connection
  footer: FooterInfo
  paused: boolean
  onSetPaused: (paused: boolean) => void
  onAddFolder: () => void
  /** Ask the system for a folder, with the words on its dialog; null when cancelled. */
  chooseFolder: (prompt: string) => Promise<string | null>
  onNotice: (notice: Notice | null) => void
  hotkey: HotkeyInfo | null
  onChangeHotkey?: () => void
  /** Shows first-run setup again. Absent where this window cannot reach a panel. */
  onShowSetup?: () => void
  actions: Actions
  /** The pane shown first. Default: the sources. */
  pane?: Pane
  /** Another pane was chosen: it is the one to open on next time. */
  onPane?: (pane: Pane) => void
  devicesRefreshMs?: number
}

/** How far a pane's words stand from its sides: where a row of a card puts them, so the heading lines up with the rows. */
const EDGE = SPACE.small + SPACE.medium
/** The panes as the sidebar lists them, in groups. */
const PANE_GROUPS = [
  { group: 'search', panes: ['sources', 'accounts', 'contexts'] },
  { group: 'indexing', panes: ['schedule', 'media', 'exclusions'] },
  { group: 'sharing', panes: ['devices', 'shared', 'agents'] },
  { group: 'trove', panes: ['general', 'privacy'] },
] as const
export type Pane = (typeof PANE_GROUPS)[number]['panes'][number]
export const PANES: Pane[] = PANE_GROUPS.flatMap((g) => [...g.panes])
const PANE_ICONS: Record<Pane, IconName> = {
  sources: 'folder',
  accounts: 'letter',
  contexts: 'layers-minimalistic',
  schedule: 'clock-circle',
  media: 'video-library',
  exclusions: 'forbidden-circle',
  devices: 'monitor-smartphone',
  shared: 'share',
  agents: 'bot',
  general: 'settings',
  privacy: 'shield-keyhole',
}
const paneLabel = (pane: Pane) => caps(msg(`settings.pane.${pane}`))
const groupLabel = (pane: Pane) => msg(`settings.group.${PANE_GROUPS.find((g) => (g.panes as readonly Pane[]).includes(pane))!.group}`)
const SIDEBAR_WIDTH = 172

/** What the field above the panes finds: a setting by its name or by a word for it, and the pane it is in. */
const FINDABLE: Array<{ pane: Pane; title: string; words?: string }> = [
  { pane: 'sources', title: msg('find.addFolder'), words: msg('find.addFolder.words') },
  { pane: 'sources', title: msg('find.pause'), words: msg('find.pause.words') },
  { pane: 'sources', title: msg('find.indexAgain'), words: msg('find.indexAgain.words') },
  { pane: 'sources', title: msg('find.removeFolder'), words: msg('find.removeFolder.words') },
  { pane: 'sources', title: msg('find.notIndexed'), words: msg('find.notIndexed.words') },
  { pane: 'sources', title: msg('find.ownExclusions'), words: msg('find.ownExclusions.words') },
  { pane: 'accounts', title: msg('find.addAccount'), words: msg('find.addAccount.words') },
  { pane: 'accounts', title: msg('find.signInAgain'), words: msg('find.signInAgain.words') },
  { pane: 'accounts', title: msg('find.mailboxes'), words: msg('find.mailboxes.words') },
  { pane: 'accounts', title: msg('find.removeAccount'), words: msg('find.removeAccount.words') },
  { pane: 'contexts', title: msg('find.context'), words: msg('find.context.words') },
  { pane: 'schedule', title: msg('indexing.battery.title'), words: msg('find.battery.words') },
  { pane: 'schedule', title: msg('indexing.hours.title'), words: msg('find.hours.words') },
  { pane: 'schedule', title: msg('indexing.hot.title'), words: msg('find.hot.words') },
  { pane: 'schedule', title: msg('indexing.gentle.title'), words: msg('find.gentle.words') },
  { pane: 'schedule', title: msg('indexing.warm.title'), words: msg('find.warm.words') },
  { pane: 'media', title: msg('indexing.ocr.title'), words: msg('find.ocr.words') },
  { pane: 'media', title: msg('indexing.pictures.title'), words: msg('find.pictures.words') },
  { pane: 'media', title: msg('indexing.audio.title'), words: msg('find.audio.words') },
  { pane: 'media', title: msg('indexing.video.title'), words: msg('find.video.words') },
  { pane: 'media', title: msg('find.transcripts'), words: msg('find.transcripts.words') },
  { pane: 'exclusions', title: msg('exclusions.hidden.title'), words: msg('find.hidden.words') },
  { pane: 'exclusions', title: msg('find.exclusions'), words: msg('find.exclusions.words') },
  { pane: 'exclusions', title: msg('exclusions.nameOnly.title'), words: msg('find.nameOnly.words') },
  { pane: 'devices', title: msg('find.devices'), words: msg('find.devices.words') },
  { pane: 'devices', title: msg('find.recovery'), words: msg('find.recovery.words') },
  { pane: 'agents', title: msg('agents.allow.title'), words: msg('find.agents.words') },
  { pane: 'agents', title: msg('agents.connect.title'), words: msg('find.agentConnect.words') },
  { pane: 'agents', title: msg('find.agentReach'), words: msg('find.agentReach.words') },
  { pane: 'agents', title: msg('agents.copies.title'), words: msg('find.agentCopies.words') },
  { pane: 'shared', title: msg('devices.shared.title'), words: msg('find.shared.words') },
  { pane: 'shared', title: msg('devices.given.title'), words: msg('find.given.words') },
  { pane: 'general', title: msg('general.login.title'), words: msg('find.login.words') },
  { pane: 'general', title: msg('general.shortcut'), words: msg('find.shortcut.words') },
  { pane: 'general', title: msg('general.setup'), words: msg('find.setup.words') },
  { pane: 'general', title: msg('general.updates'), words: msg('find.updates.words') },
  { pane: 'privacy', title: msg('general.history'), words: msg('find.history.words') },
]

export function SourcesView({ t, conn, footer, paused, onSetPaused, onAddFolder, chooseFolder, onNotice, hotkey, onChangeHotkey, onShowSetup, actions, pane: firstPane = 'sources', onPane, devicesRefreshMs }: Props) {
  const [tab, setTabState] = useState<Pane>(firstPane)
  /** What is typed into the field above the panes. */
  const [find, setFind] = useState('')
  const setTab = (pane: Pane) => {
    setTabState(pane)
    setFind('')
    if (pane !== tab) onPane?.(pane)
  }
  // The panes are more than a short window shows: the one gone to by the keys is brought into view.
  const renderer = useGpuixRequired()
  const chosen = useRef<PublicInstance | null>(null)
  useEffect(() => {
    if (chosen.current) renderer.scrollIntoView?.(chosen.current.id)
  }, [tab, renderer])
  const wanted = find.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const foundSettings = wanted.length ? FINDABLE.filter((f) => wanted.every((w) => `${f.title} ${f.words ?? ''} ${groupLabel(f.pane)} ${paneLabel(f.pane)}`.toLowerCase().includes(w))) : []
  const devices = useDevices(conn.engine, devicesRefreshMs)
  // Show Activity goes to the shared activity itself, which the folders above it can push out of view.
  const sharedPane = useRef<PublicInstance | null>(null)
  const activityTitle = useRef<PublicInstance | null>(null)
  const [toActivity, setToActivity] = useState(false)
  const activityRead = !!devices.status && !!devices.given
  useEffect(() => {
    if (!toActivity || tab !== 'shared' || !activityRead) return
    // From past the end, so that the title comes to the top with what is under it: from above, it would stop at the bottom.
    if (sharedPane.current) renderer.scrollTo?.(sharedPane.current.id, 0, -1_000_000)
    activityTitle.current?.scrollIntoView?.()
    setToActivity(false)
  }, [toActivity, tab, activityRead, renderer])
  const [confirmDevice, setConfirmDevice] = useState<string | null>(null)
  /** The recovery code just made, shown until Done or until the tab is left. It is kept nowhere else. */
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)
  useEffect(() => {
    if (tab !== 'devices') setRecoveryCode(null)
  }, [tab])
  const indexing = useIndexing(conn.engine)
  const [openList, setOpenList] = useState<string | null>(null)
  /** The source whose left-out files are listed under its row. */
  const [leftOut, setLeftOut] = useState<{ id: number; rows: Awaited<ReturnType<NonNullable<Connection['engine']>['listSkipped']>> } | null>(null)
  /** The source whose files that could not be read are listed under its row. */
  const [failed, setFailed] = useState<{ id: number; rows: Array<{ path: string; error: string }> } | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null)
  /** The source whose menu of actions is open. */
  const [menuFor, setMenuFor] = useState<number | null>(null)
  const [picked, setPicked] = useState<number[]>([])
  const [contextName, setContextName] = useState('')
  const sources = folderSources(conn.status)
  const accounts = accountSources(conn.status)
  /** What a context can hold and what can be shared: folders, then accounts. */
  const all: SourceStatus[] = [...sources, ...accounts]
  const engine = conn.engine
  const [history, setHistory] = useState<HistoryStatus | null>(null)
  useEffect(() => {
    engine?.history({}).then(setHistory, () => setHistory(null))
  }, [engine])
  const changeHistory = (input: { enabled?: boolean; clear?: boolean }, done: string) => {
    engine?.history(input).then(
      (h) => {
        setHistory(h)
        onNotice({ text: done, tone: 'info' })
      },
      (e) => onNotice({ text: msg('general.history.error', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' }),
    )
  }

  const fail = (e: unknown) => onNotice({ text: msg('settings.error.save', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' })

  const agents = useAgents(engine, tab === 'agents', fail)

  /** Whether Trove starts at sign-in, read when Settings opens: the menu or a command may have changed it. Null where this run cannot be. */
  const [startsAtLogin, setStartsAtLogin] = useState<boolean | null>(null)
  useEffect(() => {
    if (tab === 'general') setStartsAtLogin(actions.login.state())
  }, [tab, actions])
  const toggleLogin = () => {
    try {
      actions.login.set(!startsAtLogin)
      onNotice({ text: startsAtLogin ? msg('general.login.off') : msg('general.login.on'), tone: 'info' })
    } catch (e) {
      fail(e)
    }
    setStartsAtLogin(actions.login.state())
  }
  const [updates, setUpdates] = useState<UpdateStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  // Read again when the daemon's daily check finds a release.
  const found = conn.status?.update?.version
  const unsandboxed = conn.status?.sandbox === 'install' || conn.status?.sandbox === 'none'
  useEffect(() => {
    engine?.updates({}).then(setUpdates, () => setUpdates(null))
  }, [engine, found, conn.status?.update?.auto])
  const checkNow = () =>
    engine?.updates({ now: true }).then((u) => {
      setUpdates(u)
      onNotice(u.error ? { text: msg('general.update.error', { error: u.error }), tone: 'error' } : { text: u.latest ? msg('general.update.available', { version: u.latest.version }) : msg('general.update.isCurrent', { version: u.current }), tone: 'info' })
      void conn.refreshStatus()
    }, fail)
  const install = () => {
    // A package is the system's to update: the command that does it now is copied.
    if (updates?.packaged) return void actions.copy(PACKAGE_UPDATE_COMMAND).then(() => onNotice({ text: msg('general.update.copied'), tone: 'info' }), fail)
    setInstalling(true)
    onNotice({ text: msg('general.update.downloading'), tone: 'info', working: true })
    actions.update().catch((e) => {
      setInstalling(false)
      onNotice({ text: msg('panel.failed.install', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' })
    })
  }

  const run = async (work: () => Promise<unknown>, done?: string) => {
    try {
      await work()
      if (done) onNotice({ text: done, tone: 'info' })
      await Promise.all([conn.refreshStatus(), conn.refreshContexts()])
    } catch (e) {
      onNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' })
    }
  }

  const remove = (s: SourceStatus) => {
    if (!engine) return
    setConfirmRemove(null)
    setPicked((ids) => ids.filter((id) => id !== s.source.id))
    run(() => engine.removeSource({ id: s.source.id }), s.volume ? msg('folders.notice.removed', { name: s.source.name }) : msg('accounts.notice.removed', { name: s.source.name }))
  }

  const showLeftOut = (id: number) =>
    engine?.listSkipped({ sourceId: id, limit: LEFT_OUT_SHOWN }).then(
      (rows) => setLeftOut({ id, rows }),
      (e) => onNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' }),
    )
  const showFailed = (id: number) =>
    engine?.listFailed({ sourceId: id, limit: LEFT_OUT_SHOWN }).then(
      (rows) => setFailed({ id, rows }),
      (e) => onNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' }),
    )
  /** The patterns one source leaves out on top of the shared rules. The list under it is read again with them. */
  const setOwnPatterns = (s: FolderStatus, patterns: string[], done: string) =>
    engine && run(() => engine.setSourceIgnore({ id: s.source.id, patterns }).then(() => showLeftOut(s.source.id)), done)
  /** The folders of one source read although they look like a dataset. */
  const setReadAnyway = (s: FolderStatus, folders: string[], done: string) =>
    engine && run(() => engine.setSourceReadAnyway({ id: s.source.id, folders }).then(() => showLeftOut(s.source.id)), done)
  const addOwnPatterns = async (s: FolderStatus) => {
    // From the clipboard, as the shared lists are: one a line, or separated by commas.
    const names = (await actions.paste()).split(/[\n,]/).map((x) => x.trim()).filter(Boolean)
    if (!names.length) return onNotice({ text: msg('folders.own.pasteNothing'), tone: 'error' })
    setOwnPatterns(s, [...new Set([...s.source.config.excludeGlobs, ...names])], msg('folders.own.added', { names: names.join(', '), folder: s.source.name }))
  }

  const createContext = () => {
    const name = contextName.trim()
    if (!engine || !name || !picked.length) return
    run(async () => {
      await engine.saveContext({ name, sourceIds: picked })
      setContextName('')
      setPicked([])
    }, msg('contexts.notice.created', { name, handle: name.split(/\s+/)[0]! }))
  }

  /** In the field above the panes the arrows go through them, as they would through a list. Tab goes on to the pane's own controls. */
  const onFindKey = (event: KeyEvent) => {
    const by = event.key === 'down' ? 1 : event.key === 'up' ? -1 : 0
    if (!by || find) return
    setTab(PANES[Math.max(0, Math.min(PANES.length - 1, PANES.indexOf(tab) + by))]!)
    event.preventDefault()
  }

  /** The keys of the whole view, whichever control has them. */
  const onKeyDown = (event: KeyEvent) => {
    const cmd = mod(event)
    if (event.key === 'escape') {
      if (menuFor !== null) setMenuFor(null)
      else if (confirmRemove !== null) setConfirmRemove(null)
      else if (find) setFind('')
      else return
    } else if (cmd && PANES[Number(event.key) - 1]) setTab(PANES[Number(event.key) - 1]!)
    else return
    event.preventDefault()
  }

  const set = indexing.settings?.set
  /** What has not been asked yet. Writing down what is said is asked only once recordings or videos are read. */
  const offer =
    !set ? null
    : set.pictures === undefined ? { key: 'pictures', title: msg('folders.offer.pictures.title'), body: `${msg('folders.offer.pictures.body')} ${PICTURES_COST}`, done: msg('indexing.pictures.on') }
    : set.audio === undefined ? { key: 'audio', title: msg('folders.offer.audio.title'), body: `${msg('folders.offer.audio.body')} ${audioCost(set.pictures)}`, done: msg('indexing.audio.on') }
    : set.video === undefined ? { key: 'video', title: msg('folders.offer.video.title'), body: `${msg('folders.offer.video.body')} ${videoCost(set.pictures, set.audio)}`, done: msg('indexing.video.on') }
    : set.transcripts === undefined && (set.audio || set.video) ? { key: 'transcripts', title: msg('folders.offer.transcripts.title'), body: `${msg('folders.offer.transcripts.body')} ${TRANSCRIPTS_COST}`, done: msg('folders.offer.transcripts.done') }
    : null
  const ix = tab !== 'schedule' && tab !== 'media' && tab !== 'exclusions' ? null : indexingRows({ t, engine, settings: indexing.settings, pictures: conn.status?.pictures, audio: conn.status?.audio, video: conn.status?.video, transcripts: conn.status?.transcripts, actions, open: openList, onOpen: setOpenList, onNotice, refresh: () => (indexing.refresh(), void conn.refreshStatus()) })

  const sourceName = (id: number) => all.find((s) => s.source.id === id)?.source.name ?? msg('folders.removed')

  const sub = { color: t.secondary, fontSize: TYPE.small, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' } as const
  const why = { color: t.tertiary, fontSize: TYPE.caption, whiteSpace: 'nowrap', flexShrink: 0 } as const
  const subRow = { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, minHeight: 30, paddingLeft: PAST_ICON, paddingRight: SPACE.medium } as const

  /** What is listed under a source: the files it could not read, then what it leaves out and its own exclusions. */
  const under = (s: FolderStatus) => {
    const id = s.source.id
    const first = msg('folders.list.first', { count: LEFT_OUT_SHOWN })
    const notRead = failed?.id !== id ? [] : [
      ...failed.rows.map((r) => (
        <div key={`failed-${r.path}`} testId={`failed-${r.path}`} style={subRow}>
          <text style={sub}>{r.path}</text>
          <text style={{ ...why, maxWidth: 280, textOverflow: 'ellipsis' }}>{r.error}</text>
        </div>
      )),
      <Muted key="failed-note" t={t} text={`${failed.rows.length >= LEFT_OUT_SHOWN ? `${first} ` : ''}${failed.rows.length ? msg('folders.failed.note') : msg('folders.failed.none')}`} />,
    ]
    if (leftOut?.id !== id) return notRead
    const own = s.source.config.excludeGlobs
    const readAnyway = s.source.config.readAnyway ?? []
    const datasets = leftOut.rows.some((r) => r.why === 'dataset')
    return [
      ...notRead,
      <div key="own" style={{ ...subRow, minHeight: 36 }}>
        <text testId={`own-patterns-${id}`} style={{ ...sub, color: t.text }}>
          {own.length ? msg('folders.own.title', { name: s.source.name }) : msg('folders.own.none', { name: s.source.name })}
        </text>
        <Button t={t} testId={`own-add-${id}`} label={msg('folders.own.paste')} onClick={() => void addOwnPatterns(s)} />
      </div>,
      ...own.map((p) => (
        <div key={`own-${p}`} style={{ ...subRow, minHeight: 32, paddingLeft: PAST_ICON + SPACE.medium }}>
          <text style={sub}>{p}</text>
          <Button t={t} testId={`own-remove-${id}-${p}`} label={msg('common.remove')} onClick={() => setOwnPatterns(s, own.filter((x) => x !== p), msg('folders.own.removed', { name: p, folder: s.source.name }))} />
        </div>
      )),
      ...leftOut.rows.map((r) => (
        <div key={`left-${r.path}`} testId={`left-${r.path}`} style={{ ...subRow, minHeight: r.why === 'dataset' ? 32 : 26 }}>
          <text style={sub}>{`${r.path}${r.folder ? '/' : ''}`}</text>
          <text style={why}>{r.why === 'dataset' ? msg('folders.set.files', { count: r.files ?? 0 }) : msg(`folders.skip.${r.why}`)}</text>
          {r.why === 'dataset' && <Button t={t} testId={`read-anyway-${r.path}`} label={msg('folders.set.index')} onClick={() => setReadAnyway(s, [...readAnyway, r.path], msg('folders.set.indexed', { path: r.path, folder: s.source.name }))} />}
        </div>
      )),
      ...readAnyway.map((f) => (
        <div key={`read-${f}`} testId={`read-${f}`} style={{ ...subRow, minHeight: 32 }}>
          <text style={sub}>{`${f}/`}</text>
          <text style={why}>{msg('folders.set.isIndexed')}</text>
          <Button t={t} testId={`read-undo-${f}`} label={msg('folders.set.undo')} onClick={() => setReadAnyway(s, readAnyway.filter((x) => x !== f), msg('folders.set.undone', { path: f, folder: s.source.name }))} />
        </div>
      )),
      <Muted key="left-note" t={t} text={`${leftOut.rows.length >= LEFT_OUT_SHOWN ? `${first} ` : ''}${leftOut.rows.length ? msg('folders.left.note') : msg('folders.left.none')} ${msg('folders.left.rules')}`} />,
      ...(datasets ? [<Muted key="dataset-note" t={t} text={msg('folders.set.note')} />] : []),
    ]
  }

  /** What a pane is, above it, with what it offers to do. */
  const heading = (title: string, detail?: string, actions?: ReactNode) => (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 54, paddingTop: SPACE.small, paddingLeft: EDGE, paddingRight: EDGE, flexShrink: 0 }}>
      {/* From the top, so that a title stands at one height with a sentence under it or without. */}
      <div style={{ alignSelf: 'flex-start', display: 'flex', flexDirection: 'column', gap: SPACE.hair, flexGrow: 1, minWidth: 0 }}>
        <text testId="pane-title" style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600, whiteSpace: 'nowrap' }}>{title}</text>
        {detail && <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{detail}</text>}
      </div>
      {actions}
    </div>
  )

  let pane: ReactNode
  if (tab === 'sources') {
    pane = (
      <>
        {heading(paneLabel('sources'), msg('folders.detail'), (
          <>
            <Button t={t} testId="pause" label={paused ? msg('folders.resume') : msg('folders.pause')} onClick={() => onSetPaused(!paused)} disabled={!engine} />
            <Button t={t} testId="add-folder" tone="primary" label={msg('folders.add')} onClick={onAddFolder} disabled={!engine} />
          </>
        ))}
        {sources.length === 0 ? (
          <EmptyState t={t} icon="folder" title={msg('folders.empty.title')} body={msg('folders.empty.body')} />
        ) : (
          <PaneBody t={t}>
          {/* Each is asked once, pictures first: answering either way writes the setting, and the question is not put again. */}
          {engine && indexing.settings && offer && (
            <div style={{ width: '100%', paddingLeft: EDGE, paddingRight: EDGE, paddingBottom: SPACE.medium }}>
              <div testId={`${offer.key}-offer`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, paddingTop: SPACE.medium, paddingBottom: SPACE.medium, paddingLeft: SPACE.medium, paddingRight: SPACE.medium, borderRadius: RADIUS.card, backgroundColor: t.accentWash }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.tight, flexGrow: 1, minWidth: 0 }}>
                  <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 600 }}>{offer.title}</text>
                  <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 17 }}>{`${offer.body} ${msg('folders.offer.note')}`}</text>
                </div>
                {[false, true].map((on) => (
                  <Button
                    key={String(on)}
                    t={t}
                    testId={`${offer.key}-${on ? 'on' : 'later'}`}
                    tone={on ? 'primary' : 'plain'}
                    label={on ? msg('folders.offer.turnOn') : msg('folders.offer.notNow')}
                    onClick={() =>
                      run(async () => {
                        await engine.setIndexing({ ...indexing.settings!.set, [offer.key]: on })
                        indexing.refresh()
                      }, on ? offer.done : undefined)
                    }
                  />
                ))}
              </div>
            </div>
          )}
          <Card t={t}>
            {sources.map((s) => {
              const id = s.source.id
              const rows = under(s)
              return (
                <Fragment key={id}>
                  <SourceRow
                    t={t}
                    s={s}
                    beside={sourceLocation(s)}
                    detail={folderDetail(s)}
                    state={sourceStateLabel(s.state)}
                    ask={msg('folders.remove.ask')}
                    confirming={confirmRemove === id}
                    onCancelRemove={() => setConfirmRemove(null)}
                    onRemove={() => remove(s)}
                    menuOpen={menuFor === id}
                    onMenu={(open) => setMenuFor(open ? id : null)}
                    menu={[
                      { id: `rescan-${id}`, icon: 'refresh', label: msg('folders.menu.indexAgain'), disabled: !s.volume.online, run: () => engine && run(() => engine.rescanSource({ id }), msg('folders.notice.indexingAgain', { name: s.source.name })) },
                      { id: `left-out-${id}`, icon: 'forbidden-circle', label: leftOut?.id === id ? msg('folders.menu.hideExclusions') : msg('folders.menu.showExclusions'), run: () => (leftOut?.id === id ? setLeftOut(null) : void showLeftOut(id)) },
                      ...(s.errors > 0 ? [{ id: `failed-${id}`, icon: 'file-x' as const, label: failed?.id === id ? msg('folders.menu.hideNotIndexed') : msg('folders.menu.showNotIndexed'), run: () => (failed?.id === id ? setFailed(null) : void showFailed(id)) }] : []),
                      { id: `remove-${id}`, icon: 'minus-circle', label: msg('common.removeAsk'), tone: 'danger' as const, run: () => setConfirmRemove(id) },
                    ]}
                  />
                  {rows}
                  {rows.length > 0 && <div style={{ height: 6 }} />}
                </Fragment>
              )
            })}
          </Card>
          </PaneBody>
        )}
      </>
    )
  } else if (tab === 'accounts') {
    pane = (
      <AccountsPane
        t={t}
        engine={engine}
        accounts={accounts}
        actions={actions}
        heading={heading}
        run={run}
        onNotice={onNotice}
        confirming={confirmRemove}
        onConfirm={setConfirmRemove}
        onRemove={remove}
        menuFor={menuFor}
        onMenu={setMenuFor}
      />
    )
  } else if (tab === 'contexts') {
    pane = (
      <>
        {heading(paneLabel('contexts'), msg('contexts.detail'))}
        <PaneBody t={t}>
          {conn.contexts.length > 0 && (
            <Card t={t}>
              {conn.contexts.map((c) => (
                <SettingRow key={c.id} t={t} testId={`context-${c.id}`} title={`@${c.name}`} detail={c.sourceIds.length ? c.sourceIds.map(sourceName).join(', ') : msg('contexts.noFolders')}>
                  <Button t={t} testId={`delete-context-${c.id}`} label={msg('common.remove')} onClick={() => engine && run(() => engine.removeContext({ id: c.id }), msg('contexts.notice.removed', { name: c.name }))} />
                </SettingRow>
              ))}
            </Card>
          )}
          <SectionTitle t={t} title={msg('contexts.new')} detail={all.length ? undefined : msg('contexts.addFirst')} />
          {all.length > 0 && (
            <Card t={t}>
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minHeight: 44, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
                <TextField t={t} testId="context-name" label={msg('contexts.name.label')} value={contextName} placeholder={msg('contexts.name.placeholder')} onChange={setContextName} onSubmit={createContext} />
                <Button t={t} testId="create-context" tone={picked.length && contextName.trim() ? 'primary' : 'plain'} label={msg('contexts.create')} onClick={createContext} disabled={!picked.length || !contextName.trim()} />
              </div>
              {all.map((s) => (
                <div key={s.source.id} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 36, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
                  <Checkbox t={t} checked={picked.includes(s.source.id)} onToggle={() => setPicked((ids) => (ids.includes(s.source.id) ? ids.filter((x) => x !== s.source.id) : [...ids, s.source.id]))} testId={`pick-${s.source.id}`} label={msg('contexts.include', { name: s.source.name })} />
                  <text style={{ color: t.text, fontSize: TYPE.body, whiteSpace: 'nowrap', flexShrink: 0 }}>{s.source.name}</text>
                  <text style={{ color: t.tertiary, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{s.volume ? sourceLocation(s) : kindName(s.source.plugin)}</text>
                </div>
              ))}
            </Card>
          )}
          {all.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', minHeight: 30, paddingLeft: SPACE.wide, paddingRight: SPACE.wide }}>
              <text testId="context-hint" style={{ color: t.tertiary, fontSize: TYPE.small }}>
                {picked.length ? msg('contexts.selected', { count: picked.length }) : msg('contexts.select')}
              </text>
            </div>
          )}
        </PaneBody>
      </>
    )
  } else if (tab === 'schedule') {
    pane = (
      <>
        {heading(paneLabel('schedule'), msg('schedule.detail'))}
        <PaneBody t={t}>
          <Card t={t}>{ix?.when}</Card>
        </PaneBody>
      </>
    )
  } else if (tab === 'media') {
    pane = (
      <>
        {heading(paneLabel('media'), msg('media.detail'))}
        <PaneBody t={t}>
          <Card t={t}>{ix?.ocr}</Card>
          <SectionTitle t={t} title={msg('indexing.media.title')} detail={msg('indexing.media.detail')} />
          <Card t={t}>{ix?.what}</Card>
        </PaneBody>
      </>
    )
  } else if (tab === 'exclusions') {
    pane = (
      <>
        {heading(paneLabel('exclusions'), msg('exclusions.detail'))}
        <PaneBody t={t}>
          <SectionTitle t={t} title={msg('exclusions.excluded')} />
          <Card t={t}>{ix?.exclusions}</Card>
          <SectionTitle t={t} title={msg('exclusions.nameOnly.title')} detail={msg('exclusions.nameOnly.detail')} />
          <Card t={t}>{ix?.unread}</Card>
        </PaneBody>
      </>
    )
  } else if (tab === 'devices') {
    pane = (
      <>
        {heading(paneLabel('devices'), msg('devices.detail'))}
        <PaneBody t={t}>
          {deviceRows({ t, engine, status: devices.status, actions, confirming: confirmDevice, onConfirm: setConfirmDevice, recoveryCode, onRecoveryCode: setRecoveryCode, onNotice, refresh: devices.refresh })}
        </PaneBody>
      </>
    )
  } else if (tab === 'shared') {
    pane = (
      <>
        {heading(msg('devices.shared.title'), msg('devices.shared.detail'))}
        <PaneBody t={t} ref={sharedPane}>
          {sharedRows({ t, engine, status: devices.status, given: devices.given, givenTitle: activityTitle, sources: all, onDevices: () => setTab('devices'), onNotice, refresh: devices.refresh })}
        </PaneBody>
      </>
    )
  } else if (tab === 'agents') {
    pane = (
      <>
        {heading(paneLabel('agents'), msg('agents.detail'))}
        <PaneBody t={t}>
          {agentRows({ t, held: agents.held, change: agents.change, sources: all, contexts: conn.contexts, group: devices.status, actions, chooseFolder, onDevices: () => setTab('devices'), onActivity: () => (setTab('shared'), setToActivity(true)), onNotice })}
        </PaneBody>
      </>
    )
  } else if (tab === 'privacy') {
    pane = (
      <>
        {heading(paneLabel('privacy'))}
        <PaneBody t={t}>
          <SectionTitle t={t} title={msg('general.history')} detail={msg('general.history.detail')} />
          <Card t={t}>
            {history && (
              <SettingRow
                t={t}
                title={msg('general.history.learn')}
                detail={msg('general.history.learn.detail')}
              >
                <text testId="history-state" style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', flexShrink: 0 }}>
                  {`${history.enabled ? msg('common.on') : msg('common.off')} · ${msg('general.history.opens', { count: history.opens })}`}
                </text>
                {history.opens > 0 && <Button t={t} testId="history-clear" label={msg('common.clear')} onClick={() => changeHistory({ clear: true }, msg('general.history.cleared'))} />}
                <Switch t={t} testId="history-toggle" label={msg('general.history.learn')} checked={history.enabled} onToggle={() => changeHistory({ enabled: !history.enabled }, history.enabled ? msg('general.history.off') : msg('general.history.on'))} />
              </SettingRow>
            )}
          </Card>

          {(conn.status?.diskEncrypted === false || unsandboxed) && (
            <>
              <SectionTitle t={t} title={msg('privacy.security')} />
              <Card t={t}>
                {conn.status?.diskEncrypted === false && (
                  <SettingRow t={t} leading={<WarningIcon t={t} tone="warn" testId="disk-warning" />} title={msg('general.disk.title')} titleTestId="disk-state" detail={msg('general.disk.detail')}>
                    <StatusDot t={t} tone="warn" label={msg('general.disk.state')} />
                  </SettingRow>
                )}
                {unsandboxed && (
                  <SettingRow
                    t={t}
                    leading={<WarningIcon t={t} tone={conn.status?.sandbox === 'install' ? 'warn' : undefined} testId="sandbox-warning" />}
                    title={msg('general.sandbox.title')}
                    titleTestId="sandbox-state"
                    detail={
                      conn.status?.sandbox === 'install'
                        ? msg('general.sandbox.install')
                        : msg('general.sandbox.none')
                    }
                  >
                    <StatusDot t={t} tone={conn.status?.sandbox === 'install' ? 'warn' : 'idle'} label={msg('general.sandbox.state')} />
                  </SettingRow>
                )}
              </Card>
            </>
          )}
        </PaneBody>
      </>
    )
  } else {
    pane = (
      <>
        {heading(paneLabel('general'))}
        <PaneBody t={t}>
          {startsAtLogin !== null && (
            <>
              <SectionTitle t={t} title={msg('general.startup')} />
              <Card t={t}>
                <SettingRow t={t} title={msg('general.login.title')} detail={msg('general.login.detail')}>
                  <Switch t={t} testId="login-toggle" label={msg('general.login.title')} checked={startsAtLogin} onToggle={toggleLogin} />
                </SettingRow>
              </Card>
            </>
          )}

          <SectionTitle t={t} title={msg('general.shortcut')} />
          <Card t={t}>
            <SettingRow t={t} title={hotkey?.label ?? msg('general.shortcut.notSet')} detail={msg('shortcut.detail')}>
              {hotkey && !hotkey.registered && <Badge t={t} tone="warn" label={msg('general.shortcut.taken')} />}
              {!MAC && SHORTCUT_ELSEWHERE.command && <Button t={t} testId="copy-shortcut-command" label={msg('general.shortcut.copyCommand')} onClick={() => actions.copy(SHORTCUT_ELSEWHERE.command!).then(() => onNotice({ text: msg('general.shortcut.copied'), tone: 'info' }), fail)} />}
              {onChangeHotkey && <Button t={t} testId="change-hotkey" label={msg('general.shortcut.change')} onClick={onChangeHotkey} />}
            </SettingRow>
          </Card>

          <SectionTitle t={t} title={msg('general.updates')} detail={msg('general.updates.detail')} />
          <Card t={t}>
            {updates && (
              <SettingRow
                t={t}
                titleTestId="update-state"
                title={updates.latest ? msg('general.update.available', { version: updates.latest.version }) : msg('general.update.current', { version: updates.current })}
                detail={updates.latest ? (updates.packaged ? msg('general.update.packaged', { version: updates.current }) : updates.auto && !updates.autoError ? msg('general.update.auto', { version: updates.current }) : msg('general.update.manual', { version: updates.current })) : updates.checkedAt ? msg('general.update.upToDate') : undefined}
              >
                {updates.latest && <Button t={t} testId="update-notes" label={msg('general.update.notes')} onClick={() => actions.browse(updates.latest!.url).catch(fail)} />}
                {updates.latest ? (
                  <Button t={t} testId="update-install" tone="primary" label={updates.packaged ? msg('general.update.copyCommand') : installing ? msg('general.update.installing') : msg('general.update.install')} disabled={installing} onClick={install} />
                ) : (
                  <Button t={t} testId="update-check" label={msg('general.update.check')} onClick={checkNow} />
                )}
              </SettingRow>
            )}
            {updates && (
              <SettingRow t={t} title={msg('general.update.daily')} detail={updates.check ? undefined : msg('general.update.daily.off')}>
                <Switch
                  t={t}
                  testId="update-toggle"
                  label={msg('general.update.daily')}
                  checked={updates.check}
                  onToggle={() => engine?.updates({ check: !updates.check }).then(setUpdates, fail)}
                />
              </SettingRow>
            )}
            {updates && (
              <SettingRow t={t} indent dim={!updates.check || !!updates.packaged} title={msg('general.update.autoInstall')} detail={updates.packaged ? msg('general.update.autoInstall.packaged') : updates.auto ? msg('general.update.autoInstall.on') : msg('general.update.autoInstall.off')}>
                {!updates.packaged && (
                  <Checkbox
                    t={t}
                    testId="update-auto"
                    label={msg('general.update.autoInstall')}
                    checked={updates.auto}
                    onToggle={() => engine?.updates({ auto: !updates.auto }).then(setUpdates, fail)}
                  />
                )}
              </SettingRow>
            )}
          </Card>

          {onShowSetup && (
            <>
              <SectionTitle t={t} title={msg('general.setup')} />
              <Card t={t}>
                <SettingRow t={t} title={msg('general.setup.again')} detail={msg('general.setup.detail')}>
                  <Button t={t} testId="show-setup" label={msg('general.setup.show')} onClick={onShowSetup} />
                </SettingRow>
              </Card>
            </>
          )}
        </PaneBody>
      </>
    )
  }

  return (
    <div testId="sources-view" onKeyDown={onKeyDown} style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'row' }}>
        <div style={{ width: SIDEBAR_WIDTH, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: SPACE.hair, paddingTop: SPACE.medium, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRightWidth: 1, borderColor: t.separator }}>
          {/* The field has the keys as a pane opens: what is typed finds a setting, the arrows go through the panes, and Tab goes on to the pane's controls. */}
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 28, marginBottom: SPACE.small, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.raised, borderWidth: 1, borderColor: t.border, flexShrink: 0 }}>
            <svg source={ICONS.magnifier} style={{ width: 13, height: 13, color: t.tertiary, flexShrink: 0 }} />
            <input
              key={tab}
              testId="find-setting"
              autoFocus
              value={find}
              placeholder={msg('settings.find.placeholder')}
              onChange={(e) => setFind(e.value ?? '')}
              onSubmit={() => foundSettings[0] && setTab(foundSettings[0].pane)}
              onKeyDown={onFindKey}
              theme={{ caret: t.accent }}
              style={{ flexGrow: 1, minWidth: 0, fontSize: TYPE.small, height: 18, lineHeight: 18, color: t.text }}
            />
          </div>
          <div testId="sidebar-list" style={{ flexGrow: 1, flexBasis: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: SPACE.hair, paddingBottom: SPACE.small, overflow: 'scroll', scrollbarWidth: 0, keyboardFocusDim: false }}>
            {wanted.length === 0 &&
              PANE_GROUPS.map(({ group, panes }, i) => (
                <div key={group} style={{ display: 'flex', flexDirection: 'column', gap: SPACE.hair, flexShrink: 0, paddingTop: i ? SPACE.medium : 0 }}>
                  <text testId={`group-${group}`} style={{ color: t.tertiary, fontSize: TYPE.caption, fontWeight: 600, paddingLeft: SPACE.small, paddingBottom: SPACE.hair, whiteSpace: 'nowrap' }}>{msg(`settings.group.${group}`)}</text>
                  {panes.map((id) => (
                    <div
                      key={id}
                      ref={(el: PublicInstance | null) => {
                        if (el && tab === id) chosen.current = el
                      }}
                      testId={`tab-${id}`}
                      role="button"
                      aria-label={paneLabel(id)}
                      aria-selected={tab === id}
                      onClick={() => setTab(id)}
                      style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 28, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, flexShrink: 0, cursor: 'pointer', keyboardFocusDim: false, backgroundColor: tab === id ? t.button : undefined, hover: tab === id ? undefined : { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
                    >
                      <Icon name={PANE_ICONS[id]} size="small" color={tab === id ? t.text : t.secondary} />
                      <text style={{ color: tab === id ? t.text : t.secondary, fontSize: TYPE.body, fontWeight: 500, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{paneLabel(id)}</text>
                    </div>
                  ))}
                </div>
              ))}
            {foundSettings.map((f, i) => (
              <div
                key={`${f.pane}-${f.title}`}
                testId={`found-${i}`}
                role="button"
                aria-label={msg('settings.find.in', { title: f.title, pane: paneLabel(f.pane) })}
                onClick={() => setTab(f.pane)}
                style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 1, paddingTop: SPACE.tight, paddingBottom: SPACE.tight, paddingLeft: SPACE.medium, paddingRight: SPACE.small, borderRadius: RADIUS.control, flexShrink: 0, cursor: 'pointer', keyboardFocusDim: false, backgroundColor: i === 0 ? t.button : undefined, hover: i === 0 ? undefined : { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
              >
                <text style={{ color: t.text, fontSize: TYPE.small, fontWeight: 500, lineHeight: 16, lineClamp: 2 }}>{f.title}</text>
                <text style={{ color: t.tertiary, fontSize: TYPE.caption, whiteSpace: 'nowrap' }}>{paneLabel(f.pane)}</text>
              </div>
            ))}
            {wanted.length > 0 && foundSettings.length === 0 && (
              <text testId="found-none" style={{ color: t.tertiary, fontSize: TYPE.small, paddingLeft: SPACE.medium, paddingTop: SPACE.tight }}>{msg('settings.find.none')}</text>
            )}
          </div>
        </div>
        <div style={{ flexGrow: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{pane}</div>
      </div>

      <Footer t={t} {...footer}>
        {/* The first nine have a number. The arrows go through all of them. */}
        <div testId="pane-keys" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.tight, flexShrink: 0 }}>
          <Hint t={t} keys={keys('1-9')} label={msg('settings.panes')} />
          <Keys t={t} keys="↑↓" />
        </div>
      </Footer>
    </div>
  )
}

const LEFT_OUT_SHOWN = 60

/** The second line of a folder's row: its drive, what is indexed and what is not. */
function folderDetail(s: FolderStatus): string {
  const counts = s.items === s.indexed ? msg('folders.row.files', { count: s.items }) : msg('folders.row.indexedOf', { indexed: s.indexed, total: s.items })
  // A folder that looks like a dataset is said apart: its files are listed, by name.
  const { dataset, ...rules } = s.leftOut ?? {}
  const out = Object.values(rules).reduce((n, x) => n + x.folders + x.files, 0)
  const datasets = dataset ? msg('folders.row.sets', { count: dataset.folders }) : null
  return [s.volume.name, counts, s.errors ? msg('folders.row.notIndexed', { count: s.errors }) : null, out ? msg('folders.row.excluded', { count: out }) : null, datasets, s.volume.online ? null : msg('folders.row.connect', { name: s.volume.name })].filter(Boolean).join(' · ')
}
