// OCR behind a small platform interface. macOS: Apple Vision via the native ocr-helper. Elsewhere: PaddleOCR through
// Xberg (ocr-xberg.ts), when its models are there.
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { nativeDir } from '../paths.ts'
import { Unreadable } from './extractor.ts'
import { ocrModelDir, XbergOcr } from './ocr-xberg.ts'
import { helperCommand } from './sandbox.ts'

export interface OcrPage {
  page: number
  text: string
  confidence: number
}

export interface OcrOptions {
  languages?: string[]
  /** Aborting kills the OCR process; the call rejects. */
  signal?: AbortSignal
  /** Awaited before each page, so a pause holds the work between pages. */
  beforePage?: () => Promise<void>
  /** The file is a picture, not a scanned page: a line needs more confidence to be kept (see ocr-child.ts). */
  picture?: boolean
}

/**
 * PaddleOCR reads letters into ordinary photos: a lone "人" over a whole face, "38" in a patch of grass. A line of a
 * picture is kept when it is at least this sure. Over 18 pictures of text and a photographed page every line scored
 * 0.95 or more; 600 COCO photos had 208 with a line of 0.5 or more and 149 with one of 0.8 or more, the rest mostly
 * single garbled words and characters. Scanned pages keep the library's own 0.5.
 */
export const PICTURE_LINE_CONFIDENCE = 0.8

export interface OcrEngine {
  readonly name: string
  /** OCR the given 1-based pages of a PDF. */
  ocrPdf(path: string, pages: number[], opts?: OcrOptions): Promise<OcrPage[]>
}

/**
 * A page "has no text layer" when its native text has fewer than MIN_PAGE_CHARS non-whitespace characters, or when
 * more than 30% of them are U+FFFD, private-use or control characters (what broken font encodings produce). A
 * scanner's stamp or a lone "Page 3" footer stays under the threshold; real text pages are far above it.
 */
const MIN_PAGE_CHARS = 32
const JUNK = /[�-\u0000-\u0008\u000E-\u001F]/g

export function pageNeedsOcr(nativeText: string): boolean {
  const visible = nativeText.replace(/\s+/g, '')
  if (visible.length < MIN_PAGE_CHARS) return true
  const junk = visible.match(JUNK)?.length ?? 0
  return junk / visible.length > 0.3
}

/** Collapses page numbers into contiguous ranges for the helper's --pages flag. */
function toRanges(pages: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const p of [...pages].sort((a, b) => a - b)) {
    const last = out[out.length - 1]
    if (last && p === last[1] + 1) last[1] = p
    else out.push([p, p])
  }
  return out
}

/** After this many in a row ran out of time it is not the files: see VisionPictures.read (picture.ts). */
export const TIMEOUTS_IN_A_ROW = 5
/** What a read is given while the system may be making its models ready: see VisionPictures.read (picture.ts). */
export const COLD_MS = 300_000

/** Text was not read in the time allowed. It says nothing of the file: it is read at once when asked again. */
export class TextTimeout extends Error {
  /** How many reads in a row have ended this way, this one among them. */
  constructor(message: string, readonly inARow: number) {
    super(message)
  }
}

/** The helper's exit when the system itself could not read text: see `--warm` in native/ocr-helper/main.swift. */
const MODELS_FAILED = 3

