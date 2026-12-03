// Text extraction: direct reads for text-like files, Xberg in a supervised child process for documents, and OCR for
// PDF pages without a text layer.
import type { Subprocess } from 'bun'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { addonEnv, COMPILED } from '../paths.ts'
import { type PageSpan, joinPages } from './chunk.ts'
import type { Classification } from './classify.ts'
import { decodeText } from './decode.ts'
import { inWrittenOrder } from './glyph-order.ts'
import { type OcrEngine, pageNeedsOcr } from './ocr.ts'
import { soundWindows, SPEECH_SECONDS, type AudioReader, type Piece } from './audio.ts'
import { videoFrames, type VideoReader } from './video.ts'
import type { PictureReader } from './picture.ts'
import type { XbergDoc, XbergRequest, XbergResponse } from './xberg-child.ts'

export interface Extracted {
  text: string
  /** Page spans into `text` when the format has pages (PDF pages, slides, sheets). */
  pages?: PageSpan[]
  /** Document title from metadata, when known. */
  title?: string
  ocrPages: number
  /** Pages without text that were left so because OCR is turned off. */
  ocrHeld?: number
  /** True when the text was cut at MAX_TEXT_CHARS. */
  truncated: boolean
  /** For a picture: the file as the model takes it. `text` is then what is written in it. */
  picture?: Uint8Array
  /** For a picture that says when it was taken: that day, as noon UTC in unix seconds. */
  taken?: number
  /** For a recording or a video: its sound from `from` seconds on, a window at a time. There is no text. */
  sound?: (from: number) => AsyncIterable<Piece>
  /** The same sound in the longer windows that are written down as text (SPEECH_SECONDS each). */
  speech?: (from: number) => AsyncIterable<Piece>
  /** For a video: its frames from `from` seconds on. */
  frames?: (from: number) => AsyncIterable<Piece>
}

/** Text kept per file (about 20 MB); the rest is dropped so one huge document cannot exhaust memory. */
export const MAX_TEXT_CHARS = 20_000_000

export interface ExtractOptions {
  /** Aborting kills the extractor child or the OCR helper working on this file; the call rejects. */
  signal?: AbortSignal
  /** Awaited before each OCR page, so a pause holds a long scan between pages. */
  beforePage?: () => Promise<void>
}

export interface Extractor {
  /** Null when the file is not text after all (binary content in a text-named file). */
  extract(absPath: string, c: Classification, opts?: ExtractOptions): Promise<Extracted | null>
  /** The picture formats this extractor reads. Absent: none. */
  readonly pictureExts?: ReadonlySet<string>
  /** The same for recordings and for videos. */
  readonly audioExts?: ReadonlySet<string>
  readonly videoExts?: ReadonlySet<string>
  close(): Promise<void>
}

/**
 * macOS sandbox for the extractor child: no network access, and no writing inside the home folder. Xberg links a
 * Hugging Face client and model download code; with this profile they cannot reach the network even if a code
 * path tried, and a parser taken over by a crafted file can neither send what it reads nor change the user's
 * files. It can still read them: reading files is its work. IPC with the daemon runs over an inherited socket
 * pair, which the profile does not affect.
 */
const SANDBOX_PROFILE = '(version 1)(allow default)(deny network*)(deny file-write* (subpath (param "HOME")))'
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const sandboxCommand = () => [SANDBOX_EXEC, '-D', `HOME=${realpathSync(homedir())}`, '-p', SANDBOX_PROFILE]

/** A file this build cannot read, however often it tries: it ran past the time or memory allowed. Not retried. */
export class Unreadable extends Error {}

/** Memory the extractor child may hold while reading one file. A PDF that needs more is one nobody waits for. */
const MAX_CHILD_BYTES = 4 * 1024 ** 3
const MEMORY_POLL_MS = 2000

