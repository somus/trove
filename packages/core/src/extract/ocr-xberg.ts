// OCR where there is no Apple Vision: PaddleOCR through Xberg, in a child process of its own for each document.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { addonEnv, COMPILED, nativeDir } from '../paths.ts'
import type { OcrChildRequest, OcrChildResponse } from './ocr-child.ts'
import { type OcrEngine, type OcrOptions, type OcrPage, readLines } from './ocr.ts'

/** Where the PaddleOCR models are: TROVE_OCR_MODELS, or ocr-models/ among the native files of a build. Null without them. */
export function ocrModelDir(): string | null {
  const dir = process.env.TROVE_OCR_MODELS ?? join(nativeDir(), 'ocr-models')
  return existsSync(dir) ? dir : null
}

export class XbergOcr implements OcrEngine {
  readonly name = 'paddleocr'
  /** A page takes about a second; this allows for a slow machine and the loading of the models. */
  constructor(private modelDir: string, private timeoutMs = { base: 120_000, perPage: 20_000 }) {}

  async ocrPdf(path: string, pages: number[], opts: OcrOptions = {}): Promise<OcrPage[]> {
    opts.signal?.throwIfAborted()
    // The document is read in one go: the pause is held before it, not between its pages.
    await opts.beforePage?.()
    opts.signal?.throwIfAborted()
    const timeoutMs = this.timeoutMs.base + this.timeoutMs.perPage * pages.length
    // A compiled binary has no ocr-child.ts on disk: it runs itself again (see packages/cli/src/compiled.ts).
    const cmd = COMPILED ? [process.execPath] : [process.execPath, join(import.meta.dir, 'ocr-child.ts')]
    const { promise, resolve, reject } = Promise.withResolvers<OcrPage[]>()
    const proc = Bun.spawn(cmd, {
      env: {
        ...process.env,
        // The models are on disk and nothing is fetched. glibc otherwise keeps an arena of freed memory for every
        // thread: two arenas held a 210-page scan under 900 MB where the default held 2.2 GB.
        HF_HUB_OFFLINE: '1',
        HF_HUB_DISABLE_TELEMETRY: '1',
        DO_NOT_TRACK: '1',
        MALLOC_ARENA_MAX: '2',
        ...addonEnv(),
        ...(COMPILED ? { TROVE_OCR_CHILD: '1' } : {}),
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
      windowsHide: true,
      serialization: 'json',
      ipc: (m: OcrChildResponse) => (m.ok ? resolve(m.pages) : reject(new Error(`OCR failed: ${m.error}`))),
    })
    // What the child and the libraries in it say goes to the daemon's log with its time, as the engine's own lines do.
    void (async () => {
      for await (const line of readLines(proc.stderr)) console.error(`[trove] ${new Date().toISOString()} ocr: ${line}`)
    })().catch(() => {})
    const stop = (why: Error) => {
      reject(why)
      proc.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop(new Error(`OCR timed out after ${timeoutMs} ms on ${pages.length} pages`)), timeoutMs)
    const onAbort = () => stop(new Error('OCR aborted'))
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    proc.exited.then((code) => reject(new Error(`OCR process exited (${code ?? proc.signalCode})`)))
    try {
      const req: OcrChildRequest = { path, pages, modelDir: this.modelDir, timeoutSecs: Math.ceil(timeoutMs / 1000), picture: opts.picture ?? false }
      proc.send(req)
      return await promise
    } finally {
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      proc.kill()
      await proc.exited
    }
  }
}
