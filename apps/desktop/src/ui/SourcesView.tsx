import { useEffect, useState } from 'react'
import { AT_LOGIN, keys, MAC, MACHINE, mod } from '../platform'
import type { KeyEvent } from '@gpuix/react'
import type { Context, HistoryStatus, SourceStatus } from '@trove/core/types'
import type { UpdateStatus } from '@trove/core/update'

import { formatCount, SOURCE_STATE_LABEL, sourceLocation } from '../format'
import { RADIUS, TYPE, type Theme } from '../theme'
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
  onBack: () => void
  /** Sources or contexts changed; re-run the search. */
  onChanged: () => void
  onNotice: (notice: Notice | null) => void
  hotkey: HotkeyInfo | null
  onChangeHotkey?: () => void
  actions: Actions
  /** The tab shown first. Default: the sources. */
  tab?: Tab
}

export const TABS = ['sources', 'devices', 'settings'] as const
export type Tab = (typeof TABS)[number]
const TAB_LABEL = { sources: 'Sources', devices: 'Devices', settings: 'Settings' } as const

export function SourcesView({ t, conn, footer, paused, onSetPaused, onAddFolder, onBack, onChanged, onNotice, hotkey, onChangeHotkey, actions, tab: firstTab = 'sources' }: Props) {
  const [tab, setTab] = useState<Tab>(firstTab)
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
    if (tab === 'settings') setStartsAtLogin(actions.login.state())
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
      onChanged()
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

  const onKeyDown = (event: KeyEvent) => {
    const cmd = mod(event)
    if (event.key === 'escape') {
      if (menuFor !== null) setMenuFor(null)
      else if (confirmRemove !== null) setConfirmRemove(null)
      else onBack()
    } else if (event.key === ',' && cmd) onBack()
    else if (cmd && TABS[Number(event.key) - 1]) setTab(TABS[Number(event.key) - 1]!)
    else return
    event.preventDefault()
  }

  // The context name has the focus on the Sources tab; with no such field, the tab row takes the keys.
  const keysHere = tab !== 'sources' || sources.length === 0
  const set = indexing.settings?.set
  /** What has not been asked yet. Writing down what is said is asked only once recordings or videos are read. */
  const offer =
    !set ? null
    : set.pictures === undefined ? { key: 'pictures', title: 'Find pictures by what they show?', body: `Trove can read photos and screenshots, so "beach at sunset" or the words on a receipt find them. ${PICTURES_COST}`, done: 'Pictures are read once their model is here.' }
    : set.audio === undefined ? { key: 'audio', title: 'Find recordings by how they sound?', body: `Trove can listen to voice memos, calls and talks, so describing what is heard finds the recording and the moment. Writing down the words is a separate step. ${audioCost(set.pictures)}`, done: 'Recordings are read once what reads them is here.' }
    : set.video === undefined ? { key: 'video', title: 'Find videos by what they show and how they sound?', body: `Trove can watch and listen to videos, so a scene or what is heard finds the video and the moment. ${videoCost(set.pictures, set.audio)}`, done: 'Videos are read once what reads them is here.' }
    : set.transcripts === undefined && (set.audio || set.video) ? { key: 'transcripts', title: 'Write down what is said in them?', body: `Trove can write down what is said in your recordings and videos, so the words find them and show beside the result. ${TRANSCRIPTS_COST}`, done: 'What is said is written down once its model is here.' }
    : null
  const ix = tab !== 'settings' ? null : indexingRows({ t, engine, settings: indexing.settings, pictures: conn.status?.pictures, audio: conn.status?.audio, video: conn.status?.video, transcripts: conn.status?.transcripts, actions, open: openList, onOpen: setOpenList, onNotice, refresh: () => (indexing.refresh(), void conn.refreshStatus()) })

  const sourceName = (id: number) => sources.find((s) => s.source.id === id)?.source.name ?? 'Removed source'

  const list = { flexGrow: 1, minHeight: 0, paddingTop: 2, paddingBottom: 14, scrollbarColor: t.scrollbar, scrollbarWidth: 5 } as const
  const sub = { color: t.secondary, fontSize: TYPE.small, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' } as const
  const why = { color: t.tertiary, fontSize: TYPE.caption, whiteSpace: 'nowrap', flexShrink: 0 } as const
  const subRow = { display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 30, paddingLeft: 42, paddingRight: 12 } as const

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
        <div key={`own-${p}`} style={{ ...subRow, minHeight: 32, paddingLeft: 56 }}>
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
      <Muted key="left-note" t={t} text={`${leftOut.rows.length >= LEFT_OUT_SHOWN ? `The first ${LEFT_OUT_SHOWN}. ` : ''}${leftOut.rows.length ? 'A folder is listed once, not what is inside it. ' : 'Nothing is excluded. '}The rules for every source are in the Settings tab.`} />,
      ...(datasets ? [<Muted key="dataset-note" t={t} text="A dataset holds hundreds of numbered pictures, recordings or videos. They are found by name, not read." />] : []),
    ]
  }

  return (
    <div testId="sources-view" style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, height: 54, paddingTop: 6, paddingLeft: 14, paddingRight: 16, flexShrink: 0 }}>
        {/* Keys go to whatever has the focus: the context name on the Sources tab, this row on a tab with no field. */}
        <div key={keysHere ? tab : 'idle'} tabIndex={keysHere ? 0 : undefined} autoFocus={keysHere} onKeyDown={onKeyDown} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 2, flexGrow: 1, minWidth: 0 }}>
          {TABS.map((id) => (
            <div
              key={id}
              testId={`tab-${id}`}
              role="button"
              aria-label={TAB_LABEL[id]}
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              style={{ display: 'flex', alignItems: 'center', height: 28, paddingLeft: 11, paddingRight: 11, borderRadius: RADIUS.control, flexShrink: 0, cursor: 'pointer', backgroundColor: tab === id ? t.button : undefined, hover: tab === id ? undefined : { backgroundColor: t.hoverRow } }}
            >
              <text style={{ color: tab === id ? t.text : t.secondary, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap' }}>{TAB_LABEL[id]}</text>
            </div>
          ))}
        </div>
        {tab === 'sources' && <Button t={t} testId="pause" label={paused ? 'Resume Indexing' : 'Pause Indexing'} onClick={() => onSetPaused(!paused)} disabled={!engine} />}
        {tab === 'sources' && <Button t={t} testId="add-folder" tone="primary" label={'Add Folder…'} onClick={onAddFolder} disabled={!engine} />}
      </div>
      <div style={{ height: 1, backgroundColor: t.separator, flexShrink: 0 }} />

      {tab === 'devices' && (
        <virtual-list style={list}>
          {deviceRows({ t, engine, status: devices.status, given: devices.given, sources, actions, confirming: confirmDevice, onConfirm: setConfirmDevice, recoveryCode, onRecoveryCode: setRecoveryCode, onNotice, refresh: devices.refresh })}
        </virtual-list>
      )}

      {tab === 'settings' && (
        <virtual-list style={list}>
          <SectionTitle t={t} title="Indexing" detail="When Trove reads files." />
          <Card t={t}>{ix?.when}</Card>

          <SectionTitle t={t} title="Pictures, recordings and videos" detail={`Found by what is in them. Nothing leaves this ${MACHINE}.`} />
          <Card t={t}>{ix?.what}</Card>

          <SectionTitle t={t} title="Exclusions" detail="What no source reads or lists. Every list is yours to change." />
          <Card t={t}>{ix?.exclusions}</Card>

          <SectionTitle t={t} title="Never read" detail="Files listed by name whose contents stay closed, such as keys and password exports." />
          <Card t={t}>{ix?.unread}</Card>

          {startsAtLogin !== null && (
            <>
              <SectionTitle t={t} title="Startup" />
              <Card t={t}>
                <SettingRow t={t} title={`Start Trove ${AT_LOGIN}`} detail={MAC ? 'It waits in the menu bar without showing this panel, and indexing carries on.' : 'Its daemon starts, so indexing carries on and a search answers at once.'}>
                  <Switch t={t} testId="login-toggle" label={`Start Trove ${AT_LOGIN}`} checked={startsAtLogin} onToggle={toggleLogin} />
                </SettingRow>
              </Card>
            </>
          )}

          <SectionTitle t={t} title="Shortcut" />
          <Card t={t}>
            <SettingRow t={t} title={hotkey?.label ?? 'Not set'} detail="Summons this panel from any app.">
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
                detail={updates.latest ? (updates.auto && !updates.autoError ? `This is ${updates.current}. It is installed once this panel is closed; indexing carries on where it stopped.` : `This is ${updates.current}. Installing it restarts Trove; indexing carries on where it stopped.`) : updates.checkedAt ? 'This is the latest release.' : undefined}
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
              <SettingRow t={t} indent dim={!updates.check} title="Install new releases automatically" detail={updates.auto ? 'While this panel is closed. Trove restarts, and indexing carries on where it stopped.' : 'Off: Trove says when a release is out and leaves installing it to you.'}>
                <Switch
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
      )}

      {tab !== 'sources' ? null : sources.length === 0 ? (
        <EmptyState t={t} title="No sources yet" body={`Add a folder to start indexing. Everything stays on this ${MACHINE}.`} />
      ) : (
        <virtual-list style={{ ...list, paddingTop: 12 }}>
          {/* Each is asked once, pictures first: answering either way writes the setting, and the question is not put again. */}
          {engine && indexing.settings && offer && (
            <div style={{ width: '100%', paddingLeft: 16, paddingRight: 16, paddingBottom: 12 }}>
              <div testId={`${offer.key}-offer`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 10, paddingBottom: 10, paddingLeft: 14, paddingRight: 12, borderRadius: RADIUS.card, backgroundColor: t.accentWash }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flexGrow: 1, minWidth: 0 }}>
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
                    picked={picked.includes(id)}
                    confirming={confirmRemove === id}
                    onPick={() => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))}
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

      {/* Contexts stay in view under the list: the ones there are, and the bar that makes one from the ticked sources. */}
      {tab === 'sources' && sources.length > 0 && (
        <div style={{ borderTopWidth: 1, borderColor: t.separator, display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
          <div testId="contexts" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingLeft: 20, paddingRight: 16, overflow: 'hidden' }}>
            <text style={{ color: t.text, fontSize: TYPE.small, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0, marginRight: 4 }}>Contexts</text>
            {conn.contexts.length === 0 && <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>Named groups of sources. Search one with @name.</text>}
            {conn.contexts.map((c) => (
              <ContextPill key={c.id} t={t} c={c} sourceNames={c.sourceIds.map(sourceName)} onDelete={() => engine && run(() => engine.removeContext({ id: c.id }), `Deleted context ${c.name}`)} />
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingBottom: 8, paddingLeft: 20, paddingRight: 16 }}>
            <text testId="context-hint" style={{ color: picked.length ? t.text : t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', flexShrink: 0 }}>
              {picked.length ? `Group ${picked.length} ticked ${picked.length === 1 ? 'source' : 'sources'} as` : 'Tick sources to group them as'}
            </text>
            <div style={{ flexGrow: 1, minWidth: 0, height: 26, borderRadius: RADIUS.control, backgroundColor: t.raised, borderWidth: 1, borderColor: t.border, display: 'flex', alignItems: 'center', paddingLeft: 8, paddingRight: 8 }}>
              <input
                testId="context-name"
                autoFocus
                value={contextName}
                placeholder="a name, such as NGO"
                onChange={(e) => setContextName(e.value ?? '')}
                onSubmit={createContext}
                onKeyDown={onKeyDown}
                theme={{ caret: t.accent }}
                style={{ flexGrow: 1, minWidth: 0, fontSize: TYPE.small, height: 18, lineHeight: 18, color: t.text }}
              />
            </div>
            <Button t={t} testId="create-context" tone={picked.length && contextName.trim() ? 'primary' : 'plain'} label="Group into a Context" onClick={createContext} disabled={!picked.length || !contextName.trim()} />
          </div>
        </div>
      )}

      <Footer t={t} {...footer}>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 14, flexShrink: 0 }}>
          <Hint t={t} keys={keys('1-3')} label="Tabs" />
          <Hint t={t} keys="esc" label="Back to search" />
        </div>
      </Footer>
    </div>
  )
}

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

function SourceRow({ t, s, picked, confirming, onPick, onCancelRemove, onRemove, menu, menuOpen, onMenu }: {
  t: Theme
  s: SourceStatus
  picked: boolean
  confirming: boolean
  onPick: () => void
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
    <div testId={`source-${id}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12, height: 54, paddingLeft: 14, paddingRight: 10 }}>
      <Checkbox t={t} checked={picked} onToggle={onPick} testId={`pick-${id}`} label={`Include ${s.source.name} in a new context`} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flexGrow: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap', flexShrink: 0 }}>{s.source.name}</text>
          <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{sourceLocation(s)}</text>
        </div>
        <text style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {offline ? `${detail} · connect ${s.volume.name} to update` : detail}
        </text>
      </div>
      {confirming ? (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <text style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>Remove from Trove? Files are not touched.</text>
          <Button t={t} testId={`cancel-remove-${id}`} label="Cancel" onClick={onCancelRemove} />
          <Button t={t} testId={`confirm-remove-${id}`} tone="danger" label="Remove" onClick={onRemove} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 0 }}>
          {s.state === 'indexing' && s.items > 0 && <ProgressBar t={t} testId={`progress-${id}`} value={s.indexed / s.items} />}
          <StatusDot t={t} testId={`state-${id}`} tone={STATE_TONE[s.state]} label={SOURCE_STATE_LABEL[s.state]} />
          <MoreMenu t={t} testId={`more-${id}`} label={`Actions for ${s.source.name}`} items={menu} open={menuOpen} onOpenChange={onMenu} />
        </div>
      )}
    </div>
  )
}

/** A context as it is searched for, with what it groups; the cross deletes it. */
function ContextPill({ t, c, sourceNames, onDelete }: { t: Theme; c: Context; sourceNames: string[]; onDelete: () => void }) {
  return (
    <div testId={`context-${c.id}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 6, height: 24, paddingLeft: 9, paddingRight: 4, borderRadius: RADIUS.control, backgroundColor: t.chip, flexShrink: 0, maxWidth: 260 }}>
      <text style={{ color: t.text, fontSize: TYPE.small, fontWeight: 500, whiteSpace: 'nowrap', flexShrink: 0 }}>{`@${c.name}`}</text>
      <text style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis', minWidth: 0 }}>{sourceNames.length ? sourceNames.join(', ') : 'No sources'}</text>
      <div
        testId={`delete-context-${c.id}`}
        role="button"
        aria-label={`Delete context ${c.name}`}
        onClick={onDelete}
        style={{ width: 18, height: 18, borderRadius: RADIUS.badge, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, cursor: 'pointer', hover: { backgroundColor: t.chipHover } }}
      >
        <svg source={CLOSE_SVG} style={{ width: 9, height: 9, color: t.secondary }} />
      </div>
    </div>
  )
}

const CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>'

function Muted({ t, text }: { t: Theme; text: string }) {
  return (
    <div style={{ minHeight: 26, paddingLeft: 42, paddingRight: 12, display: 'flex', alignItems: 'center' }}>
      <text style={{ color: t.tertiary, fontSize: TYPE.small }}>{text}</text>
    </div>
  )
}