/** How long the system is given to make all its models ready ahead of the first file: two minutes was seen on a quiet machine. */
const WARM_MS = 600_000

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** How the system's reading of text has gone of late. Pictures and scanned pages are read by the same models, so they share one. */
export class TextReading {
  /** `cachesDir`: where the system keeps what each program has had made ready, in a folder named for the program. */
  constructor(private warmMs = WARM_MS, private cachesDir = join(homedir(), 'Library', 'Caches')) {}
  /** Reads in a row that ran out of time. */
  timeouts = 0
  /** Text has been read since this began, so the system has had its models ready. */
  warm = false
  /**
   * Files whose reading ran out of the short time, to be given the long one when asked again. The system makes a
   * model ready when the first file that needs it comes, not all at the start: among 208 pages of 41 PDFs three took
   * 8, 31 and 40 s for that and half a second when asked again. Stopped early each time, such a file would never be
   * read, and the files around it being read keeps the count of those in a row from saying so.
   */
  again = new Set<string>()
  /**
   * What to throw for `path` having run out of `allowed` ms: it is asked again with the long time, and when that
   * was not enough either it is the file, which is not tried again, unless nothing at all is being read.
   */
  failed(path: string, message: string): Error {
    const timeout = this.timedOut(message)
    if (!this.again.has(path)) return this.again.add(path), timeout
    if (timeout.inARow >= TIMEOUTS_IN_A_ROW) return timeout
    this.again.delete(path)
    return new Unreadable(message)
  }
  read(text: boolean): void {
    this.timeouts = 0
    if (text) this.warm = true
  }
  timedOut(message: string): TextTimeout {
    // It may be the models having gone from where they are kept, which the system sees to every few hours: they are
    // made ready again before the next read, which takes a fraction of a second when they were there after all.
    // Waiting for several in a row to run out of time stopped a helper part way through that work each time.
    this.timeouts++
    this.warming = null
    return new TextTimeout(message, this.timeouts)
  }
  private warming: Promise<void> | null = null
  /**
   * Has the system make its models ready before the first text is read, once for all the readers. It makes each
   * when the first text that needs it comes: on an M1 Pro a minute for the three that English needs and half a
   * minute each for the one Devanagari needs and the one Arabic does, after which a read takes under a second. Left
   * to the files, the first to need each ran out of its time and, stopped, lost the work: 28 pictures did in the
   * first twenty minutes of one index. Where this fails the first read is given the long time, as before.
   */
  ready(helperPath: string, signal?: AbortSignal, log: (line: string) => void = () => {}): Promise<void> {
    this.warming ??= this.warmUp(helperPath, log)
    if (!signal) return this.warming
    const { promise, reject } = Promise.withResolvers<void>()
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    return Promise.race([this.warming, promise]).finally(() => signal.removeEventListener('abort', onAbort))
  }
  /**
   * Where the system keeps the models it made ready for the helper. What is kept can stop being usable: on one Mac
   * every read took a minute, each making the models anew, and making them ready ahead failed with the system's
   * error 13 for a day, until the folder was gone and made again. It is safe to remove: the system fills it again,
   * a minute or more of work, so it is removed once, and only for that failure. A helper that fails another way (one
   * built before `--warm`) had every slow read remove the models, which made the next read slow.
   */
  private removed = false
  private kept(helperPath: string): string {
    return join(this.cachesDir, basename(helperPath), 'com.apple.e5rt.e5bundlecache')
  }
  /**
   * Removes what helpers stopped part way left where the models are kept: a folder each, named for the process,
   * which the system never removes. 27 of them, 80 MB, were there after a day of reads that ran out of time.
   */
  private sweep(helperPath: string): void {
    const kept = this.kept(helperPath)
    if (!existsSync(kept)) return
    for (const rel of readdirSync(kept, { recursive: true }) as string[]) {
      const pid = /\.tmp\.(\d+)_\d+\.bundle$/.exec(rel)?.[1]
      if (pid && !alive(Number(pid))) rmSync(join(kept, rel), { recursive: true, force: true })
    }
  }
  private async warmUp(helperPath: string, log: (line: string) => void): Promise<void> {
    const started = Date.now()
    this.sweep(helperPath)
    const proc = Bun.spawn([...helperCommand(helperPath, this.cachesDir), '--warm'], { stdin: 'ignore', stdout: 'ignore', stderr: 'pipe' })
    const timer = setTimeout(() => proc.kill('SIGKILL'), this.warmMs)
    const [code, said] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
    clearTimeout(timer)
    if (code !== 0) {
      // What the helper said is the system's own error, the only word there is on why.
      const why = said.trim().split('\n').at(-1) || (proc.signalCode ? `stopped after ${Math.round((Date.now() - started) / 1000)} s` : `exit ${code}`)
      log(`the system's models for reading text were not made ready ahead of the first file: ${why}`)
      if (this.removed || code !== MODELS_FAILED || !existsSync(this.kept(helperPath))) return
      this.removed = true
      rmSync(this.kept(helperPath), { recursive: true, force: true })
      log('what the system had kept of those models is removed, and they are made ready once more')
      return this.warmUp(helperPath, log)
    }
    this.warm = true
    this.timeouts = 0
    const s = Math.round((Date.now() - started) / 1000)
    if (s >= 5) log(`the system made its models for reading text ready in ${s} s`)
  }
}

