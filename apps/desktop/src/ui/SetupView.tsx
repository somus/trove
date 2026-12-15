/**
 * What a new install opens on: the folders to search, what is read in them and the downloads that takes, and the
 * shortcut, one step at a time. Every step can be passed over and the whole of it skipped: each is also in Settings.
 */
import { useRef, useState, type ReactNode } from 'react'
import { homedir } from 'node:os'
import { basename, relative, sep } from 'node:path'
import type { KeyEvent } from '@gpuix/react'
import { NOT_ALLOWED, type MediaStatus } from '@trove/core/types'

import type { Actions } from '../actions'
import type { UsualFolder } from '../folders'
import { formatSize } from '../format'
import { AT_LOGIN, MAC, MACHINE } from '../platform'
import { SPACE, TYPE, type Theme } from '../theme'
import type { HotkeyInfo } from './App'
import { Badge, Button, Card, Checkbox, ProgressBar, SettingRow, StatusDot, Switch } from './components'
import { MEDIA_DOWNLOAD, useIndexing } from './IndexingSection'
import type { Connection } from './use-engine'

const STEPS = ['Choose the folders to search', 'Choose what Trove reads', 'Show Trove from anywhere'] as const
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
  /** Setup is over, finished or skipped. */
  onDone: () => void
}

