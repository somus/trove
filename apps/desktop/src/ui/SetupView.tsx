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
import { formatSize, hitKey, statusLine, whereLine } from '../format'
import { AT_LOGIN, FILE_MANAGER, MAC, MACHINE, SHORTCUT_ELSEWHERE, keys } from '../platform'
import { RADIUS, SPACE, TYPE, type Theme } from '../theme'
import type { HotkeyInfo } from './App'
import { Badge, Button, Card, Checkbox, Hint, ProgressBar, SettingRow, StatusDot, Switch } from './components'
import { MEDIA_DOWNLOAD, useIndexing } from './IndexingSection'
import { useExamples } from './SearchView'
import type { Connection } from './use-engine'

const STEPS = ['Choose folders to search', 'Choose what Trove looks for', 'Set your shortcut', 'Try a search'] as const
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
  const added: Record<string, number> = { ...Object.fromEntries((status?.sources ?? []).flatMap((s) => (s.volume.mountPoint ? [[joinPath(s.volume.mountPoint, s.source.root), s.source.id]] : []))), ...addedHere }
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
    if (!inside || inside.startsWith('..')) return setError(`Choose a folder inside ${row.name} to exclude.`)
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
        done[row.path] = (await engine.addFolder({ path: row.path, ...(row.excluded.length ? { exclude: row.excluded.map((f) => `${f}/**`) } : {}) })).id
      } catch (e) {
        failed.push(`Couldn't add ${row.name}: ${message(e)}`)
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
      sentence(`Trove indexes the files in these folders so you can search them. Your files stay on this ${MACHINE}.${MAC ? ' macOS asks for permission to open some folders. Choose Allow for each one you want to search.' : ''}`),
      <Card t={t}>
        {rows.map((row, i) => (
          <SettingRow key={row.path} t={t} testId={`setup-folder-${i}`} title={row.name} detail={`${tilde(row.path)}${row.excluded.length ? ` · excludes ${row.excluded.join(', ')}` : ''}`} detailTestId={`setup-folder-detail-${i}`}>
            {row.path in added ? (
              <StatusDot t={t} tone="ok" label="Added" testId={`setup-added-${i}`} />
            ) : (
              <>
                {row.excluded.length > 0 && <Button t={t} testId={`setup-exclude-clear-${i}`} label="Clear" onClick={() => setRows((now) => now.map((r) => (r.path === row.path ? { ...r, excluded: [] } : r)))} />}
                <Button t={t} testId={`setup-exclude-${i}`} label="Exclude…" onClick={() => void exclude(row)} />
                <Checkbox t={t} testId={`setup-pick-${i}`} label={`Search ${row.name}`} checked={row.on} onToggle={() => setRows((now) => now.map((r) => (r.path === row.path ? { ...r, on: !r.on } : r)))} />
              </>
            )}
          </SettingRow>
        ))}
        <SettingRow t={t} title="Another folder" detail="Any folder or drive.">
          <Button t={t} testId="setup-add" label="Choose…" onClick={() => void addAnother()} />
        </SettingRow>
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence('Trove excludes hidden files, dependency and cache folders, and build output from every folder. You can change these rules in Settings.', { color: t.tertiary, testId: 'setup-exclusions' }),
    ]
    if (chosen && !embedder?.ready && !hasSources) foot = <text testId="setup-starts" style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>Starts a 330 MB download</text>
  } else if (step === 1) {
    const on = indexing.settings?.inForce
    const more = (first: boolean) => (first ? `${MEDIA_DOWNLOAD} more to download.` : 'No extra download.')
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
      ? (['ok', 'Ready'] as const)
      : embedder?.error
        ? (['warn', 'Trying again'] as const)
        : embedder?.download
          ? (['busy', 'Downloading'] as const)
          : hasSources || joined
            ? (['busy', 'Getting ready'] as const)
            : (['idle', 'Needs a folder first'] as const)
    foot = failed ? (
      <text testId="setup-download" style={{ color: t.warn, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{`A download failed (${failed}). Trove keeps trying.`}</text>
    ) : arriving.length ? (
      <>
        <ProgressBar t={t} value={received / (total || 1)} width={120} />
        <text testId="setup-download" style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{`Downloading ${formatSize(received)} of ${formatSize(total)}`}</text>
      </>
    ) : (
      progress
    )
    body = [
      sentence(`Trove finds every file by its name. To find files by what's in them, it uses search models that run on this ${MACHINE}. You can search by name while they download.`),
      <Card t={t}>
        <SettingRow t={t} title="Documents, PDFs and text" detail="By their words and by what they are about. A 330 MB download.">
          <StatusDot t={t} tone={model[0]} label={model[1]} testId="setup-model" />
        </SettingRow>
        {kind('pictures', 'Pictures', `By what they show and the text in them. ${more(true)}`)}
        {kind('audio', 'Recordings', `By how they sound. ${more(!on?.pictures)}`)}
        {kind('video', 'Videos', `By what they show and how they sound. ${more(!on?.pictures && !on?.audio)}`)}
        {kind('transcripts', 'Transcribe what is said', on?.audio || on?.video ? 'So recordings and videos are found by the words spoken in them. 1.0 GB more to download.' : 'Turn on recordings or videos first.', { indent: true, dim: !on?.audio && !on?.video })}
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence('A switch you turn on starts its download right away. You can change all of this in Settings. Apart from these downloads, Trove only contacts GitHub once a day to check for an update.', { color: t.tertiary }),
    ]
  } else if (step === 2) {
    const tried = summon > shownBefore.current
    body = [
      sentence(MAC ? 'Press the shortcut in any app to show Trove, and again to hide it.' : 'Press the shortcut in any app to open Trove, and again to close it.'),
      <Card t={t}>
        <SettingRow t={t} titleTestId="setup-hotkey" title={hotkey?.label ?? 'Not set'} detail={MAC ? 'Works in any app.' : SHORTCUT_ELSEWHERE.detail}>
          {hotkey && !hotkey.registered && <Badge t={t} tone="warn" label="Used by another app" testId="setup-hotkey-taken" />}
          {!MAC && SHORTCUT_ELSEWHERE.command && <Button t={t} testId="setup-copy-command" label="Copy Command" onClick={() => void actions.copy(SHORTCUT_ELSEWHERE.command!).catch((e) => setError(message(e)))} />}
          {onChangeHotkey && <Button t={t} testId="setup-change-hotkey" label="Change" onClick={onChangeHotkey} />}
        </SettingRow>
      </Card>,
      ...(onChangeHotkey && hotkey
        ? [sentence(tried ? 'The shortcut works.' : hotkey.registered ? `Try it now. Press ${hotkey.label} to hide Trove, then again to bring it back.` : `Another app uses ${hotkey.label}. Choose a different shortcut.`, { color: tried ? t.ok : t.secondary, testId: 'setup-try' })]
        : []),
      ...(atLogin !== null
        ? [
            <Card t={t}>
              <SettingRow t={t} title={`Start Trove ${AT_LOGIN}`} detail={MAC ? 'Trove waits in the menu bar, so the shortcut always works.' : 'Trove runs in the background, so indexing continues and search is ready.'}>
                <Switch t={t} testId="setup-login" label={`Start Trove ${AT_LOGIN}`} checked={atLogin} onToggle={() => setAtLogin(!atLogin)} />
              </SettingRow>
            </Card>,
          ]
        : []),
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
    ]
  } else {
    const searchable = hasSources || joined !== null
    const chip = (text: string, i: number) => (
      <div key={text} testId={`setup-example-${i}`} role="button" aria-label={`Search ${text}`} onClick={() => setQuery(text)} style={{ display: 'flex', alignItems: 'center', height: 24, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.chip, cursor: 'pointer', flexShrink: 0, hover: { backgroundColor: t.chipHover } }}>
        <text style={{ color: t.text, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{text}</text>
      </div>
    )
    body = [
      sentence(
        searchable
          ? `Search by a file's name, by the words in it, or by what it is about.${status?.indexing.active ? ' Trove is still indexing, so more turns up as it goes.' : ''}`
          : 'There is nothing to search yet. Go back to add a folder, or paste an invite below to search your other devices.',
        { testId: 'setup-try-search' },
      ),
      ...(searchable
        ? [
            <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.small, ...INSET }}>
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', height: 36, paddingLeft: SPACE.medium, paddingRight: SPACE.medium, borderRadius: RADIUS.row, backgroundColor: t.raised }}>
                <input testId="setup-query" autoFocus value={query} placeholder="Search your files" onChange={(e) => setQuery(e.value ?? '')} theme={{ caret: t.accent }} style={{ flexGrow: 1, minWidth: 80, fontSize: TYPE.body, lineHeight: 20, height: 20, color: t.text, selectionColor: t.selection }} />
              </div>
              {!asked && (examples?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small }}>
                  <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>Try</text>
                  {examples!.slice(0, 3).map((e, i) => chip(e.query, i))}
                </div>
              )}
            </div>,
          ]
        : []),
      ...(asked && hits
        ? [
            hits.length ? (
              <Card t={t} testId="setup-hits">
                {hits.map((hit, i) => (
                  <SettingRow key={hitKey(hit)} t={t} titleTestId={`setup-hit-${i}`} title={hit.title} detail={whereLine(hit.provenance)} />
                ))}
              </Card>
            ) : (
              sentence(`Nothing found for "${asked}" yet.${status?.indexing.active ? ' Trove is still indexing.' : ''}`, { color: t.tertiary, testId: 'setup-no-hits' })
            ),
          ]
        : []),
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.large, ...INSET }}>
        <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>In the panel</text>
        <Hint t={t} keys="↵" label="Open" />
        <Hint t={t} keys={keys('↵')} label={`Show in ${FILE_MANAGER}`} />
        <Hint t={t} keys={keys('K')} label="Actions" />
        <Hint t={t} keys="Esc" label="Hide Trove" />
      </div>,
      <Card t={t}>
        <SettingRow t={t} title="Your other devices" detail={joined ? `This ${MACHINE} can search ${joined}'s group.` : joining ? `Waiting for ${joining.name}. Allow this ${MACHINE} there if it shows ${joining.code}.` : 'Optional. To search their files from here, copy an invite on one of them, then paste it here.'} detailTestId="setup-join-state">
          {joined ? <StatusDot t={t} tone="ok" label="Joined" /> : joining ? <Button t={t} testId="setup-join-cancel" label="Cancel" onClick={() => void engine?.peerJoinCancel()} /> : <Button t={t} testId="setup-join" label="Paste Invite" onClick={() => void join()} />}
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
          {notAllowed ? (MAC ? `macOS hasn't allowed Trove to open ${refused.source.name}` : `Trove isn't allowed to open ${refused.source.name}. Check the folder's permissions.`) : `Couldn't index ${refused.source.name}: ${refused.lastError}`}
        </text>
        {MAC && notAllowed && <Button t={t} testId="setup-privacy" label="Open Privacy Settings" onClick={() => void actions.browse(PRIVACY_SETTINGS).catch((e) => setError(message(e)))} />}
        <Button t={t} testId="setup-retry" label="Try Again" onClick={() => void engine?.rescanSource({ id: refused.source.id }).then(refreshStatus, (e) => setError(message(e)))} />
      </>
    )
  }

  return (
    <div testId="setup" tabIndex={0} autoFocus onKeyDown={onKeyDown} style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, paddingTop: SPACE.wide, paddingBottom: SPACE.medium, paddingLeft: SPACE.wide, paddingRight: SPACE.wide, flexShrink: 0 }}>
        <text testId="setup-title" style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600, flexGrow: 1 }}>{STEPS[step]}</text>
        <text testId="setup-step" style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{`Step ${step + 1} of ${STEPS.length}`}</text>
        <ProgressBar t={t} value={(step + 1) / STEPS.length} />
      </div>
      <virtual-list key={step} style={{ flexGrow: 1, minHeight: 0, paddingLeft: SPACE.tight, paddingRight: SPACE.tight, scrollbarColor: t.scrollbar, scrollbarWidth: 5 }}>
        {body.map((part, i) => (
          <div key={i} style={{ width: '100%', display: 'flex', flexDirection: 'column', paddingBottom: SPACE.medium }}>{part}</div>
        ))}
      </virtual-list>
      <div style={{ borderTopWidth: 1, borderColor: t.separator, display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 48, paddingLeft: SPACE.wide, paddingRight: SPACE.wide, flexShrink: 0 }}>
        <Button t={t} testId="setup-skip" label="Skip Setup" onClick={skip} />
        <div style={{ flexGrow: 1, minWidth: 0, display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: SPACE.medium, paddingLeft: SPACE.small, paddingRight: SPACE.small }}>{foot}</div>
        {step > 0 && <Button t={t} testId="setup-back" label="Back" onClick={() => setStep(step - 1)} disabled={busy} />}
        <Button t={t} testId="setup-next" tone="primary" disabled={busy} onClick={next} label={step === 0 ? (chosen ? `Add ${chosen === 1 ? 'Folder' : `${chosen} Folders`}` : 'Continue') : step < 3 ? 'Continue' : 'Start Searching'} />
      </div>
    </div>
  )
}
