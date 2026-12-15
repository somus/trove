import { useEffect, useState, type ReactNode } from 'react'
import { AT_LOGIN, keys, MAC, MACHINE, mod } from '../platform'
import type { KeyEvent } from '@gpuix/react'
import type { Context, HistoryStatus, SourceStatus } from '@trove/core/types'
import type { UpdateStatus } from '@trove/core/update'

import { formatCount, SOURCE_STATE_LABEL, sourceLocation } from '../format'
import { RADIUS, SPACE, TYPE, type Theme } from '../theme'
import type { FooterInfo, HotkeyInfo, Notice } from './App'
import { Badge, Button, Card, Checkbox, EmptyState, Footer, Hint, MoreMenu, ProgressBar, SectionTitle, SettingRow, StatusDot, Switch, type MenuItem } from './components'
import type { Connection } from './use-engine'
import type { Actions } from '../actions'
import { deviceRows, useDevices } from './DevicesSection'
import { audioCost, indexingRows, PICTURES_COST, TRANSCRIPTS_COST, useIndexing, videoCost } from './IndexingSection'

type Props = {
  t: Theme
  conn: Connection
  footer: FooterInfo
  paused: boolean
  onSetPaused: (paused: boolean) => void
  onAddFolder: () => void
  onNotice: (notice: Notice | null) => void
  hotkey: HotkeyInfo | null
  onChangeHotkey?: () => void
  actions: Actions
  /** The pane shown first. Default: the sources. */
  pane?: Pane
  /** Another pane was chosen: it is the one to open on next time. */
  onPane?: (pane: Pane) => void
}

/** How far a pane's words stand from its sides: where a row of a card puts them, so the heading lines up with the rows. */
const EDGE = SPACE.small + SPACE.medium
export const PANES = ['sources', 'contexts', 'indexing', 'exclusions', 'devices', 'general'] as const
export type Pane = (typeof PANES)[number]
const PANE_LABEL = { sources: 'Sources', contexts: 'Contexts', indexing: 'Indexing', exclusions: 'Exclusions', devices: 'Devices', general: 'General' } as const
const SIDEBAR_WIDTH = 172

/** What the field above the panes finds: a setting by its name or by a word for it, and the pane it is in. */
const FINDABLE: Array<{ pane: Pane; title: string; words?: string }> = [
  { pane: 'sources', title: 'Add a folder', words: 'source index new' },
  { pane: 'sources', title: 'Pause indexing', words: 'resume stop' },
  { pane: 'sources', title: 'Rescan a source', words: 'again refresh' },
  { pane: 'sources', title: 'Remove a source', words: 'delete forget' },
  { pane: 'sources', title: 'Files that could not be read', words: 'errors failed' },
  { pane: 'sources', title: 'Exclusions for one source', words: 'ignore skip left out' },
  { pane: 'contexts', title: 'Group sources into a context', words: '@ name' },
  { pane: 'indexing', title: 'On battery', words: 'power' },
  { pane: 'indexing', title: 'Time of day', words: 'nights hours schedule' },
  { pane: 'indexing', title: `Wait while the ${MACHINE} is hot`, words: 'heat temperature fan' },
  { pane: 'indexing', title: 'Gentle pace', words: 'slow speed fan' },
  { pane: 'indexing', title: `Slow down while the ${MACHINE} is warm`, words: 'heat temperature fan' },
  { pane: 'indexing', title: 'Read scanned pages and the text in pictures', words: 'ocr scans' },
  { pane: 'indexing', title: 'Find pictures by what they show', words: 'photos images screenshots' },
  { pane: 'indexing', title: 'Find recordings by how they sound', words: 'audio voice memos' },
  { pane: 'indexing', title: 'Find videos by what they show and how they sound', words: 'films clips movies' },
  { pane: 'indexing', title: 'Write down what is said', words: 'transcripts speech' },
  { pane: 'exclusions', title: 'Skip hidden files and folders', words: 'dot' },
  { pane: 'exclusions', title: 'Exclusions for every source', words: 'ignore skip folders names left out' },
  { pane: 'exclusions', title: 'Never read', words: 'keys passwords secrets private' },
  { pane: 'devices', title: 'Your devices', words: 'group invite join pair phone laptop' },
  { pane: 'devices', title: 'Shared from here', words: 'share sources' },
  { pane: 'devices', title: 'Recovery code', words: 'lost device' },
  { pane: 'devices', title: 'Given out', words: 'read copied agents mcp' },
  { pane: 'general', title: `Start Trove ${AT_LOGIN}`, words: 'startup launch boot' },
  { pane: 'general', title: 'Shortcut', words: 'hotkey key summon' },
  { pane: 'general', title: 'History', words: 'learn opened recent searches clear' },
  { pane: 'general', title: 'Updates', words: 'release version install new' },
]

