import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    writeFileSync(helper, `#!/bin/sh\n[ "$1" = --warm ] && exit 1\nwhile read -r _; do if [ -e "${dir}/slow" ]; then sleep 0.4 >/dev/null 2>&1; fi; echo '${page}'; done\n`)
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

test.skipIf(process.platform === 'win32')('the models the system kept are removed once, and only when it is the system that could not read text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trove-ocr-'))
  try {
    // A stand-in that counts its runs and exits with what `code` holds.
    const helper = join(dir, 'ocr-helper')
    writeFileSync(helper, `#!/bin/sh\necho run >> "${dir}/runs"\necho 'Error Domain=com.apple.Vision Code=13' >&2\nexit $(cat "${dir}/code")\n`)
    chmodSync(helper, 0o755)
    const kept = join(dir, 'caches', 'ocr-helper', 'com.apple.e5rt.e5bundlecache')
    const keep = () => mkdirSync(kept, { recursive: true })
    const runs = () => readFileSync(join(dir, 'runs'), 'utf8').trim().split('\n').length
    const said: string[] = []
    const reading = new TextReading(undefined, join(dir, 'caches'))
    const warm = () => reading.ready(helper, undefined, (line) => said.push(line))

    // A helper that fails for a reason of its own, such as one built before --warm, costs the models nothing.
    keep()
    writeFileSync(join(dir, 'code'), '2')
    await warm()
    expect(existsSync(kept)).toBe(true)
    expect(runs()).toBe(1)

    // The system could not read text: what it kept goes, and it is asked once more.
    reading.timedOut('slow')
    writeFileSync(join(dir, 'code'), '3')
    await warm()
    expect(existsSync(kept)).toBe(false)
    expect(runs()).toBe(3)
    expect(said).toContain('what the system had kept of those models is removed, and they are made ready once more')

    // That did not help, so what it has made since is left alone.
    keep()
    reading.timedOut('slow')
    await warm()
    expect(existsSync(kept)).toBe(true)
    expect(runs()).toBe(4)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
