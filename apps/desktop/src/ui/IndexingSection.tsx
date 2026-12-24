// The indexing settings in the Sources view: when Trove reads files, what every source leaves out, and which files
// are listed without being read. The rows of each card of the Settings tab. Nothing here is a fixed list: each
// default can be added to, cut down and put back.
import { useEffect, useState } from 'react'
import type { Engine, EngineStatus, MediaStatus } from '@trove/core/types'
import { AUDIO_PACE, SPEECH_PACE, VIDEO_PACE, type IndexingSettings } from '@trove/core/settings'

import type { Actions } from '../actions'
import { formatList, msg } from '../i18n'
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

const BATTERY_CHOICES = (['recent', 'all', 'nothing'] as const).map((value) => ({ value, label: msg(`indexing.battery.choice.${value}`) }))
const HOURS_CHOICES = (['any', 'night'] as const).map((value) => ({ value, label: msg(`indexing.hours.choice.${value}`) }))
const NIGHT = { from: '22:00', to: '07:00' }

/** The lists, in the words of the app. `key` is how `trove config` names the same list. */
export const LISTS = [
  { group: 'exclude', name: 'folders' },
  { group: 'exclude', name: 'projectFolders' },
  { group: 'exclude', name: 'projectMarkers' },
  { group: 'exclude', name: 'packages' },
  { group: 'exclude', name: 'patterns' },
  { group: 'unread', name: 'extensions' },
  { group: 'unread', name: 'nameStarts' },
  { group: 'unread', name: 'nameHas' },
] as const
type ListKey = `${(typeof LISTS)[number]['group']}.${(typeof LISTS)[number]['name']}`
type Lists = Record<string, Record<string, string[] | undefined> | undefined>

/** ffmpeg is fetched too, once: to decode pictures, recordings and videos, or on a Mac the kinds of recording and video the system does not read. */
const MODEL_MB = 555
const TOOL_MB = process.platform === 'darwin' ? 19 : process.platform === 'win32' ? 178 : 59
const megabytes = (n: number) => msg('size.mb', { amount: String(n) })
const SIZES = { model: megabytes(MODEL_MB), tool: megabytes(TOOL_MB) }
/** That download as one figure, for where there is room for no more: first-run setup. */
export const MEDIA_DOWNLOAD = megabytes(MODEL_MB + (process.platform === 'darwin' ? 0 : TOOL_MB))

/** What turning pictures on costs, said wherever it is offered. */
export const PICTURES_COST = msg('indexing.cost.pictures', SIZES)

/** What turning on recordings or videos downloads: nothing new when `shared` (pictures or recordings) is on already. */
const download = (shared: 'pictures' | 'recordings' | null) => (shared === 'pictures' ? msg('indexing.cost.sameAsPictures') : shared ? msg('indexing.cost.sameAsRecordings') : msg('indexing.cost.download', SIZES))

/** The same for recordings. */
export const audioCost = (pictures: boolean | undefined) => `${download(pictures ? 'pictures' : null)} ${msg('indexing.cost.audio', { pace: AUDIO_PACE })}`

/** The same for videos. */
export const videoCost = (pictures: boolean | undefined, audio: boolean | undefined) =>
  `${download(pictures ? 'pictures' : audio ? 'recordings' : null)} ${msg('indexing.cost.video', { pace: VIDEO_PACE })}`

/** What writing down what is said costs. */
export const TRANSCRIPTS_COST = msg('indexing.cost.transcripts', { model: msg('size.gb', { amount: '1.0' }), pace: SPEECH_PACE })

const percent = (m: MediaStatus) => Math.round((100 * (m.received ?? 0)) / (m.total || 1))

/**
 * The downloads in one sentence or two. Pictures, recordings and videos share one, so it is said once; the model that
 * writes down what is said comes after it.
 */
