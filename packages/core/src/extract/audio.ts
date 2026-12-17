// Sound: a recording decoded to plain samples and cut into the windows the model's sound encoder is given. macOS:
// AVFoundation through the native ocr-helper, and ffmpeg for what that does not read. Elsewhere: ffmpeg. It is a
// pinned build fetched when recordings are turned on.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ffmpegFile, ffmpegPath } from '../embed/model.ts'
import { nativeDir } from '../paths.ts'
import { Unreadable } from './extractor.ts'
import { helperCommand, sandboxed } from './sandbox.ts'

/** A piece of a recording or a film as the model takes it: a window of sound as a WAV file (one channel, 16-bit, 16,000 samples a second), or a frame as a BMP file. */
export interface Piece {
  /** Seconds from the start. */
  start: number
  data: Uint8Array
  /** How long the file is in seconds, once its decoder has said so. */
  duration?: number
}

export interface AudioReader {
  /** Lowercase extensions this build reads. */
  readonly exts: ReadonlySet<string>
  /**
   * The command that writes the recording from `from` seconds on to its stdout, as headerless samples in the format
   * above. On stderr it says how long the file is (see decoderSaid), and why it could not be read when it cannot.
   */
  command(path: string, from: number): string[]
}

const RATE = 16_000
/**
 * Ten seconds, a new one every five. Measured on recordings of four sentences with six words of one sentence for a
 * query: the right recording came first for 59 to 67%, against 20 to 32% with windows of 30 seconds every 25.
 */
const WINDOW_SECONDS = 10
export const HOP_SECONDS = 5
/**
 * What is said is written down thirty seconds at a time, none of them twice. Measured on two read chapters cut into
 * windows: 4.4 and 2.8% of the words wrong at thirty seconds, against 7.0 and 3.6% at ten and 4.4 and 2.4% at sixty.
 */
export const SPEECH_SECONDS = 30
/** Below this root mean square (about -54 dB) a window is silence, and is not given to the model. */
const SILENCE = 64

/** What AVFoundation reads. Ogg and WMA files are not among them: on a Mac those go to ffmpeg. */
const SYSTEM = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'aif', 'aiff']
const FFMPEG = [...SYSTEM, 'ogg', 'opus', 'wma']

export class SystemAudio implements AudioReader {
  readonly exts = new Set(SYSTEM)
  constructor(private helperPath: string) {}
  command(path: string, from: number): string[] {
    return [...helperCommand(this.helperPath), '--audio', path, '--from', String(from)]
  }
}

export class FfmpegAudio implements AudioReader {
  readonly exts = new Set(FFMPEG)
  /** `before`: what the command is run through, such as a sandbox. */
  constructor(private ffmpeg: string, private before: string[] = []) {}
  command(path: string, from: number): string[] {
    // Run through something else, a missing ffmpeg would look like a file it gave up on, which is not tried again.
    if (this.before.length && !existsSync(this.ffmpeg)) throw new Error('ffmpeg is not fetched yet')
    return [...this.before, this.ffmpeg, ...FFMPEG_FLAGS, ...(from ? ['-ss', String(from)] : []), '-i', path, '-vn', '-map', '0:a:0', '-f', 's16le', '-ac', '1', '-ar', String(RATE), '-']
  }
}

/**
 * How ffmpeg is run to decode: without stdin, and with each message tagged with its level, so that its Duration line
 * can be told from its errors. It reads files and pipes only: a file that is a playlist, or names another source
 * inside, cannot send it to the network, which matters where there is no sandbox to stop it.
 */
export const FFMPEG_FLAGS = ['-nostdin', '-loglevel', 'level+info', '-hide_banner', '-nostats', '-protocol_whitelist', 'file,pipe']

/** The extension of a path, as the readers list theirs. */
export const extOf = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase()

/**
 * A Mac with a fetched ffmpeg: what the system reads it decodes, and ffmpeg the rest. The sound of a video is asked
 * for by the video's path, so the system is given what it reads of either kind (`system`).
 */
export class EitherAudio implements AudioReader {
  readonly exts: ReadonlySet<string>
  constructor(private helper: AudioReader, private ffmpeg: AudioReader, private system: ReadonlySet<string>) {
    this.exts = new Set([...helper.exts, ...ffmpeg.exts])
  }
  command(path: string, from: number): string[] {
    return (this.system.has(extOf(path)) ? this.helper : this.ffmpeg).command(path, from)
  }
}

let noHelper: boolean | undefined
/** Whether everything is decoded by a fetched ffmpeg here: where the system has no decoder of its own. */
export const needsFfmpeg = () => (noHelper ??= !existsSync(join(nativeDir(), 'ocr-helper')))
/** Whether a fetched ffmpeg decodes anything here, and so has to arrive before a recording or a video is read. */
export const usesFfmpeg = () => needsFfmpeg() || ffmpegFile() !== null
/** What the Mac's helper decodes of recordings and videos. */
export const SYSTEM_MEDIA: ReadonlySet<string> = new Set([...SYSTEM, 'mp4', 'mov', 'm4v'])

/** `modelsDir`: where the fetched ffmpeg is kept. It may arrive after this is called; nothing is read before it has. */
export function defaultAudio(modelsDir?: string): AudioReader {
  if (needsFfmpeg()) return new FfmpegAudio(ffmpegPath(modelsDir))
  const helper = new SystemAudio(join(nativeDir(), 'ocr-helper'))
  // It reads files the user did not write, as the document parser does, and is kept from the network the same way.
  return ffmpegFile() ? new EitherAudio(helper, new FfmpegAudio(ffmpegPath(modelsDir), sandboxed()), SYSTEM_MEDIA) : helper
}