export function SourcesView({ t, conn, footer, paused, onSetPaused, onAddFolder, onNotice, hotkey, onChangeHotkey, actions, pane: firstPane = 'sources', onPane }: Props) {
  const [tab, setTabState] = useState<Pane>(firstPane)
  /** What is typed into the field above the panes. */
  const [find, setFind] = useState('')
  const setTab = (pane: Pane) => {
    setTabState(pane)
    setFind('')
    if (pane !== tab) onPane?.(pane)
  }
  const wanted = find.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const foundSettings = wanted.length ? FINDABLE.filter((f) => wanted.every((w) => `${f.title} ${f.words ?? ''} ${PANE_LABEL[f.pane]}`.toLowerCase().includes(w))) : []
  const devices = useDevices(conn.engine)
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
  const sources = conn.status?.sources ?? []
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
      (e) => onNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' }),
    )
  }

  const fail = (e: unknown) => onNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' })

  /** Whether Trove starts at sign-in, read when Settings opens: the menu or a command may have changed it. Null where this run cannot be. */
  const [startsAtLogin, setStartsAtLogin] = useState<boolean | null>(null)
  useEffect(() => {
    if (tab === 'general') setStartsAtLogin(actions.login.state())
  }, [tab, actions])
  const toggleLogin = () => {
    try {
      actions.login.set(!startsAtLogin)
      onNotice({ text: startsAtLogin ? `Trove no longer starts ${AT_LOGIN}` : `Trove starts ${AT_LOGIN}`, tone: 'info' })
    } catch (e) {
      fail(e)
    }
    setStartsAtLogin(actions.login.state())
  }
  const [updates, setUpdates] = useState<UpdateStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  // Read again when the daemon's daily check finds a release.
  const found = conn.status?.update?.version
  useEffect(() => {
    engine?.updates({}).then(setUpdates, () => setUpdates(null))
  }, [engine, found, conn.status?.update?.auto])
  const checkNow = () =>
    engine?.updates({ now: true }).then((u) => {
      setUpdates(u)
      onNotice(u.error ? { text: `Could not ask for the latest release: ${u.error}`, tone: 'error' } : { text: u.latest ? `Trove ${u.latest.version} is available` : `Trove ${u.current} is the latest`, tone: 'info' })
      void conn.refreshStatus()
    }, fail)
  const install = () => {
    setInstalling(true)
    onNotice({ text: 'Downloading the new version. Trove opens again when it is installed.', tone: 'info', working: true })
    actions.update().catch((e) => {
      setInstalling(false)
      fail(e)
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
    run(() => engine.removeSource({ id: s.source.id }), `Removed ${s.source.name}`)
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
  const setOwnPatterns = (s: SourceStatus, patterns: string[], done: string) =>
    engine && run(() => engine.setSourceIgnore({ id: s.source.id, patterns }).then(() => showLeftOut(s.source.id)), `${done} ${s.source.name} is being scanned again.`)
  /** The folders of one source read although they look like a dataset. */
  const setReadAnyway = (s: SourceStatus, folders: string[], done: string) =>
    engine && run(() => engine.setSourceReadAnyway({ id: s.source.id, folders }).then(() => showLeftOut(s.source.id)), `${done} ${s.source.name} is being scanned again.`)
  const addOwnPatterns = async (s: SourceStatus) => {
    // From the clipboard, as the shared lists are: one a line, or separated by commas.
    const names = (await actions.paste()).split(/[\n,]/).map((x) => x.trim()).filter(Boolean)
    if (!names.length) return onNotice({ text: 'Copy the exclusions to add first, such as Archive/**, one a line or separated by commas.', tone: 'error' })
    setOwnPatterns(s, [...new Set([...s.source.config.excludeGlobs, ...names])], `Added ${names.join(', ')}.`)
  }

  const createContext = () => {
    const name = contextName.trim()
    if (!engine || !name || !picked.length) return
    run(async () => {
      await engine.saveContext({ name, sourceIds: picked })
      setContextName('')
      setPicked([])
    }, `Created context ${name}. Search it with @${name.split(/\s+/)[0]}`)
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
    : set.pictures === undefined ? { key: 'pictures', title: 'Find pictures by what they show?', body: `Trove can read photos and screenshots, so "beach at sunset" or the words on a receipt find them. ${PICTURES_COST}`, done: 'Pictures are read once their model is here.' }
    : set.audio === undefined ? { key: 'audio', title: 'Find recordings by how they sound?', body: `Trove can listen to voice memos, calls and talks, so describing what is heard finds the recording and the moment. Writing down the words is a separate step. ${audioCost(set.pictures)}`, done: 'Recordings are read once what reads them is here.' }
    : set.video === undefined ? { key: 'video', title: 'Find videos by what they show and how they sound?', body: `Trove can watch and listen to videos, so a scene or what is heard finds the video and the moment. ${videoCost(set.pictures, set.audio)}`, done: 'Videos are read once what reads them is here.' }
    : set.transcripts === undefined && (set.audio || set.video) ? { key: 'transcripts', title: 'Write down what is said in them?', body: `Trove can write down what is said in your recordings and videos, so the words find them and show beside the result. ${TRANSCRIPTS_COST}`, done: 'What is said is written down once its model is here.' }
    : null
  const ix = tab !== 'indexing' && tab !== 'exclusions' ? null : indexingRows({ t, engine, settings: indexing.settings, pictures: conn.status?.pictures, audio: conn.status?.audio, video: conn.status?.video, transcripts: conn.status?.transcripts, actions, open: openList, onOpen: setOpenList, onNotice, refresh: () => (indexing.refresh(), void conn.refreshStatus()) })

  const sourceName = (id: number) => sources.find((s) => s.source.id === id)?.source.name ?? 'Removed source'

  const list = { flexGrow: 1, minHeight: 0, paddingTop: SPACE.hair, paddingBottom: SPACE.medium, scrollbarColor: t.scrollbar, scrollbarWidth: 5 } as const
  const sub = { color: t.secondary, fontSize: TYPE.small, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' } as const
  const why = { color: t.tertiary, fontSize: TYPE.caption, whiteSpace: 'nowrap', flexShrink: 0 } as const
  const subRow = { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, minHeight: 30, paddingLeft: SPACE.wide + SPACE.large, paddingRight: SPACE.medium } as const

  /** What is listed under a source: the files it could not read, then what it leaves out and its own exclusions. */
  const under = (s: SourceStatus) => {
    const id = s.source.id
    const notRead = failed?.id !== id ? [] : [
      ...failed.rows.map((r) => (
        <div key={`failed-${r.path}`} testId={`failed-${r.path}`} style={subRow}>
          <text style={sub}>{r.path}</text>
          <text style={{ ...why, maxWidth: 280, textOverflow: 'ellipsis' }}>{r.error}</text>
        </div>
      )),
      <Muted key="failed-note" t={t} text={`${failed.rows.length >= LEFT_OUT_SHOWN ? `The first ${LEFT_OUT_SHOWN}. ` : ''}${failed.rows.length ? 'Each is read again when it changes, or when the source is rescanned.' : 'Every file could be read.'}`} />,
    ]
    if (leftOut?.id !== id) return notRead
    const own = s.source.config.excludeGlobs
    const readAnyway = s.source.config.readAnyway ?? []
    const datasets = leftOut.rows.some((r) => r.why === 'dataset')
    return [
      ...notRead,
      <div key="own" style={{ ...subRow, minHeight: 36 }}>
        <text testId={`own-patterns-${id}`} style={{ ...sub, color: t.text }}>
          {own.length ? `Exclusions for ${s.source.name} only` : `No exclusions for ${s.source.name} only (such as Archive/** or *.log)`}
        </text>
        <Button t={t} testId={`own-add-${id}`} label="Add Copied" onClick={() => void addOwnPatterns(s)} />
      </div>,
      ...own.map((p) => (
        <div key={`own-${p}`} style={{ ...subRow, minHeight: 32, paddingLeft: SPACE.wide + SPACE.large + SPACE.medium }}>
          <text style={sub}>{p}</text>
          <Button t={t} testId={`own-remove-${id}-${p}`} label="Remove" onClick={() => setOwnPatterns(s, own.filter((x) => x !== p), `Removed ${p}.`)} />
        </div>
      )),
      ...leftOut.rows.map((r) => (
        <div key={`left-${r.path}`} testId={`left-${r.path}`} style={{ ...subRow, minHeight: r.why === 'dataset' ? 32 : 26 }}>
          <text style={sub}>{`${r.path}${r.folder ? '/' : ''}`}</text>
          <text style={why}>{r.why === 'dataset' ? `looks like a dataset: ${formatCount(r.files ?? 0)} files listed by name` : SKIP_REASON[r.why]}</text>
          {r.why === 'dataset' && <Button t={t} testId={`read-anyway-${r.path}`} label="Read Anyway" onClick={() => setReadAnyway(s, [...readAnyway, r.path], `${r.path} will be read.`)} />}
        </div>
      )),
      ...readAnyway.map((f) => (
        <div key={`read-${f}`} testId={`read-${f}`} style={{ ...subRow, minHeight: 32 }}>
          <text style={sub}>{`${f}/`}</text>
          <text style={why}>read although it looks like a dataset</text>
          <Button t={t} testId={`read-undo-${f}`} label="Undo" onClick={() => setReadAnyway(s, readAnyway.filter((x) => x !== f), `${f} will be listed by name again.`)} />
        </div>
      )),
      <Muted key="left-note" t={t} text={`${leftOut.rows.length >= LEFT_OUT_SHOWN ? `The first ${LEFT_OUT_SHOWN}. ` : ''}${leftOut.rows.length ? 'A folder is listed once, not what is inside it. ' : 'Nothing is excluded. '}The rules for every source are in Exclusions.`} />,
      ...(datasets ? [<Muted key="dataset-note" t={t} text="A dataset holds hundreds of numbered pictures, recordings or videos. They are found by name, not read." />] : []),
    ]
  }

  /** What a pane is, above it, with what it offers to do. */
  const heading = (title: string, detail?: string, actions?: ReactNode) => (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 54, paddingTop: SPACE.small, paddingLeft: EDGE, paddingRight: EDGE, flexShrink: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.hair, flexGrow: 1, minWidth: 0 }}>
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
        {heading('Sources', 'The folders Trove reads. Files stay where they are.', (
          <>
            <Button t={t} testId="pause" label={paused ? 'Resume Indexing' : 'Pause Indexing'} onClick={() => onSetPaused(!paused)} disabled={!engine} />
            <Button t={t} testId="add-folder" tone="primary" label={'Add Folder…'} onClick={onAddFolder} disabled={!engine} />
          </>
        ))}
        {sources.length === 0 ? (
          <EmptyState t={t} title="No sources yet" body={`Add a folder to start indexing. Everything stays on this ${MACHINE}.`} />
        ) : (
          <virtual-list style={list}>
          {/* Each is asked once, pictures first: answering either way writes the setting, and the question is not put again. */}
          {engine && indexing.settings && offer && (
            <div style={{ width: '100%', paddingLeft: EDGE, paddingRight: EDGE, paddingBottom: SPACE.medium }}>
              <div testId={`${offer.key}-offer`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, paddingTop: SPACE.medium, paddingBottom: SPACE.medium, paddingLeft: SPACE.medium, paddingRight: SPACE.medium, borderRadius: RADIUS.card, backgroundColor: t.accentWash }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.tight, flexGrow: 1, minWidth: 0 }}>
                  <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 600 }}>{offer.title}</text>
                  <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 17 }}>{`${offer.body} Nothing leaves this ${MACHINE}. You can change this in Settings.`}</text>
                </div>
                {(['Not Now', 'Turn On'] as const).map((label) => (
                  <Button
                    key={label}
                    t={t}
                    testId={`${offer.key}-${label === 'Turn On' ? 'on' : 'later'}`}
                    tone={label === 'Turn On' ? 'primary' : 'plain'}
                    label={label}
                    onClick={() =>
                      run(async () => {
                        await engine.setIndexing({ ...indexing.settings!.set, [offer.key]: label === 'Turn On' })
                        indexing.refresh()
                      }, label === 'Turn On' ? offer.done : undefined)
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
                <div key={id} style={{ display: 'flex', flexDirection: 'column' }}>
                  <SourceRow
                    t={t}
                    s={s}
                    confirming={confirmRemove === id}
                    onCancelRemove={() => setConfirmRemove(null)}
                    onRemove={() => remove(s)}
                    menuOpen={menuFor === id}
                    onMenu={(open) => setMenuFor(open ? id : null)}
                    menu={[
                      { id: `rescan-${id}`, label: 'Rescan', disabled: !s.volume.online, run: () => engine && run(() => engine.rescanSource({ id }), `Rescanning ${s.source.name}`) },
                      { id: `left-out-${id}`, label: leftOut?.id === id ? 'Hide Exclusions' : 'Exclusions', run: () => (leftOut?.id === id ? setLeftOut(null) : void showLeftOut(id)) },
                      ...(s.errors > 0 ? [{ id: `failed-${id}`, label: failed?.id === id ? 'Hide Not Read' : 'Not Read', run: () => (failed?.id === id ? setFailed(null) : void showFailed(id)) }] : []),
                      { id: `remove-${id}`, label: 'Remove…', tone: 'danger' as const, run: () => setConfirmRemove(id) },
                    ]}
                  />
                  {rows}
                  {rows.length > 0 && <div style={{ height: 6 }} />}
                </div>
              )
            })}
          </Card>
          </virtual-list>
        )}
      </>
    )
  } else if (tab === 'contexts') {
    pane = (
      <>
        {heading('Contexts', 'Named groups of sources. Search one with @name.')}
        <virtual-list style={list}>
          {conn.contexts.length > 0 && (
            <Card t={t} testId="contexts">
              {conn.contexts.map((c) => (
                <SettingRow key={c.id} t={t} testId={`context-${c.id}`} title={`@${c.name}`} detail={c.sourceIds.length ? c.sourceIds.map(sourceName).join(', ') : 'No sources'}>
                  <Button t={t} testId={`delete-context-${c.id}`} label="Delete" onClick={() => engine && run(() => engine.removeContext({ id: c.id }), `Deleted context ${c.name}`)} />
                </SettingRow>
              ))}
            </Card>
          )}
          <SectionTitle t={t} title="New context" detail={sources.length ? undefined : 'Add a source first.'} />
          {sources.length > 0 && (
            <Card t={t}>
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minHeight: 44, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
                <div style={{ flexGrow: 1, minWidth: 0, height: 26, borderRadius: RADIUS.control, backgroundColor: t.raised, borderWidth: 1, borderColor: t.border, display: 'flex', alignItems: 'center', paddingLeft: SPACE.small, paddingRight: SPACE.small }}>
                  <input
                    testId="context-name"
                    value={contextName}
                    placeholder="A name, such as NGO"
                    onChange={(e) => setContextName(e.value ?? '')}
                    onSubmit={createContext}
                    theme={{ caret: t.accent }}
                    style={{ flexGrow: 1, minWidth: 0, fontSize: TYPE.small, height: 18, lineHeight: 18, color: t.text }}
                  />
                </div>
                <Button t={t} testId="create-context" tone={picked.length && contextName.trim() ? 'primary' : 'plain'} label="Create" onClick={createContext} disabled={!picked.length || !contextName.trim()} />
              </div>
              {sources.map((s) => (
                <div key={s.source.id} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 36, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
                  <Checkbox t={t} checked={picked.includes(s.source.id)} onToggle={() => setPicked((ids) => (ids.includes(s.source.id) ? ids.filter((x) => x !== s.source.id) : [...ids, s.source.id]))} testId={`pick-${s.source.id}`} label={`Include ${s.source.name} in the new context`} />
                  <text style={{ color: t.text, fontSize: TYPE.body, whiteSpace: 'nowrap', flexShrink: 0 }}>{s.source.name}</text>
                  <text style={{ color: t.tertiary, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{sourceLocation(s)}</text>
                </div>
              ))}
            </Card>
          )}
          {sources.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', minHeight: 30, paddingLeft: SPACE.wide, paddingRight: SPACE.wide }}>
              <text testId="context-hint" style={{ color: t.tertiary, fontSize: TYPE.small }}>
                {picked.length ? `${picked.length} ${picked.length === 1 ? 'source' : 'sources'} ticked. Name the group and create it.` : 'Tick the sources the context groups.'}
              </text>
            </div>
          )}
        </virtual-list>
      </>
    )
  } else if (tab === 'indexing') {
    pane = (
      <>
        {heading('Indexing', 'When Trove reads files, and what it reads in them.')}
        <virtual-list style={list}>
          <SectionTitle t={t} title="When" />
          <Card t={t}>{ix?.when}</Card>
          <SectionTitle t={t} title="Pictures, recordings and videos" detail={`Found by what is in them. Nothing leaves this ${MACHINE}.`} />
          <Card t={t}>{ix?.what}</Card>
        </virtual-list>
      </>
    )
  } else if (tab === 'exclusions') {
    pane = (
      <>
        {heading('Exclusions', 'What no source reads or lists. Every list is yours to change.')}
        <virtual-list style={list}>
          <SectionTitle t={t} title="Left out" />
          <Card t={t}>{ix?.exclusions}</Card>
          <SectionTitle t={t} title="Never read" detail="Listed by name, their contents closed: keys, password exports." />
          <Card t={t}>{ix?.unread}</Card>
        </virtual-list>
      </>
    )
  } else if (tab === 'devices') {
    pane = (
      <>
        {heading('Devices', 'Your devices search and copy from each other once they are in one group.')}
        <virtual-list style={list}>
          {deviceRows({ t, engine, status: devices.status, given: devices.given, sources, actions, confirming: confirmDevice, onConfirm: setConfirmDevice, recoveryCode, onRecoveryCode: setRecoveryCode, onNotice, refresh: devices.refresh })}
        </virtual-list>
      </>
    )
  } else {
    pane = (
      <>
        {heading('General')}
        <virtual-list style={list}>
          {startsAtLogin !== null && (
            <>
              <SectionTitle t={t} title="Startup" />
              <Card t={t}>
                <SettingRow t={t} title={`Start Trove ${AT_LOGIN}`} detail={MAC ? 'It waits in the menu bar without showing its panel, and indexing carries on.' : 'Its daemon starts, so indexing carries on and a search answers at once.'}>
                  <Switch t={t} testId="login-toggle" label={`Start Trove ${AT_LOGIN}`} checked={startsAtLogin} onToggle={toggleLogin} />
                </SettingRow>
              </Card>
            </>
          )}

          <SectionTitle t={t} title="Shortcut" />
          <Card t={t}>
            <SettingRow t={t} title={hotkey?.label ?? 'Not set'} detail="Summons the search panel from any app.">
              {hotkey && !hotkey.registered && <Badge t={t} tone="warn" label="Taken by another app" />}
              {onChangeHotkey && <Button t={t} testId="change-hotkey" label="Change" onClick={onChangeHotkey} />}
            </SettingRow>
          </Card>

          <SectionTitle t={t} title="History" detail={`What you open, kept on this ${MACHINE} only.`} />
          <Card t={t}>
            {history && (
              <SettingRow
                t={t}
                title="Learn from what you open"
                detail="A result you open comes first the next time you run that search, and the files you opened last are listed before you type."
              >
                <text testId="history-state" style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', flexShrink: 0 }}>
                  {`${history.enabled ? 'On' : 'Off'} · ${formatCount(history.opens)} opened ${history.opens === 1 ? 'result' : 'results'} recorded`}
                </text>
                {history.opens > 0 && <Button t={t} testId="history-clear" label="Clear" onClick={() => changeHistory({ clear: true }, 'History cleared')} />}
                <Switch t={t} testId="history-toggle" label="Learn from what you open" checked={history.enabled} onToggle={() => changeHistory({ enabled: !history.enabled }, history.enabled ? 'History is off' : 'History is on')} />
              </SettingRow>
            )}
          </Card>

          <SectionTitle t={t} title="Updates" detail="Once a day Trove asks GitHub for the latest release. Nothing about you or your files is sent." />
          <Card t={t}>
            {updates && (
              <SettingRow
                t={t}
                titleTestId="update-state"
                title={updates.latest ? `Trove ${updates.latest.version} is available` : `Trove ${updates.current}`}
                detail={updates.latest ? (updates.auto && !updates.autoError ? `This is ${updates.current}. It is installed once this window and the search panel are closed; indexing carries on where it stopped.` : `This is ${updates.current}. Installing it restarts Trove; indexing carries on where it stopped.`) : updates.checkedAt ? 'This is the latest release.' : undefined}
              >
                {updates.latest && <Button t={t} testId="update-notes" label="What's New" onClick={() => actions.browse(updates.latest!.url).catch(fail)} />}
                {updates.latest ? (
                  <Button t={t} testId="update-install" tone="primary" label={installing ? 'Installing…' : 'Install'} disabled={installing} onClick={install} />
                ) : (
                  <Button t={t} testId="update-check" label="Check Now" onClick={checkNow} />
                )}
              </SettingRow>
            )}
            {updates && (
              <SettingRow t={t} title="Look for a new release every day" detail={updates.check ? undefined : 'Off: Trove makes no request of its own. Check Now still asks once.'}>
                <Switch
                  t={t}
                  testId="update-toggle"
                  label="Look for a new release every day"
                  checked={updates.check}
                  onToggle={() => engine?.updates({ check: !updates.check }).then(setUpdates, fail)}
                />
              </SettingRow>
            )}
            {updates && (
              <SettingRow t={t} indent dim={!updates.check} title="Install new releases automatically" detail={updates.auto ? 'While no window of Trove is open. Trove restarts, and indexing carries on where it stopped.' : 'Off: Trove says when a release is out and leaves installing it to you.'}>
                <Checkbox
                  t={t}
                  testId="update-auto"
                  label="Install new releases automatically"
                  checked={updates.auto}
                  onToggle={() => engine?.updates({ auto: !updates.auto }).then(setUpdates, fail)}
                />
              </SettingRow>
            )}
          </Card>
        </virtual-list>
      </>
    )
  }

  return (
    <div testId="sources-view" onKeyDown={onKeyDown} style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'row' }}>
        <div style={{ width: SIDEBAR_WIDTH, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: SPACE.hair, paddingTop: SPACE.medium, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRightWidth: 1, borderColor: t.separator }}>
          {/* The field has the keys as a pane opens: what is typed finds a setting, the arrows go through the panes, and Tab goes on to the pane's controls. */}
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 28, marginBottom: SPACE.small, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.raised, borderWidth: 1, borderColor: t.border, flexShrink: 0 }}>
            <svg source={FIND_SVG} style={{ width: 13, height: 13, color: t.tertiary, flexShrink: 0 }} />
            <input
              key={tab}
              testId="find-setting"
              autoFocus
              value={find}
              placeholder="Search"
              onChange={(e) => setFind(e.value ?? '')}
              onSubmit={() => foundSettings[0] && setTab(foundSettings[0].pane)}
              onKeyDown={onFindKey}
              theme={{ caret: t.accent }}
              style={{ flexGrow: 1, minWidth: 0, fontSize: TYPE.small, height: 18, lineHeight: 18, color: t.text }}
            />
          </div>
          {wanted.length === 0 &&
            PANES.map((id) => (
              <div
                key={id}
                testId={`tab-${id}`}
                role="button"
                aria-label={PANE_LABEL[id]}
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                style={{ display: 'flex', alignItems: 'center', height: 30, paddingLeft: SPACE.medium, paddingRight: SPACE.small, borderRadius: RADIUS.control, flexShrink: 0, cursor: 'pointer', keyboardFocusDim: false, backgroundColor: tab === id ? t.button : undefined, hover: tab === id ? undefined : { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
              >
                <text style={{ color: tab === id ? t.text : t.secondary, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap' }}>{PANE_LABEL[id]}</text>
              </div>
            ))}
          {foundSettings.map((f, i) => (
            <div
              key={`${f.pane}-${f.title}`}
              testId={`found-${i}`}
              role="button"
              aria-label={`${f.title}, in ${PANE_LABEL[f.pane]}`}
              onClick={() => setTab(f.pane)}
              style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 1, paddingTop: SPACE.tight, paddingBottom: SPACE.tight, paddingLeft: SPACE.medium, paddingRight: SPACE.small, borderRadius: RADIUS.control, flexShrink: 0, cursor: 'pointer', keyboardFocusDim: false, backgroundColor: i === 0 ? t.button : undefined, hover: i === 0 ? undefined : { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
            >
              <text style={{ color: t.text, fontSize: TYPE.small, fontWeight: 500, lineHeight: 16, lineClamp: 2 }}>{f.title}</text>
              <text style={{ color: t.tertiary, fontSize: TYPE.caption, whiteSpace: 'nowrap' }}>{PANE_LABEL[f.pane]}</text>
            </div>
          ))}
          {wanted.length > 0 && foundSettings.length === 0 && (
            <text testId="found-none" style={{ color: t.tertiary, fontSize: TYPE.small, paddingLeft: SPACE.medium, paddingTop: SPACE.tight }}>No setting by that name</text>
          )}
        </div>
        <div style={{ flexGrow: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{pane}</div>
      </div>

      <Footer t={t} {...footer}>
        <Hint t={t} keys={keys('1-6')} label="Panes" />
      </Footer>
    </div>
  )
}

const FIND_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3"/></svg>'

const LEFT_OUT_SHOWN = 60
const SKIP_REASON = {
  hidden: 'hidden',
  folder: 'dependency or system folder',
  project: 'build folder in a code project',
  package: 'app or bundle',
  optout: 'marked not to be indexed',
  library: 'the Library folder',
  pattern: 'one of your exclusions',
  dataset: 'looks like a dataset',
} as const

const STATE_TONE = { idle: 'ok', scanning: 'busy', indexing: 'busy', offline: 'warn', paused: 'idle', error: 'error' } as const

function SourceRow({ t, s, confirming, onCancelRemove, onRemove, menu, menuOpen, onMenu }: {
  t: Theme
  s: SourceStatus
  confirming: boolean
  onCancelRemove: () => void
  onRemove: () => void
  /** What the row does not show: rescan, what it leaves out, what it could not read, remove. */
  menu: MenuItem[]
  menuOpen: boolean
  onMenu: (open: boolean) => void
}) {
  const offline = !s.volume.online
  const id = s.source.id
  const counts = s.items === s.indexed ? `${formatCount(s.items)} items` : `${formatCount(s.indexed)} of ${formatCount(s.items)} indexed`
  // A folder that looks like a dataset is said apart: its files are listed, by name.
  const { dataset, ...rules } = s.leftOut ?? {}
  const out = Object.values(rules).reduce((n, x) => n + x.folders + x.files, 0)
  const datasets = dataset ? `${formatCount(dataset.folders)} dataset ${dataset.folders === 1 ? 'folder' : 'folders'}` : null
  const detail = [s.volume.name, counts, s.errors ? `${formatCount(s.errors)} could not be read` : null, out ? `${formatCount(out)} excluded` : null, datasets].filter(Boolean).join(' · ')
  return (
    <div testId={`source-${id}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 54, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.tight, flexGrow: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minWidth: 0 }}>
          <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap', flexShrink: 0 }}>{s.source.name}</text>
          <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{sourceLocation(s)}</text>
        </div>
        <text style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {offline ? `${detail} · connect ${s.volume.name} to update` : detail}
        </text>
      </div>
      {confirming ? (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
          <text style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>Remove from Trove? Files are not touched.</text>
          <Button t={t} testId={`cancel-remove-${id}`} label="Cancel" onClick={onCancelRemove} />
          <Button t={t} testId={`confirm-remove-${id}`} tone="danger" label="Remove" onClick={onRemove} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, flexShrink: 0 }}>
          {s.state === 'indexing' && s.items > 0 && <ProgressBar t={t} testId={`progress-${id}`} value={s.indexed / s.items} />}
          <StatusDot t={t} testId={`state-${id}`} tone={STATE_TONE[s.state]} label={SOURCE_STATE_LABEL[s.state]} />
          <MoreMenu t={t} testId={`more-${id}`} label={`Actions for ${s.source.name}`} items={menu} open={menuOpen} onOpenChange={onMenu} />
        </div>
      )}
    </div>
  )
}

function Muted({ t, text }: { t: Theme; text: string }) {
  return (
    <div style={{ minHeight: 26, paddingLeft: SPACE.wide + SPACE.large, paddingRight: SPACE.medium, display: 'flex', alignItems: 'center' }}>
      <text style={{ color: t.tertiary, fontSize: TYPE.small }}>{text}</text>
    </div>
  )
}
