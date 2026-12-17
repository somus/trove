// A page of a PDF as a picture, for the panel to show in place of the file's icon.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { nativeDir } from '../paths.ts'
import { Unreadable } from './extractor.ts'
import { helperCommand } from './sandbox.ts'

export interface PageReader {
  /** A JPEG of that page (the first is 1) as it looks, at most `side` pixels a side. */
  page(path: string, page: number, side: number): Promise<Uint8Array>
}

/** A page is drawn in a fraction of a second; one that takes longer than this keeps its icon. */
const DRAW_MS = 5_000

async function drawn(command: string[]): Promise<Uint8Array> {
  const proc = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  let late = false
  const timer = setTimeout(() => {
    late = true
    proc.kill('SIGKILL')
  }, DRAW_MS)
  try {
    const [out, code] = await Promise.all([new Response(proc.stdout).bytes(), proc.exited])
    if (late) throw new Error(`page not drawn after ${DRAW_MS} ms`)
    // A file that is damaged or locked, or that has no such page.
    if (code !== 0 || !out.length) throw new Unreadable('the page could not be drawn')
    return out
  } finally {
    clearTimeout(timer)
  }
}

/** What draws pages here: the system's own on macOS, Poppler where it is installed, and nothing otherwise. */
export function defaultPages(): PageReader | null {
  const helper = join(nativeDir(), 'ocr-helper')
  if (existsSync(helper)) return { page: (path, page, side) => drawn([...helperCommand(helper), '--page-image', path, '--page', String(page), '--size', String(side)]) }
  const poppler = Bun.which('pdftoppm')
  if (poppler) return { page: (path, page, side) => drawn([poppler, '-f', String(page), '-l', String(page), '-scale-to', String(side), '-jpeg', '-singlefile', path]) }
  return null
}
