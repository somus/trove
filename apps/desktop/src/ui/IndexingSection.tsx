// The indexing settings in the Sources view: when Trove reads files, what every source leaves out, and which files
// are listed without being read. The rows of each card of the Settings tab. Nothing here is a fixed list: each
// default can be added to, cut down and put back.
import { MACHINE } from '../platform'
import { useEffect, useState } from 'react'
import type { Engine, EngineStatus, MediaStatus } from '@trove/core/types'
import { AUDIO_PACE, SPEECH_PACE, VIDEO_PACE, type IndexingSettings } from '@trove/core/settings'

import type { Actions } from '../actions'
import { SPACE, TYPE, type Theme } from '../theme'
import type { Notice } from './App'
import { Button, Checkbox, ProgressBar, Segmented, SettingRow, StatusDot, Switch } from './components'

type InForce = Awaited<ReturnType<Engine['getIndexing']>>

export function useIndexing(engine: Engine | null): { settings: InForce | null; refresh: () => void } {
  const [settings, setSettings] = useState<InForce | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    engine?.getIndexing().then((s) => live && setSettings(s), () => {})
    return () => {
      live = false
    }
  }, [engine, tick])
  return { settings, refresh: () => setTick((n) => n + 1) }
}

const BATTERY = { recent: 'Only files changed in the last day', all: 'Everything, as on power', nothing: 'Nothing until it is on power' } as const
const BATTERY_CHOICES = [{ value: 'recent', label: 'Recent' }, { value: 'all', label: 'Everything' }, { value: 'nothing', label: 'Nothing' }] as const
const HOURS_CHOICES = [{ value: 'any', label: 'Any time' }, { value: 'night', label: 'Nights' }] as const
const NIGHT = { from: '22:00', to: '07:00' }

/** The lists, in the words of the app. `key` is how `trove config` names the same list. */
export const LISTS = [
  { group: 'exclude', name: 'folders', title: 'Folders skipped everywhere', hint: 'dependencies, caches, version control' },
  { group: 'exclude', name: 'projectFolders', title: 'Folders skipped inside code projects', hint: 'build output, vendored code' },
  { group: 'exclude', name: 'projectMarkers', title: 'What makes a folder a code project', hint: 'a folder holding one of these' },
  { group: 'exclude', name: 'packages', title: 'Folders treated as one file', hint: 'apps and bundles, by extension' },
  { group: 'exclude', name: 'patterns', title: 'Your own exclusions', hint: 'such as Archive/** or *.log' },
  { group: 'unread', name: 'extensions', title: 'Never read: file types', hint: 'keys and certificates' },
  { group: 'unread', name: 'nameStarts', title: 'Never read: names starting with', hint: 'key and credential files' },
  { group: 'unread', name: 'nameHas', title: 'Never read: names containing', hint: 'password exports, recovery codes' },
] as const
type ListKey = `${(typeof LISTS)[number]['group']}.${(typeof LISTS)[number]['name']}`
type Lists = Record<string, Record<string, string[] | undefined> | undefined>

/** ffmpeg is fetched too, once: to decode pictures, recordings and videos, or on a Mac the kinds of recording and video the system does not read. */
const DECODER = process.platform === 'darwin' ? ' and ffmpeg for the kinds of video the Mac does not read (19 MB)' : ` and ffmpeg to decode them (${process.platform === 'win32' ? 178 : 59} MB)`
const DOWNLOAD = `A 555 MB download${DECODER}, once`
/** That download as one figure, for where there is room for no more: first-run setup. */
export const MEDIA_DOWNLOAD = `${555 + (process.platform === 'darwin' ? 0 : process.platform === 'win32' ? 178 : 59)} MB`

/** What turning pictures on costs, said wherever it is offered. */
export const PICTURES_COST = `${DOWNLOAD}, and about 1.2 GB of memory while pictures are being read.`

/** What turning on recordings or videos downloads: nothing new when `shared` (pictures or recordings) is on already. */
const download = (shared: 'pictures' | 'recordings' | null) => (shared ? `The same download${DECODER ? 's' : ''} as for ${shared}, once` : DOWNLOAD)