const tilde = (path: string) => (path.startsWith(`${homedir()}${sep}`) ? `~${path.slice(homedir().length)}` : path)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function SetupView({ t, conn, actions, folders, chooseFolder, hotkey, onChangeHotkey, summon, onDone }: Props) {
  const [step, setStep] = useState(0)
  /** Whether Trove is to start at sign-in, asked on the last step and done as setup is finished. Null where this run cannot be. */
  const [atLogin, setAtLogin] = useState<boolean | null>(() => (actions.login.state() === null ? null : true))
  const [rows, setRows] = useState<Row[]>(() => folders.map((f) => ({ ...f, on: true, excluded: [] })))
  /** The folders that are sources already, and the source of each: going back and on again does not add them twice. */
  const [added, setAdded] = useState<Record<string, number>>({})
  /** The device whose group this one joined here. */
  const [joined, setJoined] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** How often the panel had been shown when the shortcut step opened. */
  const shownBefore = useRef(summon)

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
  const refused = status?.sources.find((s) => Object.values(added).includes(s.source.id) && s.state === 'error' && s.lastError)
  const hasSources = (status?.sources.length ?? 0) > 0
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
    if (!inside || inside.startsWith('..')) return setError(`Choose a folder inside ${row.name} to exclude it.`)
    setRows((now) => now.map((r) => (r.path === row.path && !r.excluded.includes(inside) ? { ...r, excluded: [...r.excluded, inside] } : r)))
  }

  /** The invite is long: it comes from the clipboard, as in Settings. */
  const join = async () => {
    if (!engine) return
    setError(null)
    try {
      setJoined((await engine.peerJoin({ invite: (await actions.paste()).trim() })).name)
      await refreshStatus()
    } catch (e) {
      setError(message(e))
    }
  }

  const addFolders = async () => {
    if (!engine) return
    setBusy(true)
    setError(null)
    const done = { ...added }
    const failed: string[] = []
    for (const row of rows) {
      if (!row.on || row.path in done) continue
      try {
        done[row.path] = (await engine.addFolder({ path: row.path, ...(row.excluded.length ? { exclude: row.excluded.map((f) => `${f}/**`) } : {}) })).id
      } catch (e) {
        failed.push(`${row.name}: ${message(e)}`)
      }
    }
    setAdded(done)
    await refreshStatus().catch(() => {})
    setBusy(false)
    if (failed.length) setError(failed.join(' · '))
    else setStep(1)
  }

  const next = () => {
    if (busy) return
    if (step === 0) void addFolders()
    else if (step === 1) {
      shownBefore.current = summon
      setStep(2)
    } else {
      try {
        if (atLogin !== null && atLogin !== actions.login.state()) actions.login.set(atLogin)
      } catch (e) {
        return setError(message(e))
      }
      onDone()
    }
  }

  const onKeyDown = (event: KeyEvent) => {
    if (event.key !== 'enter') return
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
  if (step === 0) {
    body = [
      sentence(`Trove reads the files in these folders on this ${MACHINE}, and nothing in them leaves it.${MAC ? ' macOS asks before Trove may read some of them: allow each one, or nothing in it is found.' : ''}`),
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
        <SettingRow t={t} title="Another folder" detail="Any folder, or a drive.">
          <Button t={t} testId="setup-add" label="Choose…" onClick={() => void addAnother()} />
        </SettingRow>
        <SettingRow t={t} title="Your other devices" detail={joined ? `This ${MACHINE} searches the group of ${joined}, with folders of its own or without.` : 'To search the files on them from here, copy an invite on one of them and join its group.'} detailTestId="setup-join-state">
          {joined ? <StatusDot t={t} tone="ok" label="Joined" /> : <Button t={t} testId="setup-join" label="Join with Copied Invite" onClick={() => void join()} />}
        </SettingRow>
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence('Excluded from every folder: hidden files, dependency and cache folders, and what code projects build. The rules are in Settings, and each folder lists its exclusions.', { color: t.tertiary, testId: 'setup-exclusions' }),
    ]
    if (chosen && !embedder?.ready && !hasSources) foot = <text testId="setup-starts" style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>Starts a download of about 330 MB</text>
  } else if (step === 1) {
    const on = indexing.settings?.inForce
    const more = (first: boolean) => (first ? `${MEDIA_DOWNLOAD} more to download.` : 'No further download.')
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
        ? (['warn', 'Waiting'] as const)
        : embedder?.download
          ? (['busy', 'Downloading'] as const)
          : hasSources || joined
            ? (['busy', 'Getting ready'] as const)
            : (['idle', 'Starts with a folder'] as const)
    foot = failed ? (
      <text testId="setup-download" style={{ color: t.warn, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{`A download failed and is tried again: ${failed}`}</text>
    ) : arriving.length ? (
      <>
        <ProgressBar t={t} value={received / (total || 1)} width={120} />
        <text testId="setup-download" style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{`Downloading ${formatSize(received)} of ${formatSize(total)}`}</text>
      </>
    ) : null
    body = [
      sentence(`Every file is found by its name. To find one by what is in it, Trove runs models on this ${MACHINE}, each downloaded once. Search by name and by words works meanwhile.`),
      <Card t={t}>
        <SettingRow t={t} title="Documents, PDFs and text" detail="By their words and by what they are about. About 330 MB.">
          <StatusDot t={t} tone={model[0]} label={model[1]} testId="setup-model" />
        </SettingRow>
        {kind('pictures', 'Pictures', `By what they show and the text in them. ${more(true)}`)}
        {kind('audio', 'Recordings', `By how they sound. ${more(!on?.pictures)}`)}
        {kind('video', 'Videos', `By what they show and how they sound. ${more(!on?.pictures && !on?.audio)}`)}
        {kind('transcripts', 'Write down what is said', on?.audio || on?.video ? 'In recordings and videos, so they are found by their words. 1.0 GB more to download.' : 'Does nothing while recordings and videos are off.', { indent: true, dim: !on?.audio && !on?.video })}
      </Card>,
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence('All of this can be changed in Settings. Besides these downloads, Trove only asks GitHub once a day for a new release.', { color: t.tertiary }),
    ]
  } else {
    const tried = summon > shownBefore.current
    body = [
      sentence('A shortcut shows this panel over whatever you are working in, and hides it again.'),
      <Card t={t}>
        <SettingRow t={t} titleTestId="setup-hotkey" title={hotkey?.label ?? 'Not set'} detail={onChangeHotkey ? 'Works in any app.' : undefined}>
          {hotkey && !hotkey.registered && <Badge t={t} tone="warn" label="Taken by another app" testId="setup-hotkey-taken" />}
          {onChangeHotkey && <Button t={t} testId="setup-change-hotkey" label="Change" onClick={onChangeHotkey} />}
        </SettingRow>
      </Card>,
      ...(onChangeHotkey && hotkey
        ? [sentence(tried ? 'The shortcut works.' : hotkey.registered ? `Try it: press ${hotkey.label} to hide Trove, and again to bring it back.` : `Another app holds ${hotkey.label}. Choose a different one.`, { color: tried ? t.ok : t.secondary, testId: 'setup-try' })]
        : []),
      ...(atLogin !== null
        ? [
            <Card t={t}>
              <SettingRow t={t} title={`Start Trove ${AT_LOGIN}`} detail={MAC ? 'It waits in the menu bar, and the shortcut works from then on.' : 'Its daemon starts, so indexing carries on and a search answers at once.'}>
                <Switch t={t} testId="setup-login" label={`Start Trove ${AT_LOGIN}`} checked={atLogin} onToggle={() => setAtLogin(!atLogin)} />
              </SettingRow>
            </Card>,
          ]
        : []),
      ...(error ? [sentence(error, { color: t.danger, testId: 'setup-error' })] : []),
      sentence(`Next is the search itself, with a few searches that find something in what Trove has read so far${hasSources ? '' : ', once there is a folder'}.`, { color: t.tertiary }),
    ]
  }
  // A folder that cannot be read is said on every step, in place of what the step has there: it is the one thing to act on.
  if (refused) {
    const notAllowed = refused.lastError!.startsWith(NOT_ALLOWED)
    foot = (
      <>
        <text testId="setup-refused" style={{ color: t.warn, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {notAllowed ? `${MAC ? 'macOS has' : 'The system has'} not let Trove read ${refused.source.name}` : `${refused.source.name}: ${refused.lastError}`}
        </text>
        {MAC && notAllowed && <Button t={t} testId="setup-privacy" label="Privacy Settings" onClick={() => void actions.browse(PRIVACY_SETTINGS).catch((e) => setError(message(e)))} />}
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
        <Button t={t} testId="setup-skip" label="Skip Setup" onClick={onDone} />
        <div style={{ flexGrow: 1, minWidth: 0, display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: SPACE.medium, paddingLeft: SPACE.small, paddingRight: SPACE.small }}>{foot}</div>
        {step > 0 && <Button t={t} testId="setup-back" label="Back" onClick={() => setStep(step - 1)} disabled={busy} />}
        <Button t={t} testId="setup-next" tone="primary" disabled={busy} onClick={next} label={step === 0 ? (chosen ? `Add ${chosen === 1 ? 'Folder' : `${chosen} Folders`}` : 'Continue') : step === 1 ? 'Continue' : 'Start Searching'} />
      </div>
    </div>
  )
}