/** Environment that keeps Xberg's model hub client offline (belt and braces under the sandbox). */
const OFFLINE_ENV = { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1' }

export interface ExtractorOptions {
  ocr?: OcrEngine | null
  pictures?: PictureReader | null
  audio?: AudioReader | null
  /** Videos need `audio` as well, for their soundtracks. */
  video?: VideoReader | null
  /** Asked for each document with pages to read: false leaves them unread and counts them in `ocrHeld`. Default: on. */
  ocrOn?: () => boolean
  /** Per-file limit for document extraction; the child is killed and restarted when it is exceeded. */
  timeoutMs?: number
  /** Text kept per file. Default MAX_TEXT_CHARS. */
  maxChars?: number
  /** Memory the child may hold; it is killed past that, as for the time limit. Default 4 GB. */
  maxMemoryBytes?: number
  /** How often the child's memory is read while it works. Default 2 s. */
  memoryPollMs?: number
}

export function createExtractor(opts: ExtractorOptions = {}): Extractor {
  const maxChars = opts.maxChars ?? MAX_TEXT_CHARS
  const xberg = new XbergProcess(opts.timeoutMs ?? 60_000, maxChars, opts.maxMemoryBytes ?? MAX_CHILD_BYTES, opts.memoryPollMs ?? MEMORY_POLL_MS)
  return {
    ...(opts.pictures ? { pictureExts: opts.pictures.exts } : {}),
    ...(opts.audio ? { audioExts: opts.audio.exts } : {}),
    ...(opts.video && opts.audio ? { videoExts: opts.video.exts } : {}),
    async extract(absPath, c, x = {}) {
      x.signal?.throwIfAborted()
      if (c.mode === 'text') return readText(absPath, maxChars)
      if (c.mode === 'picture' && opts.pictures) {
        const text = opts.ocrOn?.() !== false
        if (text) await x.beforePage?.()
        const p = await opts.pictures.read(absPath, { text, signal: x.signal })
        return { text: p.text.slice(0, maxChars), picture: p.image, ocrPages: p.text ? 1 : 0, ...(text ? {} : { ocrHeld: 1 }), ...(p.taken ? { taken: p.taken } : {}), truncated: false }
      }
      if (c.mode === 'audio' && opts.audio) {
        const audio = opts.audio
        return {
          text: '',
          ocrPages: 0,
          truncated: false,
          sound: (from) => soundWindows(audio, absPath, from, x.signal),
          speech: (from) => soundWindows(audio, absPath, from, x.signal, SPEECH_SECONDS, SPEECH_SECONDS),
        }
      }
      if (c.mode === 'video' && opts.video && opts.audio) {
        const { video, audio } = opts
        // A video the frames of which were read has no fault if its sound cannot be: most often it has none.
        const quiet = (seconds?: number) =>
          async function* (from: number) {
            try {
              yield* soundWindows(audio, absPath, from, x.signal, seconds, seconds)
            } catch (err) {
              if (!(err instanceof Unreadable)) throw err
            }
          }
        return {
          text: '',
          ocrPages: 0,
          truncated: false,
          frames: (from) => videoFrames(video, absPath, from, x.signal),
          sound: quiet(),
          speech: quiet(SPEECH_SECONDS),
        }
      }
      if (c.mode !== 'document') throw new Error(`not extractable: ${absPath}`)
      const doc = await xberg.extract(absPath, c.ext === 'html' || c.ext === 'htm' ? 'markdown' : 'plain', x.signal)
      if (c.kind === 'pdf') {
        doc.content = inWrittenOrder(doc.content)
        for (const p of doc.pages) p.text = inWrittenOrder(p.text)
      }
      let ocrPages = 0
      let ocrHeld: number | undefined
      if (c.kind === 'pdf' && opts.ocr) {
        const need = doc.pages.filter((p) => pageNeedsOcr(p.text)).map((p) => p.page)
        if (need.length && opts.ocrOn?.() === false) ocrHeld = need.length
        else if (need.length) {
          const ocr = await opts.ocr.ocrPdf(absPath, need, x)
          const byPage = new Map(ocr.map((p) => [p.page, p.text]))
          for (const p of doc.pages) {
            const t = byPage.get(p.page)
            if (t !== undefined) p.text = t
          }
          ocrPages = byPage.size
        }
      }
      const title = doc.title ?? undefined
      if (doc.pages.length === 0) return { text: doc.content, title, ocrPages, ocrHeld, truncated: doc.truncated }
      const joined = joinPages(doc.pages)
      // OCR text can push a document that fitted past the cap.
      const truncated = doc.truncated || joined.text.length > maxChars
      const text = joined.text.slice(0, maxChars)
      const pages = joined.pages.filter((p) => p.charStart < text.length).map((p) => ({ ...p, charEnd: Math.min(p.charEnd, text.length) }))
      return { text, pages, title, ocrPages, ocrHeld, truncated }
    },
    close: () => xberg.close(),
  }
}

/** The file's text in whatever encoding it was saved (decode.ts), or null when it is not text. */
async function readText(path: string, maxChars: number): Promise<Extracted | null> {
  const text = decodeText(await Bun.file(path).bytes())
  if (text === null) return null
  if (text.length >= DATA_CHECK_BYTES && path.toLowerCase().endsWith('.txt') && looksLikeData(text)) return null
  return { text: text.slice(0, maxChars), ocrPages: 0, truncated: text.length > maxChars }
}

/** Plain-text files at least this large are checked for being data rather than writing. */
const DATA_CHECK_BYTES = 128 * 1024

/**
 * True for a text file that is a list or a dump (a tokenizer vocabulary, a Unicode table, a file listing, a
 * device log) rather than something written to be read: fewer than a fifth of its lines read like a sentence,
 * meaning five or more words, most of them plain words. Such a file holds nearly every word somewhere and
 * turns up for any search, so it is listed by name only. Judged on the first 64 KB.
 */
export function looksLikeData(text: string): boolean {
  const lines = text.slice(0, 65_536).split('\n').filter((l) => l.trim())
  if (lines.length < 20) return false
  let prose = 0
  for (const line of lines) {
    const tokens = line.trim().split(/\s+/)
    // Names in capitals ("LATIN CAPITAL LETTER A") fill tables, not sentences.
    const words = tokens.filter((t) => /^\p{L}+[.,;:!?'"]*$/u.test(t) && (t.length === 1 || t !== t.toUpperCase() || t === t.toLowerCase()))
    if (tokens.length >= 5 && words.length >= 0.6 * tokens.length) prose++
  }
  return prose < 0.2 * lines.length
}

type Pending = { resolve(d: XbergDoc): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }

/** One long-lived Xberg child, started lazily and restarted after a crash or a timeout. */
/** Memory a process holds, in kilobytes; 0 when it cannot be read. */
function residentKb(pid: number): number {
  if (process.platform !== 'win32') return Number(Bun.spawnSync(['ps', '-o', 'rss=', '-p', String(pid)]).stdout.toString().trim()) || 0
  // "trove.exe","1234","Console","1","123,456 K": the last field, in the separators of the system's language.
  const row = Bun.spawnSync(['tasklist', '/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }).stdout.toString()
  return Number(/"([^"]*)"\s*$/.exec(row)?.[1]?.replace(/\D/g, '')) || 0
}

class XbergProcess {
  private proc: Subprocess | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()

  private watch: ReturnType<typeof setInterval> | null = null

  constructor(
    private timeoutMs: number,
    private maxChars: number,
    private maxMemoryBytes: number,
    private memoryPollMs: number,
  ) {}

  /** Kills the child for what one file did to it. That file is not tried again; any other in flight is. */
  private overLimit(proc: Subprocess, why: string): void {
    if (this.proc !== proc) return
    const [only] = this.pending.size === 1 ? [...this.pending] : []
    if (only) {
      this.pending.delete(only[0])
      clearTimeout(only[1].timer)
      only[1].reject(new Unreadable(why))
    }
    this.fail(proc, new Error(why))
    proc.kill('SIGKILL')
  }

  extract(path: string, format: XbergRequest['format'], signal?: AbortSignal): Promise<XbergDoc> {
    const proc = this.ensure()
    const id = this.nextId++
    return new Promise<XbergDoc>((resolve, reject) => {
      // A stuck native call cannot be cancelled: the child is killed.
      const timer = setTimeout(() => this.overLimit(proc, `extraction timed out after ${this.timeoutMs} ms`), this.timeoutMs)
      // Stopping the daemon must not wait for a long document: kill the child, the next call starts a fresh one.
      const onAbort = () => {
        this.fail(proc, new Error('extraction aborted'))
        proc.kill('SIGKILL')
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const done = () => signal?.removeEventListener('abort', onAbort)
      this.pending.set(id, {
        resolve: (d) => (done(), resolve(d)),
        reject: (e) => (done(), reject(e)),
        timer,
      })
      const req: XbergRequest = { id, path, format, timeoutSecs: Math.ceil(this.timeoutMs / 1000), maxChars: this.maxChars }
      proc.send(req)
    })
  }

  async close(): Promise<void> {
    if (this.watch) clearInterval(this.watch)
    this.watch = null
    const proc = this.proc
    if (!proc) return
    this.fail(proc, new Error('extractor closed'))
    proc.kill()
    await proc.exited
  }

  private ensure(): Subprocess {
    if (this.proc) return this.proc
    // A compiled binary has no xberg-child.ts on disk: it runs itself again, and its entry point
    // (packages/cli/src/compiled.ts) starts the child when TROVE_EXTRACTOR_CHILD is set.
    const compiled = COMPILED
    const cmd = compiled ? [process.execPath] : [process.execPath, join(import.meta.dir, 'xberg-child.ts')]
    const sandbox = process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? sandboxCommand() : []
    const proc: Subprocess = Bun.spawn([...sandbox, ...cmd], {
      env: { ...process.env, ...OFFLINE_ENV, ...addonEnv(), ...(compiled ? { TROVE_EXTRACTOR_CHILD: '1' } : {}) },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'inherit',
      windowsHide: true,
      serialization: 'json',
      ipc: (m: XbergResponse) => {
        const p = this.pending.get(m.id)
        if (!p) return
        this.pending.delete(m.id)
        clearTimeout(p.timer)
        if (m.ok) p.resolve(m.doc)
        else p.reject(new Error(m.error))
      },
    })
    proc.unref()
    proc.exited.then((code) => this.fail(proc, new Error(`extractor process exited (${code ?? proc.signalCode})`)))
    this.proc = proc
    // A file that makes the parser eat memory is stopped before the machine starts swapping.
    this.watch ??= setInterval(() => {
      const child = this.proc
      if (!child || !this.pending.size) return
      const kb = residentKb(child.pid)
      if (kb * 1024 > this.maxMemoryBytes) this.overLimit(child, `extraction used more than ${Math.round(this.maxMemoryBytes / 1024 ** 2)} MB of memory`)
    }, this.memoryPollMs)
    this.watch.unref?.()
    return proc
  }

  /** Rejects everything in flight on `proc` and forgets it, so the next call starts a fresh child. */
  private fail(proc: Subprocess, err: Error): void {
    if (this.proc !== proc) return
    this.proc = null
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }
}
