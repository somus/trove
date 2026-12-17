// Pictures: a file made ready for the model's picture encoder, and the text in it. macOS: ImageIO and Apple Vision
// through the native ocr-helper, which reads every format the system does and turns a photo upright. Elsewhere the
// fetched ffmpeg makes the picture a JPEG, upright where it can, and PaddleOCR reads the text.
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ffmpegIsStatic, ffmpegPath } from '../embed/model.ts'
import { nativeDir } from '../paths.ts'
import { decoded } from './audio.ts'
import { Unreadable } from './extractor.ts'
import { ocrModelDir, XbergOcr } from './ocr-xberg.ts'
import { COLD_MS, type OcrEngine, textReading, TIMEOUTS_IN_A_ROW } from './ocr.ts'
import { helperCommand, sandboxed } from './sandbox.ts'

export interface Picture {
  /** A JPEG file. */
  image: Uint8Array
  /** The text read in the picture; '' when there is none or it was not asked for. */
  text: string
  /** The day the picture says it was taken, as noon UTC in unix seconds. */
  taken?: number
}

export interface PictureReader {
  /** Lowercase extensions this build reads. */
  readonly exts: ReadonlySet<string>
  read(path: string, opts: { text: boolean; signal?: AbortSignal }): Promise<Picture>
  /** A small JPEG of the picture, at most `side` pixels a side. */
  thumbnail(path: string, side: number): Promise<Uint8Array>
}

/** "2024:06:14 10:22:01", as cameras write it, to noon UTC of that day. */
export function takenDay(written: string): number | undefined {
  const m = /^(\d{4}):(\d{2}):(\d{2})/.exec(written)
  const day = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) / 1000 : Number.NaN
  // Cameras with no clock set write zeros or 1970.
  return day > 0 ? day : undefined
}

/** When a JPEG says it was taken: DateTimeOriginal (0x9003) in the Exif part of its header. */
export function jpegTaken(file: Uint8Array): number | undefined {
  const v = new DataView(file.buffer, file.byteOffset, file.length)
  try {
    if (v.getUint16(0) !== 0xffd8) return undefined
    for (let at = 2; v.getUint8(at) === 0xff; at += 2 + v.getUint16(at + 2)) {
      if (v.getUint8(at + 1) !== 0xe1 || v.getUint32(at + 4) !== 0x45786966) continue
      const tiff = at + 10
      const little = v.getUint16(tiff) === 0x4949
      /** The value of `tag` in the directory at `dir`, both counted from the TIFF header. */
      const entry = (dir: number, tag: number): number | undefined => {
        for (let i = 0, n = v.getUint16(tiff + dir, little); i < n; i++) {
          const e = tiff + dir + 2 + i * 12
          if (v.getUint16(e, little) === tag) return v.getUint32(e + 8, little)
        }
      }
      const exif = entry(v.getUint32(tiff + 4, little), 0x8769)
      const text = exif === undefined ? undefined : entry(exif, 0x9003)
      return text === undefined ? undefined : takenDay(new TextDecoder().decode(file.subarray(tiff + text, tiff + text + 19)))
    }
  } catch {
    // A header that ends early or points outside the file: no date.
  }
  return undefined
}

/**
 * Text read in a photo that is not there is mostly short and unsure. Apple Vision gives each line 0.3, 0.5 or 1. Over
 * 600 COCO photos it read 36 lines at 0.3, all but "立入禁止" and "ORIGINAL" junk ("83 86", "SiuUg", "Л] Л"); 68 at
 * 0.5, about two in five real ("B CFF FFS", "www.krajicek.net", "09.12.2013"); and 189 at 1, nearly all real. Every
 * line of 18 pictures of text, a photographed page and a photographed receipt was 1. PaddleOCR's lines arrive already
 * 0.8 or more (PICTURE_LINE_CONFIDENCE), so this floor leaves them be. Fewer than 3 letters or digits in what is left
 * ("2", "nu", "日") is a stray mark or a cut word. With both rules Vision kept text in 105 of the photos it had read
 * some in 117 of (102 with a floor on the mean of the lines instead, which kept the junk lines of 12 of them), PaddleOCR
 * in 131 of 208, and both kept all of it in the pictures of text.
 */
const PICTURE_LINE_FLOOR = 0.5
const PICTURE_MIN_CHARS = 3

