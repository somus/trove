/**
 * What a new install opens on: the folders to search, the model that is on its way, and the shortcut, one step at a
 * time. Every step can be passed over and the whole of it skipped: each is also in Settings.
 */
import { useEffect, useRef, useState } from 'react'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { KeyEvent } from '@gpuix/react'

import type { UsualFolder } from '../folders'
import { formatSize } from '../format'
import { MACHINE } from '../platform'
import { TYPE, type Theme } from '../theme'
import type { HotkeyInfo } from './App'
import { Badge, Button, Card, Checkbox, ProgressBar, SettingRow, StatusDot } from './components'
import type { Connection } from './use-engine'

const STEPS = ['Choose the folders to search', 'Search by what a file is about', 'Show Trove from anywhere'] as const
/** How often the model step asks how far the download has got: the engine says nothing of it by itself. */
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

  const embedder = conn.status?.embedder
  const refreshStatus = conn.refreshStatus
  useEffect(() => {
    if (step !== 1 || embedder?.ready) return
    const timer = setInterval(() => void refreshStatus(), DOWNLOAD_POLL_MS)
    return () => clearInterval(timer)
  }, [step, embedder?.ready, refreshStatus])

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
      </>
    )
  } else if (step === 1) {
    const d = embedder?.download
    body = (
      <>
        <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>{`To find a file by its meaning and not only its words, Trove runs a small model on this ${MACHINE}. It is downloaded once, about 330 MB. Search by name and by words works while it is on its way.`}</text>
        <Card t={t}>
          <SettingRow t={t} title="The model" detail={embedder?.error ? `Not downloaded yet: ${embedder.error}. Trove tries again every minute.` : d ? `${formatSize(d.received)} of ${formatSize(d.total)}` : undefined} detailTestId="setup-model-detail">
            {embedder?.ready ? <StatusDot t={t} tone="ok" label="Ready" testId="setup-model" /> : embedder?.error ? <StatusDot t={t} tone="warn" label="Waiting" testId="setup-model" /> : d ? <ProgressBar t={t} value={d.received / (d.total || 1)} width={160} testId="setup-model" /> : <StatusDot t={t} tone="busy" label="Getting ready" testId="setup-model" />}
          </SettingRow>
        </Card>
        <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 18, ...INSET }}>{`Besides this download, Trove asks GitHub once a day whether there is a new release. Your files, their names and what you search for stay on this ${MACHINE}.`}</text>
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
        <div style={{ flexGrow: 1 }} />
        {step > 0 && <Button t={t} testId="setup-back" label="Back" onClick={() => setStep(step - 1)} disabled={busy} />}
        <Button t={t} testId="setup-next" tone="primary" disabled={busy} onClick={next} label={step === 0 ? (chosen ? `Add ${chosen === 1 ? 'Folder' : `${chosen} Folders`}` : 'Continue') : step === 1 ? 'Continue' : 'Start Searching'} />
      </div>
    </div>
  )
}
