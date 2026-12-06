import { expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TextReading, VisionOcr } from './ocr.ts'

test.skipIf(process.platform === 'win32')('the first page, and the first after one ran out of time, are given longer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trove-ocr-'))
  try {
    // A stand-in that answers each page at once, or after 0.4 s while `slow` is there.
    const helper = join(dir, 'ocr-helper')
    const page = JSON.stringify({ page: 1, text: 'read at last', confidence: 1 })
    writeFileSync(helper, `#!/bin/sh\nwhile read -r _; do if [ -e "${dir}/slow" ]; then sleep 0.4; fi; echo '${page}'; done\n`)
    chmodSync(helper, 0o755)
    const ocr = new VisionOcr(helper, 100, 5000, new TextReading())
    const read = () => ocr.ocrPdf('scan.pdf', [1]).then((pages) => pages[0]!.text, (err: Error) => err.message)
    writeFileSync(join(dir, 'slow'), '')
    expect(await read()).toBe('read at last')
    expect(await read()).toBe('ocr-helper timed out after 100 ms on one page')
    expect(await read()).toBe('read at last')
    rmSync(join(dir, 'slow'))
    expect(await read()).toBe('read at last')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
