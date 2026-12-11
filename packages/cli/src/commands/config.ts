import { loginItem } from '@trove/core/login'
import { AUDIO_PACE, indexingInForce, SPEECH_PACE, VIDEO_PACE } from '@trove/core/settings'
import { clean } from '../format.ts'
import { UsageError, withEngine } from './shared.ts'

/** The lists of the indexing settings, as `trove config` names them. */
const LISTS = ['exclude.folders', 'exclude.projectFolders', 'exclude.projectMarkers', 'exclude.packages', 'exclude.patterns', 'unread.extensions', 'unread.nameStarts', 'unread.nameHas'] as const
type ListKey = (typeof LISTS)[number]
type Lists = Record<string, Record<string, string[] | undefined> | undefined>

export async function config(rest: string[]): Promise<void> {
  const [action, key, ...values] = rest
  const usage = 'usage: trove config | set <key> <value> | add <list> <name...> | remove <list> <name...> | reset <key> | reset all'
  const listOf = (k: string | undefined): [group: string, name: string] => {
    if (!LISTS.includes(k as ListKey)) throw new UsageError(`${k ?? 'no list'}: the lists are ${LISTS.join(', ')}`)
    return k!.split('.') as [string, string]
  }
  const onOff = (v: string | undefined) => {
    if (v !== 'on' && v !== 'off') throw new UsageError('the value is on or off')
    return v === 'on'
  }
  // Whether Trove starts at sign-in is the system's to hold, not the daemon's: no daemon is asked.
  const login = loginItem()
  const atLogin = process.platform === 'darwin' ? 'at login' : 'when you sign in'
  if (key === 'startAtLogin') {
    if (action !== 'set') throw new UsageError('startAtLogin is set on or off: trove config set startAtLogin on')
    const on = onOff(values[0])
    if (login.state() === null) throw new Error(`this trove cannot be started ${atLogin}: ${process.platform === 'linux' ? 'it is not installed as a systemd user service' : 'it is not an installed one'}`)
    login.set(on)
    return console.log(on ? `Trove starts ${atLogin}.` : `Trove no longer starts ${atLogin}. It starts with the first trove command${process.platform === 'linux' ? '' : ' or when the app is opened'}.`)
  }
  return withEngine(async (e) => {
    const { set, inForce } = await e.getIndexing()
    if (action === undefined) {
      const mark = (changed: boolean) => (changed ? '*' : ' ')
      const download = `a 555 MB download and ffmpeg, ${process.platform === 'darwin' ? 19 : process.platform === 'win32' ? 178 : 59} MB`
      const list = (k: ListKey) => {
        const [group, name] = k.split('.') as [string, string]
        return `${mark((set as Lists)[group]?.[name] !== undefined)} ${k.padEnd(23)} ${(inForce as unknown as Lists)[group]![name]!.map((x) => clean(x)).join(', ') || 'none'}`
      }
      console.log(
        [
          'When indexing runs',
          `${mark(set.onBattery !== undefined)} onBattery     ${inForce.onBattery.padEnd(10)} on battery: recent (files changed in the last day), all, or nothing`,
          `${mark(set.pauseWhenHot !== undefined)} pauseWhenHot  ${(inForce.pauseWhenHot ? 'on' : 'off').padEnd(10)} wait while the machine is hot`,
          `${mark(set.hours !== undefined)} hours         ${(inForce.hours ? `${inForce.hours.from}-${inForce.hours.to}` : 'any time').padEnd(10)} index only between two times of day, such as 22:00-07:00`,
          `${mark(set.gentle !== undefined)} gentle        ${(inForce.gentle ? 'on' : 'off').padEnd(10)} rest between batches: half the speed, a cooler machine`,
          `${mark(set.slowWhenWarm !== undefined)} slowWhenWarm  ${(inForce.slowWhenWarm ? 'on' : 'off').padEnd(10)} rest between batches while the machine is warm`,
          `${mark(set.ocr !== undefined)} ocr           ${(inForce.ocr ? 'on' : 'off').padEnd(10)} read scanned PDF pages, and the text in pictures while pictures is on`,
          '',
          'When Trove starts',
          `  startAtLogin  ${(login.state() === null ? 'no' : login.state() ? 'on' : 'off').padEnd(10)} start ${atLogin}${login.state() === null ? ': not for this trove, which is not an installed one' : ''}`,
          '',
          'What is read',
          `${mark(set.pictures !== undefined)} pictures      ${(inForce.pictures ? 'on' : 'off').padEnd(10)} find pictures by what they show and the text in them (${download}, and about 1.2 GB of memory while pictures are read)`,
          `${mark(set.audio !== undefined)} audio         ${(inForce.audio ? 'on' : 'off').padEnd(10)} find recordings by how they sound, and by the words with transcripts (${inForce.pictures ? 'the same download as pictures' : download}; every recording is listened to in full, ${AUDIO_PACE})`,
          `${mark(set.video !== undefined)} video         ${(inForce.video ? 'on' : 'off').padEnd(10)} find videos by what they show and how they sound (${inForce.pictures ? 'the same download as pictures' : inForce.audio ? 'the same download as audio' : download}; a frame for every five seconds is read as a picture, and the sound as a recording: ${VIDEO_PACE}, which is up to 720 pictures and an hour of sound)`,
          `${mark(set.transcripts !== undefined)} transcripts   ${(inForce.transcripts ? 'on' : 'off').padEnd(10)} write down what is said in the recordings and videos that are read, so they are found by the words (a 1.0 GB download, about 2 GB of memory while it listens, ${SPEECH_PACE})${inForce.audio || inForce.video ? '' : '; does nothing while audio and video are off'}`,
          '',
          'Exclusions for every source  (trove excluded <sourceId> lists what a source excludes)',
          `${mark(set.exclude?.hidden !== undefined)} exclude.hidden          ${inForce.exclude.hidden ? 'on' : 'off'}`,
          ...LISTS.filter((k) => k.startsWith('exclude.')).map(list),
          '',
          'Files listed by name whose contents are never read (keys, password exports)',
          ...LISTS.filter((k) => k.startsWith('unread.')).map(list),
          '',
          '* changed from the default. trove config set | add | remove | reset.',
          'Elsewhere: the shortcut (in the app), history (trove history), MCP access (trove mcp status), devices (trove peer list).',
        ].join('\n'),
      )
      return
    }
    const next = structuredClone(set)
    const lists = next as Lists
    if (action === 'reset') {
      if (key === 'all') return void (await e.setIndexing({})), console.log('Indexing settings are back to the defaults')
      if (key === 'exclude.hidden') delete next.exclude?.hidden
      else if (key === 'onBattery' || key === 'pauseWhenHot' || key === 'hours' || key === 'gentle' || key === 'slowWhenWarm' || key === 'ocr' || key === 'pictures' || key === 'audio' || key === 'video' || key === 'transcripts') delete next[key]
      else {
        const [group, name] = listOf(key)
        delete lists[group]?.[name]
      }
    } else if (action === 'set') {
      const [value] = values
      if (key === 'onBattery') {
        if (value !== 'recent' && value !== 'all' && value !== 'nothing') throw new UsageError('onBattery is recent, all or nothing')
        next.onBattery = value
      } else if (key === 'pauseWhenHot') next.pauseWhenHot = onOff(value)
      else if (key === 'gentle') next.gentle = onOff(value)
      else if (key === 'slowWhenWarm') next.slowWhenWarm = onOff(value)
      else if (key === 'ocr') next.ocr = onOff(value)
      else if (key === 'pictures') next.pictures = onOff(value)
      else if (key === 'audio') next.audio = onOff(value)
      else if (key === 'video') next.video = onOff(value)
      else if (key === 'transcripts') next.transcripts = onOff(value)
      else if (key === 'exclude.hidden') (next.exclude ??= {}).hidden = onOff(value)
      else if (key === 'hours') {
        if (value === 'off') delete next.hours
        else {
          const [from, to] = (value ?? '').split('-')
          next.hours = { from: from ?? '', to: to ?? '' }
        }
      } else throw new UsageError(`${key ?? 'no key'}: the keys are onBattery, pauseWhenHot, hours, gentle, slowWhenWarm, ocr, pictures, audio, video, transcripts, startAtLogin, exclude.hidden (lists are changed with add and remove)`)
    } else if (action === 'add' || action === 'remove') {
      const [group, name] = listOf(key)
      if (!values.length) throw new UsageError(usage)
      const now = (inForce as unknown as Lists)[group]![name]!
      ;(lists[group] ??= {})[name] = action === 'add' ? [...new Set([...now, ...values])] : now.filter((x) => !values.includes(x))
    } else throw new UsageError(usage)
    for (const group of ['exclude', 'unread'] as const) if (next[group] && !Object.keys(next[group]).length) delete next[group]
    await e.setIndexing(next)
    const now = indexingInForce(next)
    // Transcripts are written for the recordings and videos that are read: with neither read, the setting waits.
    const idle = (key === 'transcripts' || key === 'audio' || key === 'video') && now.transcripts && !now.audio && !now.video
    console.log(
      `Changed. ${key?.startsWith('exclude.') || key?.startsWith('unread.') ? 'Every source is being scanned again with the new rules.' : ''}${idle ? 'Nothing is written down while audio and video are off: turn one on with trove config set audio on or trove config set video on.' : ''}`.trim(),
    )
  })
}