/** What the readers of one process share. */
export const textReading = new TextReading()

/** A page is read in half a second: 4.2 s was the longest of 208 pages of 41 PDFs, but for those the system made a model ready for. */
const PAGE_MS = 20_000

export class VisionOcr implements OcrEngine {
  readonly name = 'apple-vision'
  constructor(private helperPath: string, private timeoutMsPerPage = PAGE_MS, private coldTimeoutMsPerPage = COLD_MS, private reading = textReading) {}

  async ocrPdf(path: string, pages: number[], opts: OcrOptions = {}): Promise<OcrPage[]> {
    opts.signal?.throwIfAborted()
    await this.reading.ready(this.helperPath, opts.signal)
    const ranges = toRanges(pages)
    const args = [...helperCommand(this.helperPath), path, '--step', '--pages', ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',')]
    if (opts.languages?.length) args.push('--lang', opts.languages.join(','))
    // --step: the helper OCRs one page per line written to its stdin and prints it as one JSON line.
    const proc = Bun.spawn(args, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    let killedFor: Error | null = null
    const kill = (why: Error) => {
      killedFor ??= why
      proc.kill('SIGKILL')
    }
    const onAbort = () => kill(new Error('OCR aborted'))
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    const stderr = new Response(proc.stderr).text()
    const lines = readLines(proc.stdout)
    const out: OcrPage[] = []
    try {
      const count = ranges.reduce((n, [a, b]) => n + b - a + 1, 0)
      for (let i = 0; i < count; i++) {
        await opts.beforePage?.()
        if (killedFor) throw killedFor
        proc.stdin.write('\n')
        await proc.stdin.flush()
        // The system makes its models ready on the first request, which takes a minute or two, and starts again when
        // the helper is stopped before it is done. So the first page is given longer, and so is the first after a read
        // ran out of time, which is what the models having gone from where they are kept looks like, and so is a file
        // asked for again after it ran out of time (TextReading.again).
        const allowed = this.reading.warm && this.reading.timeouts === 0 && !this.reading.again.has(path) ? this.timeoutMsPerPage : this.coldTimeoutMsPerPage
        const timer = setTimeout(() => kill(this.reading.failed(path, `ocr-helper timed out after ${allowed} ms on one page`)), allowed)
        const line = await lines.next()
        clearTimeout(timer)
        if (killedFor) throw killedFor
        if (!line.done) this.reading.read(true)
        if (line.done) {
          // Pages past the end of the document are skipped by the helper, which then exits normally.
          const code = await proc.exited
          if (code === 0) break
          throw new Error(`ocr-helper exited ${code ?? proc.signalCode}: ${(await stderr).trim()}`)
        }
        const p = JSON.parse(line.value) as OcrPage & { error?: string }
        if (p.error) throw new Error(`ocr-helper page ${p.page}: ${p.error}`)
        out.push({ page: p.page, text: p.text, confidence: p.confidence })
      }
      this.reading.again.delete(path)
      return out
    } finally {
      opts.signal?.removeEventListener('abort', onAbort)
      proc.stdin.end()
      if (proc.exitCode === null && proc.signalCode === null) {
        const exited = proc.exited
        // stdin EOF ends the helper; a page still running is not worth waiting for.
        const t = setTimeout(() => proc.kill('SIGKILL'), 1000)
        await exited
        clearTimeout(t)
      }
    }
  }
}

export async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buf = ''
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line) yield line
    }
  }
}

/** Vision OCR when the helper is built, PaddleOCR when its models are there, else null (scanned pages then stay without text). */
export function defaultOcr(): OcrEngine | null {
  const helper = join(nativeDir(), 'ocr-helper')
  if (existsSync(helper)) return new VisionOcr(helper)
  const models = ocrModelDir()
  return models ? new XbergOcr(models) : null
}
