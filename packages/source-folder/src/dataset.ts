// Dataset folders: hundreds of pictures, recordings or videos of one kind with machine-made names in one folder are
// training data or an export, not the user's own material. Their media is listed by name and never read, which
// would take the model seconds to minutes a file. The rule is DigUp's (MIT), judged here from the file names a scan
// already has, with a margin so a folder near the line does not flip on every scan.
import { extOf, type MediaFormats } from '@trove/core/extract/classify'

/** Files of one kind a folder needs, and the share of them with machine-made names, to become a dataset (DigUp's numbers). */
const ENTER = { files: 300, share: 0.7 }
/**
 * A folder that is a dataset stays one until it falls below these. Every flip costs a pass over the folder (reading
 * each file, or dropping what was read), so a folder that hovers around 300, such as an export kept to its latest
 * few hundred files, must lose a third of them, or have half its names not machine-made, before it is read again.
 */
const KEEP = { files: 200, share: 0.5 }

/**
 * Names cameras, phones, scanners and recorders write, which a person keeps hundreds of in one folder: never machine
 * names. DigUp's list, plus mvi (Canon video), pict (older compact cameras), scan (scanner software numbers its
 * output), and rec, voice, zoom and tascam (voice and field recorders).
 */
const DEVICE_PREFIXES = ['img', 'dsc', 'pxl', 'mvimg', 'vid', 'gopr', 'dji', 'photo', 'whatsapp', 'screenshot', 'mvi', 'pict', 'scan', 'rec', 'voice', 'zoom', 'tascam']
/** Panasonic, Olympus, Leica and Ricoh cameras write a letter and seven digits ("P1000123"); GoPro since the HERO6 "GH010123" and "GX010123". */
const DEVICE_NUMBERED = /^(?:[plr]\d{7}|g[hx]\d{6})$/
/** Phones name a photo or recording by the date it was taken ("20261021_143022", "2026-10-21 14.30.22"). */
const DATED = /^(?:19|20)\d\d[-_. ]?(?:0[1-9]|1[0-2])[-_. ]?(?:0[1-9]|[12]\d|3[01])/
/** A hex id with optional groups: "3f9a1c0e", "3f9a1c0e-7b2d-4c1e-9a0f-1b2c3d4e5f60". */
const HEX_ID = /^[0-9a-f]{8,}(?:[-_][0-9a-f]{4,})*$/
/** Up to 16 letters, an optional separator and a number of three digits or more: "clip_000123", "frame-0042", "000000486112". */
const NUMBERED = /^[a-z]{0,16}[-_. ]?\d{3,}(?:[-_.]\d+)*$/

/** Groups of digits alone, as LibriSpeech names an utterance by reader, chapter and number: "84-121123-0000". */
const DIGIT_GROUPS = /^\d+(?:[-_]\d+){1,3}$/
/**
 * Two to four words and a number of five digits or more, as Common Voice names a clip: "common_voice_en_17260932".
 * A person who renames a set in one go numbers it with three or four digits ("summer_trip_0042"), which stays theirs.
 */
const WORDS_AND_ID = /^[a-z]+(?:[-_][a-z]+){1,3}[-_]\d{5,}$/

/** Whether a file name (with its extension) looks made by a program rather than by a person or a device. */
export function isMachineName(name: string): boolean {
  const dot = name.lastIndexOf('.')
  const stem = (dot > 0 ? name.slice(0, dot) : name).toLowerCase()
  if (DEVICE_PREFIXES.some((p) => stem.startsWith(p)) || DEVICE_NUMBERED.test(stem) || DATED.test(stem)) return false
  return HEX_ID.test(stem) || NUMBERED.test(stem) || DIGIT_GROUPS.test(stem) || WORDS_AND_ID.test(stem)
}

/** The kind of a file that is read as a picture, recording or video, by its name; undefined for any other. */
export function mediaKindOf(formats: MediaFormats): (name: string) => keyof MediaFormats | undefined {
  return (name) => {
    const ext = extOf(name)
    return formats.pictures?.has(ext) ? 'pictures' : formats.audio?.has(ext) ? 'audio' : formats.video?.has(ext) ? 'video' : undefined
  }
}

/**
 * How many of the files in one folder (`names`, not counting subfolders) are listed by name because the folder
 * looks like a dataset: every picture, recording and video in it, or 0 when it does not. `was`: it looked like one
 * at the last look.
 */
export function datasetFiles(names: string[], kindOf: (name: string) => string | undefined, was: boolean): number {
  const kinds = new Map<string, { files: number; machine: number }>()
  let media = 0
  for (const name of names) {
    const kind = kindOf(name)
    if (!kind) continue
    media++
    let n = kinds.get(kind)
    if (!n) kinds.set(kind, (n = { files: 0, machine: 0 }))
    n.files++
    if (isMachineName(name)) n.machine++
  }
  const bar = was ? KEEP : ENTER
  return [...kinds.values()].some((n) => n.files >= bar.files && n.machine >= bar.share * n.files) ? media : 0
}
