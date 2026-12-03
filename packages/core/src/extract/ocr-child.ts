// OCR child process: PaddleOCR through Xberg on one PDF, from model files on disk, in the script each page is in. Spawned by XbergOcr (ocr-xberg.ts)
// for one document and gone after it, so the memory the models take goes back to the system.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ExtractInputKind, extract, setOrtSessionOptions } from '@xberg-io/xberg'
import { type OcrPage, PICTURE_LINE_CONFIDENCE } from './ocr.ts'
import { type LineBox, readingOrder } from './reading-order.ts'

export interface OcrChildRequest {
  path: string
  /** 1-based pages to read. */
  pages: number[]
  /** A Hugging Face hub cache holding the PaddleOCR models. */
  modelDir: string
  timeoutSecs: number
  /** The file is a picture: its lines are kept from PICTURE_LINE_CONFIDENCE up. */
  picture: boolean
}

export type OcrChildResponse = { ok: true; pages: OcrPage[] } | { ok: false; error: string }

interface Line {
  text?: string
  pageNumber?: number
  confidence?: { recognition?: number }
  geometry?: { type: 'rectangle'; left: number; top: number; width: number; height: number } | { type: 'quadrilateral'; points: { x: number; y: number }[] }
}

/** The lines of one page as text in reading order. Boxes are in pixels of a page whose size is not given. */
function pageText(lines: Line[]): string {
  const boxes = lines.map((l): LineBox => {
    const g = l.geometry!
    const xs = g.type === 'rectangle' ? [g.left, g.left + g.width] : g.points.map((p) => p.x)
    const ys = g.type === 'rectangle' ? [g.top, g.top + g.height] : g.points.map((p) => p.y)
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
  })
  // The margins are taken to be alike on both sides: the page is as wide as its text plus the left margin again.
  const width = Math.max(...boxes.map((b) => b.x1)) + Math.min(...boxes.map((b) => b.x0)) || 1
  const height = Math.max(...boxes.map((b) => b.y1)) + Math.min(...boxes.map((b) => b.y0)) || 1
  const order = readingOrder(boxes.map((b) => ({ x0: b.x0 / width, x1: b.x1 / width, y0: b.y0 / height, y1: b.y1 / height })))
  return order.map((i) => lines[i]!.text ?? '').join('\n')
}

// The arena of ONNX Runtime keeps what it has freed, and its threads past two bought no speed here.
setOrtSessionOptions({ cpuArena: false, maxThreads: 2 })

/** The first model reads Latin, Chinese, Japanese and Korean. The others read one script each, and Latin with it. */
const SCRIPTS = [
  { language: 'hi', model: 'devanagari' },
  { language: 'tam', model: 'tamil' },
]
/** A line under this is left out of the text, as the library itself does when not told otherwise. */
const KEEP = 0.5
/** The wrong model for a script gives its lines about 0.55 to 0.6, the right one 0.95 and more. */
const SURE = 0.7

const confidence = (l: Line) => l.confidence?.recognition ?? 0
const kept = (lines: Line[]) => lines.filter((l) => confidence(l) >= KEEP)
/** How much a reading of a page got out of it: the wrong model loses most of the text and is unsure of the rest. */
const score = (lines: Line[]) => kept(lines).reduce((n, l) => n + (l.text?.length ?? 0) * confidence(l), 0)
/**
 * A third of the lines unsure: a page of prose in another script, not a stray word of it. Real scans in English had
 * at most a sixth of their lines unsure, and Hindi ones read by the first model mostly two thirds.
 */
const doubtful = (lines: Line[]) => lines.filter((l) => confidence(l) < SURE).length * 3 >= Math.max(lines.length, 1)
/**
 * The wrong model can also find next to nothing on a full page, which then looks like a blank one. In a short document
 * such a page is worth a second reading; a long one has blank pages enough to make every scan take three times as long.
 */
const SPARSE_LINES = 3
const SHORT_DOCUMENT = 20

/** Every line found on every page that has no text of its own, by page, the unsure ones as well. */
async function read(req: OcrChildRequest, language: string): Promise<Map<number, Line[]>> {
  const r = await extract(
    { kind: ExtractInputKind.Uri, uri: req.path },
    {
      outputFormat: 'plain',
      pages: { extractPages: true },
      // Pages with no text at all are read as well, listed or not: the library decides that by itself.
      forceOcrPages: req.pages,
      useCache: false,
      enableQualityProcessing: false,
      extractionTimeoutSecs: req.timeoutSecs,
      ocr: {
        backend: 'paddleocr',
        language: [language],
        paddleOcrSettings: { cacheDir: req.modelDir, recBatchNum: 2, dropScore: 0.1 },
        elementConfig: { includeElements: true },
      },
    },
  )
  const d = r.results?.[0]
  if (!d) throw new Error(r.errors?.[0] ? JSON.stringify(r.errors[0]) : 'no result')
  const byPage = new Map<number, Line[]>()
  for (const e of (d.ocrElements ?? []) as Line[]) {
    if (!e.geometry || e.pageNumber === undefined) continue
    byPage.set(e.pageNumber, [...(byPage.get(e.pageNumber) ?? []), e])
  }
  return byPage
}

process.on('message', async (req: OcrChildRequest) => {
  const send = (m: OcrChildResponse) => process.send!(m)
  try {
    const best = await read(req, 'en')
    const snapshots = join(req.modelDir, 'models--xberg-io--paddleocr-onnx-models', 'snapshots')
    for (const s of SCRIPTS) {
      // The whole document is read again, so only when a page asks for it: a clean scan in English is read once.
      const short = req.pages.length <= SHORT_DOCUMENT
      if (!req.pages.some((p) => (best.has(p) ? doubtful(best.get(p)!) : false) || (short && (best.get(p)?.length ?? 0) < SPARSE_LINES))) break
      if (!readdirSync(snapshots).some((rev) => existsSync(join(snapshots, rev, 'rec', s.model, 'model.onnx')))) continue
      for (const [page, lines] of await read(req, s.language)) {
        if (score(lines) > score(best.get(page) ?? [])) best.set(page, lines)
      }
    }
    const pages: OcrPage[] = []
    for (const page of req.pages) {
      const lines = kept(best.get(page) ?? []).filter((l) => !req.picture || confidence(l) >= PICTURE_LINE_CONFIDENCE)
      if (!lines.length) continue
      pages.push({ page, text: pageText(lines), confidence: lines.reduce((n, l) => n + confidence(l), 0) / lines.length })
    }
    send({ ok: true, pages })
  } catch (e) {
    send({ ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

process.on('disconnect', () => process.exit(0))
