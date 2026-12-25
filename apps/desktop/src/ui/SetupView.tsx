/**
 * What a new install opens on: the folders to search, what is read in them and the downloads that takes, the
 * shortcut, and a first search of what is indexed so far, one step at a time. Every step can be passed over and the
 * whole of it skipped: each is also in Settings.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { homedir } from 'node:os'
import { basename, join as joinPath, relative, sep } from 'node:path'
import type { KeyEvent } from '@gpuix/react'
import { NOT_ALLOWED, type MediaStatus, type SearchHit } from '@trove/core/types'

import type { Actions } from '../actions'
import type { UsualFolder } from '../folders'
import { folderSources, formatSize, hitKey, statusLine, whereLine } from '../format'
import { msg } from '../i18n'
import { MAC, SHORTCUT_ELSEWHERE, keys } from '../platform'
import { RADIUS, SPACE, TYPE, type Theme } from '../theme'
import type { HotkeyInfo } from './App'
import { AppIcon, Badge, Button, Card, Checkbox, Hint, ProgressBar, SettingRow, StatusDot, Switch } from './components'
import { MEDIA_DOWNLOAD, useIndexing } from './IndexingSection'
import { useExamples } from './SearchView'
import type { Connection } from './use-engine'

const STEPS = [msg('setup.folders.title'), msg('setup.kinds.title'), msg('setup.shortcut.title'), msg('setup.try.title')] as const
/** The results the last step shows: enough to see that search works, with the rest a click away in the panel. */
const TRY_LIMIT = 3
/** How long the field is quiet before its search is asked, in milliseconds. */
const TRY_DELAY_MS = 150
/** Where a Mac lists the folders each app may read. */
const PRIVACY_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'
/** A card keeps this much to its sides; the sentences around it line up with it. */
const INSET = { paddingLeft: SPACE.small + SPACE.medium, paddingRight: SPACE.small + SPACE.medium }

/** `excluded`: the folders inside it that are not searched, as paths from it. */
type Row = UsualFolder & { on: boolean; excluded: string[] }

type Props = {
  t: Theme
  conn: Connection
  actions: Actions
  /** The folders offered, all ticked. */
  folders: UsualFolder[]
  chooseFolder: () => Promise<string | null>
  hotkey: HotkeyInfo | null
  /** Absent where the panel holds no shortcut of its own: Linux and Windows, where the desktop binds the key. */
  onChangeHotkey?: () => void
  /** Increments every time the panel is shown: how the shortcut step knows the shortcut was pressed. */
  summon: number
  /** Setup is over, finished or skipped. `query`: what the last step was searching for, which the panel carries on with. */
  onDone: (query?: string) => void
}

