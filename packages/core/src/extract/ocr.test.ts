import { expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Unreadable } from './extractor.ts'
import { TextReading, TextTimeout, VisionOcr } from './ocr.ts'

test.skipIf(process.platform === 'win32')('the first page, the first after one ran out of time, and a file asked for again are given longer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trove-ocr-'))
  try {
    // A stand-in that answers each page at once, or after 0.4 s while `slow` is there, and cannot make the models ready beforehand.
    const helper = join(dir, 'ocr-helper')
    const page = JSON.stringify({ page: 1, text: 'read at last', confidence: 1 })
    writeFileSync(helper, `#!/bin/sh\n[ "$1" = --warm ] && exit 1\nwhile read -r _; do if [ -e "${dir}/slow" ]; then sleep 0.4; fi; echo '${page}'; done\n`)
    chmodSync(helper, 0o755)
    const reader = (cold: number) => {
      const ocr = new VisionOcr(helper, 100, cold, new TextReading(undefined, join(dir, 'caches')))
      return (path: string) => ocr.ocrPdf(path, [1]).then((pages) => pages[0]!.text, (err: unknown) => err)
    }
    const read = reader(5000)
    writeFileSync(join(dir, 'slow'), '')
    expect(await read('first.pdf')).toBe('read at last')
    expect(await read('scan.pdf')).toMatchObject({ message: 'ocr-helper timed out after 100 ms on one page', inARow: 1 })
    expect(await read('other.pdf')).toBe('read at last')
    rmSync(join(dir, 'slow'))
    expect(await read('third.pdf')).toBe('read at last')
    // Asked again, one that ran out of time is given longer, whatever was read since.
    writeFileSync(join(dir, 'slow'), '')
    expect(await read('scan.pdf')).toBe('read at last')

    // One the longer time is not enough for either is not tried again.
    const short = reader(200)
    rmSync(join(dir, 'slow'))
    expect(await short('first.pdf')).toBe('read at last')
    writeFileSync(join(dir, 'slow'), '')
    expect(await short('stuck.pdf')).toBeInstanceOf(TextTimeout)
    expect(await short('other.pdf')).toBeInstanceOf(TextTimeout)
    expect(await short('stuck.pdf')).toBeInstanceOf(Unreadable)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
