// OCR behind a small platform interface. macOS: Apple Vision via the native ocr-helper. Elsewhere: PaddleOCR through
// Xberg (ocr-xberg.ts), when its models are there.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { nativeDir } from '../paths.ts'
import { ocrModelDir, XbergOcr } from './ocr-xberg.ts'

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

/** What a page is given while the system may be making its models ready: see VisionPictures.read (picture.ts). */
const PAGE_MS_COLD = 300_000

export class VisionOcr implements OcrEngine {
  readonly name = 'apple-vision'
  /** A page has been read since this began, or since one ran out of time, so the system has its models ready. */
  private warm = false
  constructor(private helperPath: string, private timeoutMsPerPage = 60_000, private coldTimeoutMsPerPage = PAGE_MS_COLD) {}

  async ocrPdf(path: string, pages: number[], opts: OcrOptions = {}): Promise<OcrPage[]> {
    opts.signal?.throwIfAborted()
    const ranges = toRanges(pages)
    const args = [this.helperPath, path, '--step', '--pages', ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',')]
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
        // the helper is stopped before it is done. So the first page is given longer, and so is the first after a page
        // ran out of time, which is what the models having gone from where they are kept looks like.
        const allowed = this.warm ? this.timeoutMsPerPage : this.coldTimeoutMsPerPage
        const timer = setTimeout(() => {
          this.warm = false
          kill(new Error(`ocr-helper timed out after ${allowed} ms on one page`))
        }, allowed)
        const line = await lines.next()
        clearTimeout(timer)
        if (killedFor) throw killedFor
        if (!line.done) this.warm = true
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

async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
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