/** The same for recordings. */
export const audioCost = (pictures: boolean | undefined) => `${download(pictures ? 'pictures' : null)}. Every recording is listened to in full: ${AUDIO_PACE}.`

/** The same for videos. */
export const videoCost = (pictures: boolean | undefined, audio: boolean | undefined) =>
  `${download(pictures ? 'pictures' : audio ? 'recordings' : null)}. A frame for every five seconds is read as a picture is, and the sound as a recording is: ${VIDEO_PACE}, which is up to 720 pictures and an hour of sound.`

/** What writing down what is said costs. */
export const TRANSCRIPTS_COST = `A 1.0 GB download, once, and about 2 GB of memory while it listens: ${SPEECH_PACE}. For the recordings and videos that are read.`

const percent = (m: MediaStatus) => Math.round((100 * (m.received ?? 0)) / (m.total || 1))

/**
 * The downloads in one sentence or two. Pictures, recordings and videos share one, so it is said once; the model that
 * writes down what is said comes after it.
 */
export function downloadLine(status: Partial<Record<'pictures' | 'audio' | 'video' | 'transcripts', MediaStatus>>): string | null {
  const names = { pictures: 'pictures', audio: 'recordings', video: 'videos' } as const
  const shared = (['pictures', 'audio', 'video'] as const).filter((k) => status[k]?.state === 'downloading')
  const speech = status.transcripts?.state === 'downloading' ? status.transcripts : null
  const first = shared.length ? status[shared[0]!]! : null
  const list = shared.map((k) => names[k]).join(', ').replace(/, ([^,]*)$/, ' and $1')
  const out: string[] = []
  if (first) out.push(first.error ? `The download for ${list} failed and is tried again (${first.error}).` : `Downloading for ${list}: ${percent(first)}%.`)
  if (speech && first) out.push('The model that writes down what is said comes after it.')
  else if (speech) out.push(speech.error ? `The download of the model that writes down what is said failed and is tried again (${speech.error}).` : `Downloading the model that writes down what is said: ${percent(speech)}%.`)
  return out.length ? out.join(' ') : null
}