/** The lines of a picture that are sure enough, or '' when what is left is too short to be real. */
export function pictureText(lines: { text: string; confidence: number }[]): string {
  const text = lines.filter((l) => l.confidence >= PICTURE_LINE_FLOOR).map((l) => l.text).join('\n')
  return (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= PICTURE_MIN_CHARS ? text : ''
}

/** Smaller files are icons and interface parts, not pictures anyone searches for. */
export const MIN_PICTURE_BYTES = 8 * 1024
export const MAX_PICTURE_BYTES = 100 * 1024 * 1024

/** What the model's own decoder reads. */
const PLAIN = ['jpg', 'jpeg', 'png', 'gif', 'bmp']
const SYSTEM = [...PLAIN, 'heic', 'heif', 'webp', 'tif', 'tiff', 'avif', 'psd', 'dng', 'cr2', 'cr3', 'nef', 'arw', 'raw']

/**
 * The model is given a picture of at most this many pixels a side, as a frame of a video is (video.ts). Its picture
 * encoder took a third of the time at 640 as at 1024 (M1 Pro GPU 187 against 570 ms a picture; 10 CPU cores 1.5 to
 * 2.0 against 4.5 to 5.2 s), and found as much: over 600 COCO photos made 1280 pixels a side and 18 pictures of text,
 * caption R@1 was 78.2 at 640 and 77.2 at 1024 (1,200 captions, about a point of noise), and the queries for the
 * pictures of text ranked them the same. Text is read from a larger copy (TEXT_SIDE), as small print is lost at 1024.
 */
const MODEL_SIDE = 640
const TEXT_SIDE = 3000

/** A picture is read in a fraction of a second: 0.8 s was the longest of 150 with eight read at once. */
const READ_MS = 5_000
class TimedOut extends Error {}

export class VisionPictures implements PictureReader {
  readonly exts = new Set(SYSTEM)
  constructor(private helperPath: string, private log: (line: string) => void = () => {}, private timeoutMs = READ_MS, private coldTimeoutMs = COLD_MS, private reading = textReading) {}

  async thumbnail(path: string, side: number): Promise<Uint8Array> {
    return (await this.read(path, { text: false, side })).image
  }

  /**
   * To read text the system first makes five models ready for its Neural Engine and keeps them (in
   * ~/Library/Caches/ocr-helper), and the helper waits for that: 60 to 130 s was seen on a busy machine, against the
   * fraction of a second a picture takes after. A helper stopped before the system is done leaves the work unfinished
   * and the next one starts it again, which is how pictures came to hold up an index for a minute each. So the
   * models are made ready before the first read of text and again after one that ran out of time, which is what
   * their having gone from where they are kept looks like (TextReading.timedOut). Where that cannot be done, the
   * first read is given the time it takes, and so is the next after several in a row. Otherwise one that runs out of
   * time is stopped early, as nothing else is read meanwhile, and the caller, told how many it has been, asks later:
   * the picture is then given the long time, as it may be the first to need one of the models (TextReading.again).
   */
  async read(path: string, opts: { text: boolean; side?: number; signal?: AbortSignal }): Promise<Picture> {
    if (opts.text) await this.reading.ready(this.helperPath, opts.signal, this.log)
    const allowed = opts.text && (!this.reading.warm || this.reading.timeouts >= TIMEOUTS_IN_A_ROW || this.reading.again.has(path)) ? this.coldTimeoutMs : this.timeoutMs
    try {
      const picture = await this.once(path, opts, allowed)
      this.reading.read(opts.text)
      if (opts.text) this.reading.again.delete(path)
      return picture
    } catch (err) {
      if (err instanceof TimedOut) {
        // Without its text a picture is read by other means, which have no models to wait for: it is only counted,
        // and this is the one line on it. With its text, the file is logged as not indexed, with the same words.
        if (!opts.text) this.log(`${err.message} (${this.reading.timeouts + 1} in a row): ${path}`)
        throw opts.text ? this.reading.failed(path, err.message) : this.reading.timedOut(err.message)
      }
      throw err
    }
  }

  private async once(path: string, opts: { text: boolean; side?: number; signal?: AbortSignal }, allowedMs: number): Promise<Picture> {
    opts.signal?.throwIfAborted()
    const proc = Bun.spawn([...helperCommand(this.helperPath), '--image', path, ...(opts.text ? [] : ['--no-text']), '--size', String(opts.side ?? MODEL_SIDE)], { stdout: 'pipe', stderr: 'pipe' })
    let killedFor: Error | null = null
    const kill = (why: Error) => {
      killedFor ??= why
      proc.kill('SIGKILL')
    }
    const onAbort = () => kill(new Error('picture reading aborted'))
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => kill(new TimedOut(`picture not read after ${allowedMs} ms`)), allowedMs)
    try {
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
      if (killedFor) throw killedFor
      // The helper leaves with 2 for a file it cannot read: one that is damaged, or not a picture under its name.
      if (code !== 0) throw code === 2 ? new Unreadable(err.trim()) : new Error(`ocr-helper exited ${code ?? proc.signalCode}: ${err.trim()}`)
      const r = JSON.parse(out) as { jpeg: string; lines: { text: string; confidence: number }[]; taken?: string }
      const taken = r.taken ? takenDay(r.taken) : undefined
      return { image: new Uint8Array(Buffer.from(r.jpeg, 'base64')), text: pictureText(r.lines), ...(taken ? { taken } : {}) }
    } finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
    }
  }
}