function wav(samples: Uint8Array): Uint8Array {
  const out = new Uint8Array(44 + samples.length)
  const v = new DataView(out.buffer)
  out.set(new TextEncoder().encode('RIFF'), 0)
  v.setUint32(4, 36 + samples.length, true)
  out.set(new TextEncoder().encode('WAVEfmt '), 8)
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, RATE, true)
  v.setUint32(28, RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  out.set(new TextEncoder().encode('data'), 36)
  v.setUint32(40, samples.length, true)
  out.set(samples, 44)
  return out
}

function silent(samples: Uint8Array): boolean {
  const v = new DataView(samples.buffer, samples.byteOffset, samples.length)
  let sum = 0
  for (let i = 0; i + 1 < samples.length; i += 2) sum += v.getInt16(i, true) ** 2
  return Math.sqrt(sum / (samples.length / 2)) < SILENCE
}

/**
 * What a decoder says on stderr: how long the file is, in seconds, and the last error. ocr-helper writes
 * `duration 1849.9`; ffmpeg with FFMPEG_FLAGS writes `[info]   Duration: 00:30:49.90, ...` and tags its errors
 * `[error]` or `[fatal]`, its other lines with their level. An untagged line is an error.
 */
export function decoderSaid(stderr: string): { duration?: number; error?: string } {
  const said: { duration?: number; error?: string } = {}
  for (const line of stderr.split('\n').map((l) => l.trim())) {
    const helper = /^duration (\d+(?:\.\d+)?)$/.exec(line)
    const ffmpeg = /^\[info\]\s+Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(line)
    const failed = /\[(?:error|fatal)\] (.*)/.exec(line)
    if (helper) said.duration ??= Number(helper[1])
    else if (ffmpeg) said.duration ??= Number(ffmpeg[1]) * 3600 + Number(ffmpeg[2]) * 60 + Number(ffmpeg[3])
    else if (failed) said.error = failed[1]!.trim()
    else if (line && !/^(\[[^\]]*\] )*\[(info|warning|verbose|debug|trace)\]/.test(line)) said.error = line
  }
  return said
}

/** A decoder that writes nothing for this long while it is waited on has hung: one gives sound or a frame many times a second. */
const STALL_MS = 120_000

/**
 * What a decoder writes to its stdout, as it comes: the decoder waits while the caller works. One that leaves with
 * an error makes the file unreadable. One that gives nothing for `stallMs` while it is waited on is stopped, which
 * is not the file's doing for sure, so it is not said to be unreadable and is tried again. Leaving the loop early
 * ends it. `said.duration` is set once the decoder has said how long the file is.
 */
export async function* decoded(command: string[], signal?: AbortSignal, said: { duration?: number } = {}, stallMs = STALL_MS): AsyncGenerator<Uint8Array> {
  signal?.throwIfAborted()
  const proc = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe', windowsHide: true })
  const onAbort = () => proc.kill('SIGKILL')
  signal?.addEventListener('abort', onAbort, { once: true })
  let err = ''
  const stderr = (async () => {
    const text = new TextDecoder()
    for await (const chunk of proc.stderr as unknown as AsyncIterable<Uint8Array>) {
      err += text.decode(chunk, { stream: true })
      said.duration ??= decoderSaid(err).duration
    }
  })()
  let stalled = false
  try {
    const out = (proc.stdout as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]()
    for (;;) {
      // Only while it is waited on: it writes nothing while the caller works on what it gave, and that can be long.
      const timer = setTimeout(() => {
        stalled = true
        proc.kill('SIGKILL')
      }, stallMs)
      const next = await out.next().finally(() => clearTimeout(timer))
      if (next.done) break
      yield next.value
    }
    const code = await proc.exited
    signal?.throwIfAborted()
    if (stalled) throw new Error(`the decoder gave nothing for ${stallMs} ms and was stopped`)
    await stderr
    if (code !== 0) throw new Unreadable(decoderSaid(err).error || `the file could not be decoded (exit ${code ?? proc.signalCode})`)
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
  }
}

/**
 * The windows of a recording from `from` seconds on, as they are decoded, so a long recording is never held whole:
 * each of `seconds`, a new one starting every `every`. Silent windows are passed over.
 */
export async function* soundWindows(reader: AudioReader, path: string, from: number, signal?: AbortSignal, seconds = WINDOW_SECONDS, every = HOP_SECONDS): AsyncGenerator<Piece> {
  const size = seconds * RATE * 2
  const hop = every * RATE * 2
  const buf = new Uint8Array(size)
  let have = 0
  let start = from
  /** Bytes at the front of `buf` that the window before already had. */
  let old = 0
  const said: { duration?: number } = {}
  for await (const chunk of decoded(reader.command(path, from), signal, said)) {
    for (let at = 0; at < chunk.length; ) {
      const n = Math.min(size - have, chunk.length - at)
      buf.set(chunk.subarray(at, at + n), have)
      have += n
      at += n
      if (have < size) continue
      if (!silent(buf)) yield { start, data: wav(buf), duration: said.duration }
      buf.copyWithin(0, hop)
      have = old = size - hop
      start += every
    }
  }
  // What is left after the last whole window, when it has a second or more that no window had.
  const rest = buf.subarray(0, have - (have % 2))
  if (have - old >= RATE * 2 && !silent(rest)) yield { start, data: wav(rest), duration: said.duration }
}