export function indexingRows({ t, engine, settings, pictures, audio, video, transcripts, actions, open, onOpen, onNotice, refresh }: {
  t: Theme
  engine: Engine | null
  settings: InForce | null
  /** How far the picture model is, from the engine's status. */
  pictures?: EngineStatus['pictures']
  audio?: EngineStatus['audio']
  video?: EngineStatus['video']
  transcripts?: EngineStatus['transcripts']
  actions: Actions
  /** The list shown entry by entry, for taking one out. */
  open: string | null
  onOpen: (key: string | null) => void
  onNotice: (notice: Notice | null) => void
  refresh: () => void
}) {
  if (!engine || !settings) return null
  const { set, inForce } = settings
  const change = (edit: (next: IndexingSettings) => void, done?: string) => {
    const next = structuredClone(set)
    edit(next)
    for (const group of ['exclude', 'unread'] as const) if (next[group] && !Object.keys(next[group]).length) delete next[group]
    engine.setIndexing(next).then(
      () => {
        if (done) onNotice({ text: done, tone: 'info' })
        refresh()
      },
      (e) => onNotice({ text: e instanceof Error ? e.message : String(e), tone: 'error' }),
    )
  }
  const rescans = 'Every source is being scanned again.'
  const status = { pictures, audio, video, transcripts }
  /** A media setting: what it finds, what it costs or why it does nothing, and how far its download has got. */
  const media = ({ key, checked, title, detail, toggle, under, idle }: { key: 'pictures' | 'audio' | 'video' | 'transcripts'; checked: boolean; title: string; detail: string; toggle: () => void; under?: boolean; idle?: boolean }) => {
    const now = status[key]
    return (
      <SettingRow key={`ix-${key}`} t={t} title={title} detail={detail} detailTestId={`indexing-${key}-state`} dim={idle} indent={under}>
        {now?.state === 'downloading' && !now.error && (
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
            <ProgressBar t={t} value={percent(now) / 100} width={56} />
            <text testId={`indexing-${key}-progress`} style={{ color: t.secondary, fontSize: TYPE.caption, whiteSpace: 'nowrap' }}>{`${percent(now)}%`}</text>
          </div>
        )}
        {now?.state === 'ready' && <StatusDot t={t} tone="ok" label="Ready" />}
        {under ? <Checkbox t={t} checked={checked} onToggle={toggle} testId={`indexing-${key}`} label={title} /> : <Switch t={t} checked={checked} onToggle={toggle} testId={`indexing-${key}`} label={title} />}
      </SettingRow>
    )
  }
  const downloading = downloadLine(status)
  const when = [
    <SettingRow key="ix-battery" t={t} title="On battery" detail={BATTERY[inForce.onBattery]} detailTestId="indexing-battery">
      <Segmented t={t} testId="indexing-battery" value={inForce.onBattery} options={BATTERY_CHOICES} onChange={(v) => change((n) => (n.onBattery = v))} />
    </SettingRow>,
    <SettingRow key="ix-hours" t={t} title="Time of day" detail={inForce.hours ? `Only between ${inForce.hours.from} and ${inForce.hours.to}` : 'At any time of day'} detailTestId="indexing-hours">
      <Segmented
        t={t}
        testId="indexing-hours"
        value={inForce.hours ? 'night' : 'any'}
        options={HOURS_CHOICES}
        onChange={(v) =>
          change((n) => {
            if (v === 'any') delete n.hours
            else n.hours = NIGHT
          })
        }
      />
    </SettingRow>,
    <SettingRow key="ix-hot" t={t} title={`Wait while the ${MACHINE} is hot`} detail="Indexing stops until it has cooled down.">
      <Switch t={t} checked={inForce.pauseWhenHot} onToggle={() => change((n) => (n.pauseWhenHot = !inForce.pauseWhenHot))} testId="indexing-hot" label={`Wait while the ${MACHINE} is hot`} />
    </SettingRow>,
    <SettingRow key="ix-gentle" t={t} title="Gentle pace" detail={`Rests between batches: half the speed and a cooler ${MACHINE}.`}>
      <Switch t={t} checked={inForce.gentle} onToggle={() => change((n) => (n.gentle = !inForce.gentle))} testId="indexing-gentle" label="Gentle pace" />
    </SettingRow>,
    <SettingRow key="ix-warm" t={t} title={`Slow down while the ${MACHINE} is warm`} detail={`Rests between batches before it gets hot: it is rarely hot, and indexing about a quarter slower.`}>
      <Switch t={t} checked={inForce.slowWhenWarm} onToggle={() => change((n) => (n.slowWhenWarm = !inForce.slowWhenWarm))} testId="indexing-warm" label={`Slow down while the ${MACHINE} is warm`} />
    </SettingRow>,
    <SettingRow key="ix-ocr" t={t} title="Read scanned pages and the text in pictures" detail="Their words are found like any other text (OCR).">
      <Switch t={t} checked={inForce.ocr} onToggle={() => change((n) => (n.ocr = !inForce.ocr))} testId="indexing-ocr" label="Read scanned pages and the text in pictures" />
    </SettingRow>,
  ]
  const what = [
    media({
      key: 'pictures', checked: inForce.pictures, title: 'Find pictures by what they show', detail: PICTURES_COST,
      toggle: () => change((n) => (n.pictures = !inForce.pictures), inForce.pictures ? 'Pictures are found by name only.' : 'Pictures are read once their model is here.'),
    }),
    media({
      key: 'audio', checked: inForce.audio, title: 'Find recordings by how they sound', detail: audioCost(inForce.pictures),
      toggle: () => change((n) => (n.audio = !inForce.audio), inForce.audio ? 'Recordings are found by name only.' : 'Recordings are read once what reads them is here.'),
    }),
    media({
      key: 'video', checked: inForce.video, title: 'Find videos by what they show and how they sound', detail: videoCost(inForce.pictures, inForce.audio),
      toggle: () => change((n) => (n.video = !inForce.video), inForce.video ? 'Videos are found by name only.' : 'Videos are read once what reads them is here.'),
    }),
    // Under recordings and videos: it writes down what is said in those that are read, and in nothing else.
    media({
      key: 'transcripts', checked: inForce.transcripts, title: 'Write down what is said', under: true, idle: !inForce.audio && !inForce.video,
      detail: inForce.audio || inForce.video ? TRANSCRIPTS_COST : 'Does nothing while recordings and videos are off: it writes down what is said in those that are read.',
      toggle: () => change((n) => (n.transcripts = !inForce.transcripts), inForce.transcripts ? 'What is said is no longer written down. What was written stays.' : inForce.audio || inForce.video ? 'What is said is written down once its model is here.' : 'What is said is written down once recordings or videos are read.'),
    }),
    ...(downloading ? [<text key="ix-media-download" testId="media-download" style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 17, paddingTop: SPACE.small, paddingBottom: SPACE.small, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>{downloading}</text>] : []),
  ]
  const exclusions = [
    <SettingRow key="ix-hidden" t={t} title="Skip hidden files and folders" detail="Those whose names start with a dot.">
      <Switch t={t} checked={inForce.exclude.hidden} onToggle={() => change((n) => ((n.exclude ??= {}).hidden = !inForce.exclude.hidden), rescans)} testId="indexing-hidden" label="Skip hidden files and folders" />
    </SettingRow>,
  ]
  const unread: typeof exclusions = []
  for (const l of LISTS) {
    const key: ListKey = `${l.group}.${l.name}`
    const now = (inForce as unknown as Lists)[l.group]![l.name]!
    const changed = (set as Lists)[l.group]?.[l.name] !== undefined
    const put = (values: string[], done: string) => change((n) => (((n as Lists)[l.group] ??= {})[l.name] = values), `${done} ${rescans}`)
    const add = async () => {
      // Names come from the clipboard, as an invite does: one a line, or separated by commas.
      const names = (await actions.paste()).split(/[\n,]/).map((x) => x.trim()).filter(Boolean)
      if (!names.length) return onNotice({ text: 'Copy the names to add first, one a line or separated by commas.', tone: 'error' })
      put([...new Set([...now, ...names])], `Added ${names.join(', ')}.`)
    }
    ;(l.group === 'unread' ? unread : exclusions).push(
      <div key={`ix-${key}`} style={{ display: 'flex', flexDirection: 'column' }}>
        <div testId={`list-${key}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minHeight: 48, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.hair, flexGrow: 1, minWidth: 0 }}>
            <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap' }}>{`${l.title}${changed ? ' · changed' : ''}`}</text>
            <text testId={`list-value-${key}`} style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
              {now.length ? `${now.length}: ${now.join(', ')}` : `None (${l.hint})`}
            </text>
          </div>
          {changed && <Button t={t} testId={`list-reset-${key}`} label="Reset" onClick={() => change((n) => void delete (n as Lists)[l.group]?.[l.name], `Back to the default. ${rescans}`)} />}
          {now.length > 0 && <Button t={t} testId={`list-edit-${key}`} label={open === key ? 'Done' : 'Edit'} onClick={() => onOpen(open === key ? null : key)} />}
          <Button t={t} testId={`list-add-${key}`} label="Add Copied" onClick={() => void add()} />
        </div>
        {open === key &&
          now.map((entry) => (
            <div key={entry} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 32, paddingLeft: SPACE.wide, paddingRight: SPACE.medium }}>
              <text style={{ color: t.secondary, fontSize: TYPE.small, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{entry}</text>
              <Button t={t} testId={`list-remove-${key}-${entry}`} label="Remove" onClick={() => put(now.filter((x) => x !== entry), `Removed ${entry}.`)} />
            </div>
          ))}
        {open === key && <div style={{ height: 8 }} />}
      </div>,
    )
  }
  return { when, what, exclusions, unread }
}