/** A photo's date is in its first block; a header longer than this is not looked through. */
const HEADER_BYTES = 256 * 1024
/** What ffmpeg reads, and turns upright. The static 6.1.1 takes one tile of a HEIC photo for the whole of it. */
const FFMPEG_STATIC = [...PLAIN, 'webp', 'tif', 'tiff', 'avif']
const FFMPEG = [...FFMPEG_STATIC, 'heic', 'heif']

let temp = 0

export class FfmpegPictures implements PictureReader {
  readonly exts: ReadonlySet<string>
  constructor(private ffmpeg: string, private ocr: OcrEngine | null, old = ffmpegIsStatic()) {
    this.exts = new Set(old ? FFMPEG_STATIC : FFMPEG)
  }

  /** The picture as a JPEG of at most `side` pixels a side. A file of several pictures (an animation) gives its first. */
  async thumbnail(path: string, side: number, signal?: AbortSignal): Promise<Uint8Array> {
    const scale = `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease`
    const parts: Uint8Array[] = []
    // In the sandbox a decoder that is not there yet would look like a picture it could not decode, which is
    // not asked for again.
    if (!existsSync(this.ffmpeg)) throw new Error('ffmpeg is not here yet')
    // A filter with no input named takes the picture whole. A HEIC photo is stored as tiles, which ffmpeg joins in a
    // filter of its own, and `-vf` cannot follow that one.
    try {
      for await (const part of decoded([...sandboxed(), this.ffmpeg, '-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe', '-i', path, '-frames:v', '1', '-filter_complex', scale, '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', '-'], signal)) parts.push(part)
    } catch (err) {
      // ffmpeg's last line is about its output, not about the file.
      throw err instanceof Unreadable ? new Unreadable('the picture could not be decoded') : err
    }
    if (!parts.length) throw new Unreadable('the file has no picture in it')
    return Buffer.concat(parts)
  }

  async read(path: string, opts: { text: boolean; signal?: AbortSignal }): Promise<Picture> {
    const image = await this.thumbnail(path, MODEL_SIDE, opts.signal)
    let text = ''
    if (opts.text && this.ocr) {
      // The OCR engine takes a picture for a document of one page, from a file.
      const large = join(tmpdir(), `trove-picture-${process.pid}-${temp++}.jpg`)
      writeFileSync(large, await this.thumbnail(path, TEXT_SIDE, opts.signal), { mode: 0o600 })
      try {
        const [page] = await this.ocr.ocrPdf(large, [1], { signal: opts.signal, picture: true })
        // The page is PaddleOCR's lines of 0.8 or more, joined.
        if (page) text = pictureText([page])
      } finally {
        rmSync(large, { force: true })
      }
    }
    const taken = /\.jpe?g$/i.test(path) ? jpegTaken(await Bun.file(path).slice(0, HEADER_BYTES).bytes()) : undefined
    return { image, text, ...(taken ? { taken } : {}) }
  }
}

/** `modelsDir`: where the fetched ffmpeg is kept. It may arrive after this is called; nothing is read before it has. */
export function defaultPictures(modelsDir?: string, log?: (line: string) => void): PictureReader {
  const helper = join(nativeDir(), 'ocr-helper')
  if (existsSync(helper)) return new VisionPictures(helper, log)
  const models = ocrModelDir()
  return new FfmpegPictures(ffmpegPath(modelsDir), models ? new XbergOcr(models) : null)
}
