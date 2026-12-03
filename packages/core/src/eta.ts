import type { MediaProgress } from './types.ts'

/** A rough time estimate in words: "under a minute left", "about 12 min left", "about 2 h 10 min left". */
export function formatEta(seconds: number): string {
  if (seconds < 60) return 'under a minute left'
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `about ${minutes} min left`
  // Past an hour and a half the estimate is not good to the minute.
  const tens = Math.round(minutes / 10) * 10
  const rest = tens % 60
  return `about ${Math.floor(tens / 60)} h${rest ? ` ${rest} min` : ''} left`
}

/** The estimate with what it leaves out: "about 4 min left, then 3 recordings and videos". */
export function formatEtaLater(seconds: number, later = 0): string {
  return later ? `${formatEta(seconds)}, then ${later} ${later === 1 ? 'recording or video' : 'recordings and videos'}` : formatEta(seconds)
}

const READING: Record<MediaProgress['part'], string> = { speech: 'writing down what is said', picture: 'looking at what it shows', audio: 'listening to how it sounds' }

/** A moment in a file: "12:30", "1:02:05". */
function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const mm = String(Math.floor(s / 60) % 60)
  const ss = String(s % 60).padStart(2, '0')
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

/** Where the reading of a recording or video has got: "writing down what is said, at 12:30 of 48:10", without the length when it is not known. */
export function formatReading(m: MediaProgress): string {
  return `${READING[m.part]}, at ${clock(m.second)}${m.duration ? ` of ${clock(m.duration)}` : ''}`
}