export function downloadLine(status: Partial<Record<'pictures' | 'audio' | 'video' | 'transcripts', MediaStatus>>): string | null {
  const shared = (['pictures', 'audio', 'video'] as const).filter((k) => status[k]?.state === 'downloading')
  const speech = status.transcripts?.state === 'downloading' ? status.transcripts : null
  const first = shared.length ? status[shared[0]!]! : null
  const kinds = formatList(shared.map((k) => msg(`indexing.kind.${k}`)))
  const out: string[] = []
  if (first) out.push(first.error ? msg('indexing.download.failed', { kinds, error: first.error }) : msg('indexing.download.progress', { kinds, percent: percent(first) }))
  if (speech && first) out.push(msg('indexing.download.transcriptsNext'))
  else if (speech) out.push(speech.error ? msg('indexing.download.transcriptsFailed', { error: speech.error }) : msg('indexing.download.transcriptsProgress', { percent: percent(speech) }))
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
      (e) => onNotice({ text: msg('settings.error.save', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' }),
    )
  }
  const rescans = msg('indexing.rescans')
  const status = { pictures, audio, video, transcripts }
  /** A media setting: what it finds, what it costs or why it does nothing, and how far its download has got. */
  const media = ({ key, checked, title, detail, toggle, under, idle }: { key: 'pictures' | 'audio' | 'video' | 'transcripts'; checked: boolean; title: string; detail: string; toggle: () => void; under?: boolean; idle?: boolean }) => {
    const now = status[key]
    return (
      <SettingRow key={`ix-${key}`} t={t} title={title} detail={detail} detailTestId={`indexing-${key}-state`} dim={idle} indent={under}>
        {now?.state === 'downloading' && !now.error && (
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
            <ProgressBar t={t} value={percent(now) / 100} width={56} />
            <text testId={`indexing-${key}-progress`} style={{ color: t.secondary, fontSize: TYPE.caption, whiteSpace: 'nowrap' }}>{msg('common.percent', { percent: percent(now) })}</text>
          </div>
        )}
        {now?.state === 'ready' && <StatusDot t={t} tone="ok" label={msg('indexing.ready')} />}
        {under ? <Checkbox t={t} checked={checked} onToggle={toggle} testId={`indexing-${key}`} label={title} /> : <Switch t={t} checked={checked} onToggle={toggle} testId={`indexing-${key}`} label={title} />}
      </SettingRow>
    )
  }
  const downloading = downloadLine(status)
  const when = [
    <SettingRow key="ix-battery" t={t} title={msg('indexing.battery.title')} detail={msg(`indexing.battery.${inForce.onBattery}`)} detailTestId="indexing-battery">
      <Segmented t={t} testId="indexing-battery" value={inForce.onBattery} options={BATTERY_CHOICES} onChange={(v) => change((n) => (n.onBattery = v))} />
    </SettingRow>,
    <SettingRow key="ix-hours" t={t} title={msg('indexing.hours.title')} detail={inForce.hours ? msg('indexing.hours.between', inForce.hours) : msg('indexing.hours.any')} detailTestId="indexing-hours">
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
    <SettingRow key="ix-hot" t={t} title={msg('indexing.hot.title')} detail={msg('indexing.hot.detail')}>
      <Switch t={t} checked={inForce.pauseWhenHot} onToggle={() => change((n) => (n.pauseWhenHot = !inForce.pauseWhenHot))} testId="indexing-hot" label={msg('indexing.hot.title')} />
    </SettingRow>,
    <SettingRow key="ix-gentle" t={t} title={msg('indexing.gentle.title')} detail={msg('indexing.gentle.detail')}>
      <Switch t={t} checked={inForce.gentle} onToggle={() => change((n) => (n.gentle = !inForce.gentle))} testId="indexing-gentle" label={msg('indexing.gentle.title')} />
    </SettingRow>,
    <SettingRow key="ix-warm" t={t} title={msg('indexing.warm.title')} detail={msg('indexing.warm.detail')}>
      <Switch t={t} checked={inForce.slowWhenWarm} onToggle={() => change((n) => (n.slowWhenWarm = !inForce.slowWhenWarm))} testId="indexing-warm" label={msg('indexing.warm.title')} />
    </SettingRow>,
  ]
  const ocr = (
    <SettingRow key="ix-ocr" t={t} title={msg('indexing.ocr.title')} detail={msg('indexing.ocr.detail')}>
      <Switch t={t} checked={inForce.ocr} onToggle={() => change((n) => (n.ocr = !inForce.ocr))} testId="indexing-ocr" label={msg('indexing.ocr.title')} />
    </SettingRow>
  )
  const what = [
    media({
      key: 'pictures', checked: inForce.pictures, title: msg('indexing.pictures.title'), detail: PICTURES_COST,
      toggle: () => change((n) => (n.pictures = !inForce.pictures), inForce.pictures ? msg('indexing.pictures.off') : msg('indexing.pictures.on')),
    }),
    media({
      key: 'audio', checked: inForce.audio, title: msg('indexing.audio.title'), detail: audioCost(inForce.pictures),
      toggle: () => change((n) => (n.audio = !inForce.audio), inForce.audio ? msg('indexing.audio.off') : msg('indexing.audio.on')),
    }),
    media({
      key: 'video', checked: inForce.video, title: msg('indexing.video.title'), detail: videoCost(inForce.pictures, inForce.audio),
      toggle: () => change((n) => (n.video = !inForce.video), inForce.video ? msg('indexing.video.off') : msg('indexing.video.on')),
    }),
    // Under recordings and videos: it writes down what is said in those that are read, and in nothing else.
    media({
      key: 'transcripts', checked: inForce.transcripts, title: msg('indexing.transcripts.title'), under: true, idle: !inForce.audio && !inForce.video,
      detail: inForce.audio || inForce.video ? TRANSCRIPTS_COST : msg('indexing.transcripts.needs'),
      toggle: () => change((n) => (n.transcripts = !inForce.transcripts), inForce.transcripts ? msg('indexing.transcripts.off') : inForce.audio || inForce.video ? msg('indexing.transcripts.on') : msg('indexing.transcripts.onLater')),
    }),
    ...(downloading ? [<text key="ix-media-download" testId="media-download" style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 17, paddingTop: SPACE.small, paddingBottom: SPACE.small, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>{downloading}</text>] : []),
  ]
  const exclusions = [
    <SettingRow key="ix-hidden" t={t} title={msg('exclusions.hidden.title')} detail={msg('exclusions.hidden.detail')}>
      <Switch t={t} checked={inForce.exclude.hidden} onToggle={() => change((n) => ((n.exclude ??= {}).hidden = !inForce.exclude.hidden), rescans)} testId="indexing-hidden" label={msg('exclusions.hidden.title')} />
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
      if (!names.length) return onNotice({ text: msg('exclusions.pasteNothing'), tone: 'error' })
      put([...new Set([...now, ...names])], msg('exclusions.notice.added', { names: names.join(', ') }))
    }
    ;(l.group === 'unread' ? unread : exclusions).push(
      <div key={`ix-${key}`} style={{ display: 'flex', flexDirection: 'column' }}>
        <div testId={`list-${key}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minHeight: 48, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.hair, flexGrow: 1, minWidth: 0 }}>
            <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap' }}>{`${msg(`exclusions.list.${l.name}.title`)}${changed ? ` · ${msg('exclusions.list.changed')}` : ''}`}</text>
            <text testId={`list-value-${key}`} style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
              {now.length ? msg('exclusions.list.value', { count: now.length, names: now.join(', ') }) : msg('exclusions.list.none', { hint: msg(`exclusions.list.${l.name}.hint`) })}
            </text>
          </div>
          {changed && <Button t={t} testId={`list-reset-${key}`} label={msg('exclusions.reset')} onClick={() => change((n) => void delete (n as Lists)[l.group]?.[l.name], `${msg('exclusions.notice.reset')} ${rescans}`)} />}
          {now.length > 0 && <Button t={t} testId={`list-edit-${key}`} label={open === key ? msg('common.done') : msg('exclusions.edit')} onClick={() => onOpen(open === key ? null : key)} />}
          <Button t={t} testId={`list-add-${key}`} label={msg('exclusions.paste')} onClick={() => void add()} />
        </div>
        {open === key &&
          now.map((entry) => (
            <div key={entry} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 32, paddingLeft: SPACE.wide, paddingRight: SPACE.medium }}>
              <text style={{ color: t.secondary, fontSize: TYPE.small, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{entry}</text>
              <Button t={t} testId={`list-remove-${key}-${entry}`} label={msg('common.remove')} onClick={() => put(now.filter((x) => x !== entry), msg('exclusions.notice.removed', { name: entry }))} />
            </div>
          ))}
        {open === key && <div style={{ height: 8 }} />}
      </div>,
    )
  }
  return { when, ocr, what, exclusions, unread }
}
