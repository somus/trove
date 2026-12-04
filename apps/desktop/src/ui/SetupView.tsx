/**
 * What a new install opens on: the folders to search, the model that is on its way, and the shortcut, one step at a
 * time. Every step can be passed over and the whole of it skipped: each is also in Settings.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { KeyEvent } from '@gpuix/react'

import type { UsualFolder } from '../folders'
import { formatSize } from '../format'
import { MACHINE } from '../platform'
import { TYPE, type Theme } from '../theme'
import type { HotkeyInfo } from './App'
import { Badge, Button, Card, Checkbox, ProgressBar, SettingRow, StatusDot, Switch } from './components'
import { MEDIA_DOWNLOAD, useIndexing } from './IndexingSection'
import type { Connection } from './use-engine'
import type { MediaStatus } from '@trove/core/types'

const STEPS = ['Choose the folders to search', 'Choose what Trove reads', 'Show Trove from anywhere'] as const
/** How often the second step asks how far the downloads have got: the engine says nothing of them by itself. */
const DOWNLOAD_POLL_MS = 1000

/** A card keeps this much to its sides; the sentences around it line up with it. */
const INSET = { paddingLeft: 16, paddingRight: 16 }

type Row = UsualFolder & { on: boolean }

type Props = {
  t: Theme
  conn: Connection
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

const tilde = (path: string) => (path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path)

export function SetupView({ t, conn, folders, chooseFolder, hotkey, onChangeHotkey, summon, onDone }: Props) {
  const [step, setStep] = useState(0)
  const [rows, setRows] = useState<Row[]>(() => folders.map((f) => ({ ...f, on: true })))
  /** The folders that are sources already: going back and on again does not add them twice. */
  const [added, setAdded] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** How often the panel had been shown when the shortcut step opened. */
  const shownBefore = useRef(summon)

  const status = conn.status
  const embedder = status?.embedder
  const refreshStatus = conn.refreshStatus
  const indexing = useIndexing(conn.engine)
  /** What is on its way: the model, what reads pictures, recordings and videos (one download for the three), and what writes down what is said. */
  const arriving = [
    embedder?.download,
    [status?.pictures, status?.audio, status?.video].find((m) => m?.state === 'downloading'),
    status?.transcripts?.state === 'downloading' ? status.transcripts : undefined,
  ].filter((d): d is MediaStatus | { received: number; total: number } => d !== undefined)
  const waiting = arriving.length > 0 || !embedder?.ready
  useEffect(() => {
    if (step !== 1 || !waiting) return
    const timer = setInterval(() => void refreshStatus(), DOWNLOAD_POLL_MS)
    return () => clearInterval(timer)
  }, [step, waiting, refreshStatus])

  /**
   * Takes effect at once, as the same switch in Settings does: the download starts, and the folders are scanned again.
   * One change after another, each made to the settings as they then are: two switches clicked in a row both hold.
   */
  const changes = useRef(Promise.resolve())
  const read = (kind: 'pictures' | 'audio' | 'video' | 'transcripts') => {
    const engine = conn.engine
    if (!engine) return
    setError(null)
    changes.current = changes.current
      .then(async () => {
        const now = await engine.getIndexing()
        await engine.setIndexing({ ...now.set, [kind]: !now.inForce[kind] })
        indexing.refresh()
        await refreshStatus()
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }

  const addAnother = async () => {
    const path = await chooseFolder()
    if (!path) return
    setRows((now) => (now.some((r) => r.path === path) ? now : [...now, { name: basename(path), path, on: true }]))
  }

  const addFolders = async () => {
    if (!conn.engine) return
    setBusy(true)
    setError(null)
    const done = [...added]
    const failed: string[] = []
    for (const row of rows) {
      if (!row.on || done.includes(row.path)) continue
      try {
        await conn.engine.addFolder({ path: row.path })
        done.push(row.path)
      } catch (e) {
        failed.push(`${row.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    setAdded(done)
    await conn.refreshStatus().catch(() => {})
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
    } else onDone()
  }

  const onKeyDown = (event: KeyEvent) => {
    if (event.key !== 'enter') return
    next()
    event.preventDefault()
  }

  const chosen = rows.filter((r) => r.on && !added.includes(r.path)).length
  let body
  /** Beside the buttons: how far the downloads have got. */
  let foot: ReactNode = null
  if (step === 0) {
    body = (
      <>
        <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>{`Trove reads the files in these folders so you can find them by name, by the words inside and by what they are about. They are read on this ${MACHINE} and nothing in them leaves it.`}</text>
        <Card t={t}>
          {rows.map((row, i) => (
            <SettingRow key={row.path} t={t} testId={`setup-folder-${i}`} title={row.name} detail={tilde(row.path)}>
              {added.includes(row.path) ? (
                <StatusDot t={t} tone="ok" label="Added" testId={`setup-added-${i}`} />
              ) : (
                <Checkbox t={t} testId={`setup-pick-${i}`} label={`Search ${row.name}`} checked={row.on} onToggle={() => setRows((now) => now.map((r) => (r.path === row.path ? { ...r, on: !r.on } : r)))} />
              )}
            </SettingRow>
          ))}
          <SettingRow t={t} title="Another folder" detail="Any folder, or a drive.">
            <Button t={t} testId="setup-add" label="Choose…" onClick={() => void addAnother()} />
          </SettingRow>
        </Card>
        {error && <text testId="setup-error" style={{ color: t.danger, fontSize: TYPE.small, lineHeight: 17, ...INSET }}>{error}</text>}
        <text testId="setup-left-out" style={{ color: t.tertiary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>Left out of every folder: hidden files, dependency and cache folders, and what code projects build. The rules are in Settings, and each folder lists what it left out.</text>
      </>
    )
  } else if (step === 1) {
    const on = indexing.settings?.inForce
    const more = (first: boolean) => (first ? `${MEDIA_DOWNLOAD} more to download.` : 'No further download.')
    const received = arriving.reduce((n, d) => n + (d.received ?? 0), 0)
    const total = arriving.reduce((n, d) => n + (d.total ?? 0), 0)
    const failed = embedder?.error ?? arriving.map((d) => ('error' in d ? d.error : undefined)).find(Boolean)
    const kind = (key: 'pictures' | 'audio' | 'video' | 'transcripts', title: string, detail: string, opts: { indent?: boolean; dim?: boolean } = {}) => (
      <SettingRow key={key} t={t} title={title} detail={detail} indent={opts.indent} dim={opts.dim}>
        <Switch t={t} testId={`setup-read-${key}`} label={title} checked={on?.[key] ?? false} onToggle={() => read(key)} />
      </SettingRow>
    )
    foot = failed ? (
      <text testId="setup-download" style={{ color: t.warn, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{`A download failed and is tried again: ${failed}`}</text>
    ) : arriving.length ? (
      <>
        <ProgressBar t={t} value={received / (total || 1)} width={120} />
        <text testId="setup-download" style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{`Downloading ${formatSize(received)} of ${formatSize(total)}`}</text>
      </>
    ) : null
    body = (
      <>
        <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>{`Every file is found by its name. To find one by what is in it, Trove runs models on this ${MACHINE}, each downloaded once. Search by name and by words works meanwhile.`}</text>
        <Card t={t}>
          <SettingRow t={t} title="Documents, PDFs and text" detail="By their words and by what they are about. About 330 MB.">
            {embedder?.ready ? <StatusDot t={t} tone="ok" label="Ready" testId="setup-model" /> : embedder?.error ? <StatusDot t={t} tone="warn" label="Waiting" testId="setup-model" /> : <StatusDot t={t} tone="busy" label={embedder?.download ? 'Downloading' : 'Getting ready'} testId="setup-model" />}
          </SettingRow>
          {kind('pictures', 'Pictures', `By what they show and the text in them. ${more(true)}`)}
          {kind('audio', 'Recordings', `By how they sound. ${more(!on?.pictures)}`)}
          {kind('video', 'Videos', `By what they show and how they sound. ${more(!on?.pictures && !on?.audio)}`)}
          {kind('transcripts', 'Write down what is said', on?.audio || on?.video ? 'In recordings and videos, so they are found by their words. 1.0 GB more to download.' : 'Does nothing while recordings and videos are off.', { indent: true, dim: !on?.audio && !on?.video })}
        </Card>
        {error && <text testId="setup-error" style={{ color: t.danger, fontSize: TYPE.small, lineHeight: 17, ...INSET }}>{error}</text>}
        <text style={{ color: t.tertiary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>All of this can be changed in Settings. Besides these downloads, Trove only asks GitHub once a day for a new release.</text>
      </>
    )
  } else {
    const tried = summon > shownBefore.current
    body = (
      <>
        <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>A shortcut shows this panel over whatever you are working in, and hides it again.</text>
        <Card t={t}>
          <SettingRow t={t} titleTestId="setup-hotkey" title={hotkey?.label ?? 'Not set'} detail={onChangeHotkey ? 'Works in any app.' : undefined}>
            {hotkey && !hotkey.registered && <Badge t={t} tone="warn" label="Taken by another app" testId="setup-hotkey-taken" />}
            {onChangeHotkey && <Button t={t} testId="setup-change-hotkey" label="Change" onClick={onChangeHotkey} />}
          </SettingRow>
        </Card>
        {onChangeHotkey && hotkey && (
          <text testId="setup-try" style={{ color: tried ? t.ok : t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>
            {tried ? 'The shortcut works.' : hotkey.registered ? `Try it: press ${hotkey.label} to hide Trove, and again to bring it back.` : `Another app holds ${hotkey.label}. Choose a different one.`}
          </text>
        )}
      </>
    )
  }

  return (
    <div testId="setup" tabIndex={0} autoFocus onKeyDown={onKeyDown} style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 26, paddingLeft: 30, paddingRight: 30, flexShrink: 0 }}>
        <text testId="setup-title" style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600, flexGrow: 1 }}>{STEPS[step]}</text>
        <text testId="setup-step" style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{`Step ${step + 1} of ${STEPS.length}`}</text>
        <ProgressBar t={t} value={(step + 1) / STEPS.length} />
      </div>
      <div style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 14, paddingLeft: 14, paddingRight: 14, minHeight: 0, overflow: 'hidden' }}>{body}</div>
      <div style={{ borderTopWidth: 1, borderColor: t.separator, display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, paddingLeft: 30, paddingRight: 30, flexShrink: 0 }}>
        <Button t={t} testId="setup-skip" label="Skip Setup" onClick={onDone} />
        <div style={{ flexGrow: 1, minWidth: 0, display: 'flex', flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, paddingLeft: 8, paddingRight: 8 }}>{foot}</div>
        {step > 0 && <Button t={t} testId="setup-back" label="Back" onClick={() => setStep(step - 1)} disabled={busy} />}
        <Button t={t} testId="setup-next" tone="primary" disabled={busy} onClick={next} label={step === 0 ? (chosen ? `Add ${chosen === 1 ? 'Folder' : `${chosen} Folders`}` : 'Continue') : step === 1 ? 'Continue' : 'Start Searching'} />
      </div>
    </div>
  )
}
