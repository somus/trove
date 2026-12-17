// Film: a frame every few seconds, each given to the model's picture encoder; the soundtrack is read as a recording
// is (audio.ts). macOS: AVFoundation through the native ocr-helper, and the fetched ffmpeg for what that does not
// read. Elsewhere: the fetched ffmpeg.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ffmpegFile, ffmpegPath } from '../embed/model.ts'
import { nativeDir } from '../paths.ts'
import { decoded, extOf, FFMPEG_FLAGS, needsFfmpeg, type Piece } from './audio.ts'
import { helperCommand, sandboxed } from './sandbox.ts'

export interface VideoReader {
  /** Lowercase extensions this build reads. */
  readonly exts: ReadonlySet<string>
  /** The command that writes a frame for every FRAME_SECONDS from `from` seconds on to its stdout, as BMP files one after another, upright and at most FRAME_SIDE pixels a side. */
  /** `side`: the longest side of a frame in pixels, FRAME_SIDE unless given. */
  command(path: string, from: number, side?: number): string[]
}

/** As far apart as the windows of the soundtrack start, so a moment has a frame and a window. */
export const FRAME_SECONDS = 5
const FRAME_SIDE = 640
/**
 * Frames whose average hashes (16 by 16 cells) differ in this many bits or fewer show the same thing: only the first
 * is kept. A held slide differs from itself in none and a slow test pattern in two; two photographs with the same
 * black bars beside them differed in ten, and in two with 8 by 8 cells, which is why the hash is the larger one.
 */
const SAME_BITS = 4
const HASH_SIDE = 16

/** What AVFoundation reads. Matroska, WebM, AVI and WMV files are not among them: on a Mac those go to ffmpeg. */
const SYSTEM = ['mp4', 'mov', 'm4v']
const FFMPEG = [...SYSTEM, 'mkv', 'webm', 'avi', 'wmv', 'mpg', 'mpeg', '3gp']

export class SystemVideo implements VideoReader {
  readonly exts = new Set(SYSTEM)
  constructor(private helperPath: string) {}
  command(path: string, from: number, side = FRAME_SIDE): string[] {
    return [...helperCommand(this.helperPath), '--frames', path, '--from', String(from), '--every', String(FRAME_SECONDS), '--size', String(side)]
  }
}

export class FfmpegVideo implements VideoReader {
  readonly exts = new Set(FFMPEG)
  /** `before`: what the command is run through, such as a sandbox. */
  constructor(private ffmpeg: string, private before: string[] = []) {}
  command(path: string, from: number, side = FRAME_SIDE): string[] {
    // Only key frames are decoded, which takes a hundredth of the time; each frame given is the key frame before its time.
    // round=up: the frame for a time is the last one before it, not the nearest, and the last seconds get one too.
    // Run through something else, a missing ffmpeg would look like a file it gave up on, which is not tried again.
    if (this.before.length && !existsSync(this.ffmpeg)) throw new Error('ffmpeg is not fetched yet')
    const filter = `fps=1/${FRAME_SECONDS}:round=up,scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`
    return [...this.before, this.ffmpeg, ...FFMPEG_FLAGS, '-skip_frame', 'nokey', ...(from ? ['-ss', String(from)] : []), '-i', path, '-an', '-map', '0:v:0', '-vf', filter, '-c:v', 'bmp', '-pix_fmt', 'bgr24', '-f', 'image2pipe', '-']
  }
}

/** A Mac with a fetched ffmpeg: the system decodes what it reads, and ffmpeg the rest. */
export class EitherVideo implements VideoReader {
  readonly exts: ReadonlySet<string>
  constructor(private helper: VideoReader, private ffmpeg: VideoReader) {
    this.exts = new Set([...helper.exts, ...ffmpeg.exts])
  }
  command(path: string, from: number, side?: number): string[] {
    return (this.helper.exts.has(extOf(path)) ? this.helper : this.ffmpeg).command(path, from, side)
  }
}

export function defaultVideo(modelsDir?: string): VideoReader {
  if (needsFfmpeg()) return new FfmpegVideo(ffmpegPath(modelsDir))
  const helper = new SystemVideo(join(nativeDir(), 'ocr-helper'))
  return ffmpegFile() ? new EitherVideo(helper, new FfmpegVideo(ffmpegPath(modelsDir), sandboxed())) : helper
}

/** An average hash of a BMP: the picture as HASH_SIDE by HASH_SIDE cells, a bit for each that is brighter than the mean. */
function averageHash(bmp: Uint8Array): bigint {
  const v = new DataView(bmp.buffer, bmp.byteOffset, bmp.length)
  const [data, width, height, bytes] = [v.getUint32(10, true), v.getInt32(18, true), Math.abs(v.getInt32(22, true)), v.getUint16(28, true) / 8]
  const stride = Math.ceil((width * bytes) / 4) * 4
  const sums = new Float64Array(HASH_SIDE * HASH_SIDE)
  const counts = new Float64Array(sums.length)
  // Every second pixel is enough to tell two frames apart.
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const at = data + y * stride + x * bytes
      const cell = Math.floor((y * HASH_SIDE) / height) * HASH_SIDE + Math.floor((x * HASH_SIDE) / width)
      sums[cell]! += bmp[at]! + bmp[at + 1]! + bmp[at + 2]!
      counts[cell]!++
    }
  }
  const cells = sums.map((sum, i) => sum / (counts[i] || 1))
  const mean = cells.reduce((a, b) => a + b, 0) / cells.length
  let hash = 0n
  for (let i = 0; i < cells.length; i++) if (cells[i]! > mean) hash |= 1n << BigInt(i)
  return hash
}

function bitsApart(a: bigint, b: bigint): number {
  let n = 0
  for (let x = a ^ b; x; x &= x - 1n) n++
  return n
}

/**
 * The frames of a film from `from` seconds on, as they are decoded, so a long film is never held whole. A frame
 * that shows what the one kept before it shows (a still scene, a slide that stays up) is passed over.
 */
export async function* videoFrames(reader: VideoReader, path: string, from: number, signal?: AbortSignal, side?: number): AsyncGenerator<Piece> {
  let buf = new Uint8Array(0)
  let start = from
  let last: bigint | null = null
  const said: { duration?: number } = {}
  for await (const chunk of decoded(reader.command(path, from, side), signal, said)) {
    const joined = new Uint8Array(buf.length + chunk.length)
    joined.set(buf)
    joined.set(chunk, buf.length)
    buf = joined
    // A BMP says its own length in bytes 2 to 5.
    for (;;) {
      if (buf.length < 6) break
      const size = new DataView(buf.buffer, buf.byteOffset).getUint32(2, true)
      if (buf.length < size) break
      const image = buf.slice(0, size)
      buf = buf.subarray(size)
      const hash = averageHash(image)
      if (last === null || bitsApart(hash, last) > SAME_BITS) {
        last = hash
        yield { start, data: image, duration: said.duration }
      }
      start += FRAME_SECONDS
    }
  }
}