const tilde = (path: string) => (path.startsWith(`${homedir()}${sep}`) ? `~${path.slice(homedir().length)}` : path)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function SetupView({ t, conn, actions, folders, chooseFolder, hotkey, onChangeHotkey, summon, onDone }: Props) {
  const [step, setStep] = useState(0)
  /** Whether Trove is to start at sign-in, asked on the last step and done as setup is finished. Null where this run cannot be. */
  const [atLogin, setAtLogin] = useState<boolean | null>(() => (actions.login.state() === null ? null : true))
  const [rows, setRows] = useState<Row[]>(() => folders.map((f) => ({ ...f, on: true, excluded: [] })))
  /** The folders added here, and the source of each: going back and on again does not add them twice. */
  const [addedHere, setAdded] = useState<Record<string, number>>({})
  /** The device whose group this one joined here. */
  const [joined, setJoined] = useState<string | null>(null)
  /** The device this one waits to be allowed by, and the digits both show. */
  const [joining, setJoining] = useState<{ name: string; code: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** How often the panel had been shown when the shortcut step opened. */
  const shownBefore = useRef(summon)
  /** What the last step searches for, and what was found: null while nothing is asked or the answer is not in. */
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)

  const engine = conn.engine
  const status = conn.status
  const embedder = status?.embedder
  const refreshStatus = conn.refreshStatus
  const indexing = useIndexing(engine)
  /** What is on its way: the model, what reads pictures, recordings and videos (one download for the three), and what writes down what is said. */
  const arriving = [
    embedder?.download,
    [status?.pictures, status?.audio, status?.video].find((m) => m?.state === 'downloading'),
    status?.transcripts?.state === 'downloading' ? status.transcripts : undefined,
  ].filter((d): d is MediaStatus | { received: number; total: number } => d !== undefined)
  /** A folder added here that cannot be read: on a Mac, one the system was told not to let Trove into. */
  const refused = status?.sources.find((s) => Object.values(addedHere).includes(s.source.id) && s.state === 'error' && s.lastError)
  const hasSources = (status?.sources.length ?? 0) > 0
  /** With those that were sources before setup opened: it can be gone through again, and offers the same folders. */
  const added: Record<string, number> = { ...Object.fromEntries(folderSources(status ?? null).flatMap((s) => (s.volume.mountPoint ? [[joinPath(s.volume.mountPoint, s.source.root), s.source.id]] : []))), ...addedHere }
  const items = status?.stats.items ?? 0
  const trying = step === 3
  const asked = query.trim()
  // Asked again as the index grows: a search that found nothing a moment ago finds the file once it is indexed.
  useEffect(() => {
    if (!trying || !engine || !asked) return setHits(null)
    let stale = false
    const timer = setTimeout(() => void engine.search({ query: asked, limit: TRY_LIMIT }).then((r) => !stale && setHits(r.hits), (e) => !stale && setError(message(e))), TRY_DELAY_MS)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [trying, engine, asked, items])
  const examples = useExamples(trying && !asked ? engine : null, status?.sources[0]?.source.name, undefined, items)
  /**
   * Takes effect at once, as the same switch in Settings does: the download starts, and the folders are scanned again.
   * One change after another, each made to the settings as they then are: two switches clicked in a row both hold.
   */
  const changes = useRef(Promise.resolve())
  const read = (kind: 'pictures' | 'audio' | 'video' | 'transcripts') => {
    if (!engine) return
    setError(null)
    changes.current = changes.current
      .then(async () => {
        const now = await engine.getIndexing()
        await engine.setIndexing({ ...now.set, [kind]: !now.inForce[kind] })
        indexing.refresh()
        await refreshStatus()
      })
      .catch((e) => setError(message(e)))
  }

  const addAnother = async () => {
    const path = await chooseFolder()
    if (!path) return
    setRows((now) => (now.some((r) => r.path === path) ? now : [...now, { name: basename(path), path, on: true, excluded: [] }]))
  }

  /** A folder inside `row`, chosen as any folder is, that becomes one of its exclusions. */
  const exclude = async (row: Row) => {
    setError(null)
    const path = await chooseFolder()
    if (!path) return
    const inside = relative(row.path, path).split(sep).join('/')
    if (!inside || inside.startsWith('..')) return setError(msg('setup.folders.excludeOutside', { name: row.name }))
    setRows((now) => now.map((r) => (r.path === row.path && !r.excluded.includes(inside) ? { ...r, excluded: [...r.excluded, inside] } : r)))
  }

  /** The invite is long: it comes from the clipboard, as in Settings. */
  const join = async () => {
    if (!engine) return
    setError(null)
    let waiting = true
    try {
      const asked = engine.peerJoin({ invite: (await actions.paste()).trim() })
      // The other device's user has to allow it. The digits to compare are in the status meanwhile.
      void (async () => {
        while (waiting) {
          await new Promise((done) => setTimeout(done, 300))
          const now = await engine.p2pStatus().catch(() => null)
          if (waiting) setJoining(now?.joining ?? null)
        }
      })()
      setJoined((await asked).name)
      await refreshStatus()
    } catch (e) {
      if (!/stopped waiting/.test(String(e))) setError(message(e))
    } finally {
      waiting = false
      setJoining(null)
    }
  }

  const addFolders = async () => {
    if (!engine) return
    setBusy(true)
    setError(null)
    const done = { ...addedHere }
    const failed: string[] = []
    for (const row of rows) {
      if (!row.on || row.path in added || row.path in done) continue
      try {
        done[row.path] = (await engine.addSource({ plugin: 'folder', fields: { folder: row.path, ...(row.excluded.length ? { exclude: row.excluded.map((f) => `${f}/**`) } : {}) } })).id
      } catch (e) {
        failed.push(msg('setup.folders.addFailed', { name: row.name, error: message(e) }))
      }
    }
    setAdded(done)
    await refreshStatus().catch(() => {})
    setBusy(false)
    if (failed.length) setError(failed.join(' · '))
    else setStep(1)
  }

  const finish = () => {
    try {
      if (atLogin !== null && atLogin !== actions.login.state()) actions.login.set(atLogin)
    } catch (e) {
      return setError(message(e))
    }
    onDone(asked || undefined)
  }

  const next = () => {
    if (busy) return
    if (step === 0) void addFolders()
    else if (step === 1) {
      shownBefore.current = summon
      setStep(2)
    } else if (step === 2) setStep(3)
    else finish()
  }

  /** Leaves setup where it is. From the step that shows the switch on, starting at sign-in is as the switch says: the person saw it. */
  const skip = () => {
    if (step >= 2) return finish()
    onDone()
  }

  const onKeyDown = (event: KeyEvent) => {
    // On the last step Return belongs to the search field: someone who types a search and presses it is not done.
    if (event.key !== 'enter' || trying) return
    next()
    event.preventDefault()
  }

  const sentence = (text: string, opts: { color?: string; testId?: string } = {}) => (
    <text testId={opts.testId} style={{ color: opts.color ?? t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>{text}</text>
  )
  const chosen = rows.filter((r) => r.on && !(r.path in added)).length
  /** What the step shows, one under another; the list scrolls when a step has more than fits. */
  let body: ReactNode[]
  /** Beside the buttons: what the next click does, or how far the downloads have got. */
  let foot: ReactNode = null
  /** How far indexing has got and how long it has left, once a folder is in and nothing else is to be said there. */
  const progress = hasSources && status ? <text testId="setup-progress" style={{ color: t.tertiary, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{statusLine(status)}</text> : null
  if (step === 0) {
    body = [
      sentence(msg('setup.folders.intro')),
      <Card t={t}>
        {rows.map((row, i) => (
          <SettingRow key={row.path} t={t} testId={`setup-folder-${i}`} title={row.name} detail={`${tilde(row.path)}${row.excluded.length ? ` · ${msg('setup.folders.excludes', { folders: row.excluded.join(', ') })}` : ''}`} detailTestId={`setup-folder-detail-${i}`}>
            {row.path in added ? (
              <StatusDot t={t} tone="ok" label={msg('setup.folders.added')} testId={`setup-added-${i}`} />
            ) : (
              <>
                {row.excluded.length > 0 && <Button t={t} testId={`setup-exclude-clear-${i}`} label={msg('common.clear')} onClick={() => setRows((now) => now.map((r) => (r.path === row.path ? { ...r, excluded: [] } : r)))} />}
                <Button t={t} testId={`setup-exclude-${i}`} label={msg('setup.folders.exclude')} onClick={() => void exclude(row)} />
                <Checkbox t={t} testId={`setup-pick-${i}`} label={msg('setup.folders.pick', { name: row.name })} checked={row.on} onToggle={() => setRows((now) => now.map((r) => (r.path === row.path ? { ...r, on: !r.on } : r)))} />
              </>
            )}
          </SettingRow>
        ))}
        <SettingRow t={t} title={msg('setup.folders.another')} detail={msg('setup.folders.anotherDetail')}>
          <Button t={t} testId="setup-add" label={msg('setup.folders.choose')} onClick={() => void addAnother()} />
        </SettingRow>
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence(msg('setup.folders.rules'), { color: t.tertiary, testId: 'setup-exclusions' }),
    ]
    if (chosen && !embedder?.ready && !hasSources) foot = <text testId="setup-starts" style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{msg('setup.folders.download')}</text>
  } else if (step === 1) {
    const on = indexing.settings?.inForce
    const received = arriving.reduce((n, d) => n + (d.received ?? 0), 0)
    const total = arriving.reduce((n, d) => n + (d.total ?? 0), 0)
    const failed = embedder?.error ?? arriving.map((d) => ('error' in d ? d.error : undefined)).find(Boolean)
    const kind = (key: 'pictures' | 'audio' | 'video' | 'transcripts', title: string, detail: string, opts: { indent?: boolean; dim?: boolean } = {}) => (
      <SettingRow key={key} t={t} title={title} detail={detail} indent={opts.indent} dim={opts.dim}>
        {opts.indent ? (
          <Checkbox t={t} testId={`setup-read-${key}`} label={title} checked={on?.[key] ?? false} onToggle={() => read(key)} />
        ) : (
          <Switch t={t} testId={`setup-read-${key}`} label={title} checked={on?.[key] ?? false} onToggle={() => read(key)} />
        )}
      </SettingRow>
    )
    const model = embedder?.ready
      ? (['ok', msg('setup.model.ready')] as const)
      : embedder?.error
        ? (['warn', msg('setup.model.retrying')] as const)
        : embedder?.download
          ? (['busy', msg('setup.model.downloading')] as const)
          : hasSources || joined
            ? (['busy', msg('setup.model.preparing')] as const)
            : (['idle', msg('setup.model.needsFolder')] as const)
    foot = failed ? (
      <text testId="setup-download" style={{ color: t.warn, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{msg('setup.kinds.downloadFailed', { error: failed })}</text>
    ) : arriving.length ? (
      <>
        <ProgressBar t={t} value={received / (total || 1)} width={120} />
        <text testId="setup-download" style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{msg('setup.kinds.downloading', { received: formatSize(received), total: formatSize(total) })}</text>
      </>
    ) : (
      progress
    )
    body = [
      sentence(msg('setup.kinds.intro')),
      <Card t={t}>
        <SettingRow t={t} title={msg('setup.kinds.documents')} detail={msg('setup.kinds.documentsDetail')}>
          <StatusDot t={t} tone={model[0]} label={model[1]} testId="setup-model" />
        </SettingRow>
        {kind('pictures', msg('setup.kinds.pictures'), msg('setup.kinds.picturesDetail', { size: MEDIA_DOWNLOAD }))}
        {kind('audio', msg('setup.kinds.audio'), !on?.pictures ? msg('setup.kinds.audioDetail', { size: MEDIA_DOWNLOAD }) : msg('setup.kinds.audioDetailNoDownload'))}
        {kind('video', msg('setup.kinds.video'), !on?.pictures && !on?.audio ? msg('setup.kinds.videoDetail', { size: MEDIA_DOWNLOAD }) : msg('setup.kinds.videoDetailNoDownload'))}
        {kind('transcripts', msg('setup.kinds.transcripts'), on?.audio || on?.video ? msg('setup.kinds.transcriptsDetail') : msg('setup.kinds.transcriptsNeeds'), { indent: true, dim: !on?.audio && !on?.video })}
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence(msg('setup.kinds.footnote'), { color: t.tertiary }),
    ]
  } else if (step === 2) {
    const tried = summon > shownBefore.current
    body = [
      sentence(msg('setup.shortcut.intro')),
      <Card t={t}>
        <SettingRow t={t} titleTestId="setup-hotkey" title={hotkey?.label ?? msg('setup.shortcut.notSet')} detail={MAC ? msg('setup.shortcut.detail') : SHORTCUT_ELSEWHERE.detail}>
          {hotkey && !hotkey.registered && <Badge t={t} tone="warn" label={msg('setup.shortcut.taken')} testId="setup-hotkey-taken" />}
          {!MAC && SHORTCUT_ELSEWHERE.command && <Button t={t} testId="setup-copy-command" label={msg('setup.shortcut.copyCommand')} onClick={() => void actions.copy(SHORTCUT_ELSEWHERE.command!).catch((e) => setError(message(e)))} />}
          {onChangeHotkey && <Button t={t} testId="setup-change-hotkey" label={msg('setup.shortcut.change')} onClick={onChangeHotkey} />}
        </SettingRow>
      </Card>,
      ...(onChangeHotkey && hotkey
        ? [sentence(tried ? msg('setup.shortcut.works') : hotkey.registered ? msg('setup.shortcut.tryIt', { shortcut: hotkey.label }) : msg('setup.shortcut.takenAsk', { shortcut: hotkey.label }), { color: tried ? t.ok : t.secondary, testId: 'setup-try' })]
        : []),
      ...(atLogin !== null
        ? [
            <Card t={t}>
              <SettingRow t={t} title={msg('setup.login.title')} detail={msg('setup.login.detail')}>
                <Switch t={t} testId="setup-login" label={msg('setup.login.title')} checked={atLogin} onToggle={() => setAtLogin(!atLogin)} />
              </SettingRow>
            </Card>,
          ]
        : []),
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
    ]
  } else {
    const searchable = hasSources || joined !== null
    const chip = (text: string, i: number) => (
      <div key={text} testId={`setup-example-${i}`} role="button" aria-label={msg('setup.try.example', { query: text })} onClick={() => setQuery(text)} style={{ display: 'flex', alignItems: 'center', height: 24, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.chip, cursor: 'pointer', flexShrink: 0, hover: { backgroundColor: t.chipHover } }}>
        <text style={{ color: t.text, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{text}</text>
      </div>
    )
    body = [
      sentence(
        searchable
          ? status?.indexing.active
            ? msg('setup.try.introIndexing')
            : msg('setup.try.intro')
          : msg('setup.try.nothing'),
        { testId: 'setup-try-search' },
      ),
      ...(searchable
        ? [
            <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.small, ...INSET }}>
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', height: 36, paddingLeft: SPACE.medium, paddingRight: SPACE.medium, borderRadius: RADIUS.row, backgroundColor: t.raised }}>
                <input testId="setup-query" autoFocus value={query} placeholder={msg('setup.try.placeholder')} onChange={(e) => setQuery(e.value ?? '')} theme={{ caret: t.accent }} style={{ flexGrow: 1, minWidth: 80, fontSize: TYPE.body, lineHeight: 20, height: 20, color: t.text, selectionColor: t.selection }} />
              </div>
              {!asked && (examples?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small }}>
                  <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{msg('setup.try.examples')}</text>
                  {examples!.slice(0, 3).map((e, i) => chip(e.query, i))}
                </div>
              )}
            </div>,
          ]
        : []),
      ...(asked && hits
        ? [
            hits.length ? (
              <Card t={t}>
                {hits.map((hit, i) => (
                  <SettingRow key={hitKey(hit)} t={t} titleTestId={`setup-hit-${i}`} title={hit.title} detail={whereLine(hit.provenance)} />
                ))}
              </Card>
            ) : (
              sentence(status?.indexing.active ? msg('setup.try.noHitsIndexing', { query: asked }) : msg('setup.try.noHits', { query: asked }), { color: t.tertiary, testId: 'setup-no-hits' })
            ),
          ]
        : []),
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.large, ...INSET }}>
        <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{msg('setup.try.keys')}</text>
        <Hint t={t} keys="↵" label={msg('setup.try.open')} />
        <Hint t={t} keys={keys('↵')} label={msg('setup.try.reveal')} />
        <Hint t={t} keys={keys('K')} label={msg('setup.try.actions')} />
        <Hint t={t} keys="Esc" label={msg('setup.try.hide')} />
      </div>,
      <Card t={t}>
        <SettingRow t={t} title={msg('setup.devices.title')} detail={joined ? msg('setup.devices.joined', { name: joined }) : joining ? msg('setup.devices.waiting', { name: joining.name, code: joining.code }) : msg('setup.devices.offer')} detailTestId="setup-join-state">
          {joined ? <StatusDot t={t} tone="ok" label={msg('setup.devices.joinedState')} /> : joining ? <Button t={t} testId="setup-join-cancel" label={msg('common.cancel')} onClick={() => void engine?.peerJoinCancel()} /> : <Button t={t} testId="setup-join" label={msg('setup.devices.paste')} onClick={() => void join()} />}
        </SettingRow>
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
    ]
  }
  if (step >= 2) foot = progress
  // A folder that cannot be read is said on every step, in place of what the step has there: it is the one thing to act on.
  if (refused) {
    const notAllowed = refused.lastError!.startsWith(NOT_ALLOWED)
    foot = (
      <>
        <text testId="setup-refused" style={{ color: t.warn, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {notAllowed ? msg('setup.refused.notAllowed', { name: refused.source.name }) : msg('setup.refused.failed', { name: refused.source.name, error: refused.lastError! })}
        </text>
        {MAC && notAllowed && <Button t={t} testId="setup-privacy" label={msg('setup.refused.privacy')} onClick={() => void actions.browse(PRIVACY_SETTINGS).catch((e) => setError(message(e)))} />}
        <Button t={t} testId="setup-retry" label={msg('setup.refused.retry')} onClick={() => void engine?.rescanSource({ id: refused.source.id }).then(refreshStatus, (e) => setError(message(e)))} />
      </>
    )
  }

  return (
    <div testId="setup" tabIndex={0} autoFocus onKeyDown={onKeyDown} style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, paddingTop: SPACE.wide, paddingBottom: SPACE.medium, paddingLeft: SPACE.wide, paddingRight: SPACE.wide, flexShrink: 0 }}>
        <AppIcon size="appTitle" testId="setup-icon" />
        <text testId="setup-title" style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600, flexGrow: 1 }}>{STEPS[step]}</text>
        <text testId="setup-step" style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{msg('setup.step', { step: step + 1, steps: STEPS.length })}</text>
        <ProgressBar t={t} value={(step + 1) / STEPS.length} />
      </div>
      <virtual-list key={step} style={{ flexGrow: 1, minHeight: 0, paddingLeft: SPACE.tight, paddingRight: SPACE.tight, scrollbarColor: t.scrollbar, scrollbarWidth: 5 }}>
        {body.map((part, i) => (
          <div key={i} style={{ width: '100%', display: 'flex', flexDirection: 'column', paddingBottom: SPACE.medium }}>{part}</div>
        ))}
      </virtual-list>
      <div style={{ borderTopWidth: 1, borderColor: t.separator, display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 48, paddingLeft: SPACE.wide, paddingRight: SPACE.wide, flexShrink: 0 }}>
        <Button t={t} testId="setup-skip" label={msg('setup.skip')} onClick={skip} />
        <div style={{ flexGrow: 1, minWidth: 0, display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: SPACE.medium, paddingLeft: SPACE.small, paddingRight: SPACE.small }}>{foot}</div>
        {step > 0 && <Button t={t} testId="setup-back" label={msg('setup.back')} onClick={() => setStep(step - 1)} disabled={busy} />}
        <Button t={t} testId="setup-next" tone="primary" disabled={busy} onClick={next} label={step === 0 ? (chosen ? msg('setup.addFolders', { count: chosen }) : msg('setup.continue')) : step < 3 ? msg('setup.continue') : msg('setup.startSearching')} />
      </div>
    </div>
  )
}
