// The text kept from a picture, on what the recognisers returned for COCO photos and pictures of text.
import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Unreadable } from './extractor.ts'
import { type OcrEngine, type OcrOptions, TextReading, TextTimeout, TIMEOUTS_IN_A_ROW } from './ocr.ts'
import { FfmpegPictures, pictureText, VisionPictures } from './picture.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const ffmpeg = Bun.which('ffmpeg')

/** Apple Vision's lines and their confidence, as the helper printed them (it gives 0.3 as 0.30000001192092896). */
const VISION: Record<string, [string, number][]> = {
  'a ship': [['83 86', 0.30000001192092896]],
  'a kitchen': [['Л] Л', 0.30000001192092896]],
  'a sign in Japanese': [['立入禁止', 0.30000001192092896]],
  'a shirt': [['2', 1]],
  'a wall': [['nu', 1]],
  'a stop sign': [['STOP', 1], ['四園', 0.30000001192092896]],
  'a train': [['B CFF FFS', 0.5]],
  'a phone': [['palm', 0.5], ['•| Start', 0.5], ['成星金10:42', 0.30000001192092896], ['Te No veread ted mesesce', 0.5], ['y" \'u\'', 0.30000001192092896], ['**Powerup', 0.5]],
  'a menu': [['月光版面', 0.30000001192092896], ['生色0290元', 0.30000001192092896], ['お好み焼き', 1], ['食多焼', 0.30000001192092896], ['お好み焼き！', 1], ['綠玉 550円', 0.30000001192092896]],
  'a note': [['Guest WiFi', 1], ['Network: Sharma_Home_5G', 1], ['Password: monsoon-mango-2026', 1], ['Router admin: 192.168.1.1', 1]],
}

describe('the text kept from a picture', () => {
  test("Apple Vision's unsure lines and stray characters are left out, the sure lines beside them kept", () => {
    const kept = Object.fromEntries(Object.entries(VISION).map(([name, lines]) => [name, pictureText(lines.map(([text, confidence]) => ({ text, confidence })))]))
    expect(kept).toEqual({
      'a ship': '',
      'a kitchen': '',
      'a sign in Japanese': '',
      'a shirt': '',
      'a wall': '',
      'a stop sign': 'STOP',
      'a train': 'B CFF FFS',
      'a phone': 'palm\n•| Start\nTe No veread ted mesesce\n**Powerup',
      'a menu': 'お好み焼き\nお好み焼き！',
      'a note': 'Guest WiFi\nNetwork: Sharma_Home_5G\nPassword: monsoon-mango-2026\nRouter admin: 192.168.1.1',
    })
  })

  test.skipIf(process.platform === 'win32')('a picture the helper does not answer for in time is given up for now, and given longer when asked again, as the first and the next after several in a row are', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-picture-'))
    try {
      // A stand-in that answers at once, or after 0.4 s while `slow` is there. Its sleep does not hold the pipe, so
      // a read that runs out of time ends then. It cannot make the models ready beforehand.
      const helper = join(dir, 'ocr-helper')
      const out = JSON.stringify({ jpeg: '', lines: [{ text: 'read at last', confidence: 1 }], width: 640, height: 480 })
      writeFileSync(helper, `#!/bin/sh\n[ "$1" = --warm ] && { echo "no text could be read: the reason" >&2; exit 1; }\nif [ -e "${dir}/slow" ]; then sleep 0.4 >/dev/null 2>&1; fi\ncat <<'EOF'\n${out}\nEOF\n`)
      chmodSync(helper, 0o755)
      const logged: string[] = []
      const reader = (cold: number) => {
        const pictures = new VisionPictures(helper, (line) => logged.push(line), 100, cold, new TextReading(undefined, join(dir, 'caches')))
        return (path: string) => pictures.read(path, { text: true }).then((p) => p.text, (err: unknown) => err)
      }
      const read = reader(5000)
      writeFileSync(join(dir, 'slow'), '')
      // The first is given the longer time, which the slow answer fits in.
      expect(await read('first.jpg')).toBe('read at last')
      expect(await read('one.jpg')).toMatchObject({ message: 'picture not read after 100 ms', inARow: 1 })
      expect(logged).toEqual(["the system's models for reading text were not made ready ahead of the first file: no text could be read: the reason"])
      // Read for its text, the file is logged once, by the indexer, as not indexed.
      // Asked again it is given the longer time: it may be the first to need a model the system has yet to make ready.
      expect(await read('one.jpg')).toBe('read at last')
      // One that is read starts the count again.
      for (let n = 1; n <= TIMEOUTS_IN_A_ROW; n++) expect(await read(`row${n}.jpg`)).toMatchObject({ inARow: n })
      // After so many the next is given the longer time, whichever it is.
      expect(await read('four.jpg')).toBe('read at last')
      expect(await read('five.jpg')).toMatchObject({ inARow: 1 })

      // One the longer time is not enough for either is not tried again.
      const short = reader(200)
      rmSync(join(dir, 'slow'))
      expect(await short('first.jpg')).toBe('read at last')
      writeFileSync(join(dir, 'slow'), '')
      expect(await short('stuck.jpg')).toBeInstanceOf(TextTimeout)
      const given = await short('stuck.jpg')
      expect(given).toBeInstanceOf(Unreadable)
      expect(given).toMatchObject({ message: 'picture not read after 200 ms' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  test.skipIf(process.platform === 'win32')('the models are made ready once before the first text is read, and again after a read ran out of time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-picture-'))
    try {
      // A stand-in that notes each time it is asked to make the models ready, which takes it 0.3 s.
      const helper = join(dir, 'ocr-helper')
      const out = JSON.stringify({ jpeg: '', lines: [{ text: 'read at last', confidence: 1 }], width: 640, height: 480 })
      writeFileSync(helper, `#!/bin/sh\nif [ "$1" = --warm ]; then echo warmed >> "${dir}/warmed"; sleep 0.3; exit 0; fi\nif [ -e "${dir}/slow" ]; then sleep 0.6 >/dev/null 2>&1; fi\ncat <<'EOF'\n${out}\nEOF\n`)
      chmodSync(helper, 0o755)
      const warmed = () => readFileSync(join(dir, 'warmed'), 'utf8').trim().split('\n').length
      const reading = new TextReading(undefined, join(dir, 'caches'))
      const pictures = new VisionPictures(helper, () => {}, 300, 5000, reading)
      const read = (path: string) => pictures.read(path, { text: true }).then((p) => p.text, (err: unknown) => err)
      // Two asked for at once wait for the same making ready; a picture read without its text waits for none.
      await pictures.read('small.jpg', { text: false })
      expect(existsSync(join(dir, 'warmed'))).toBe(false)
      expect(await Promise.all([read('one.jpg'), read('two.jpg')])).toEqual(['read at last', 'read at last'])
      expect(warmed()).toBe(1)
      expect(reading.warm).toBe(true)
      // One who stops waiting leaves the rest to it.
      const gone = new AbortController()
      gone.abort(new Error('stopped'))
      expect(await pictures.read('three.jpg', { text: true, signal: gone.signal }).catch((err: Error) => err.message)).toBe('stopped')

      // One that ran out of time may mean the models are gone: they are made ready again before the next read, and
      // what a helper stopped part way left where they are kept is removed, but not what one still running has there.
      const kept = join(dir, 'caches', 'ocr-helper', 'com.apple.e5rt.e5bundlecache', '26B123', 'AB12')
      const ended = Bun.spawn(['true'])
      await ended.exited
      const left = join(kept, `CD34.tmp.${ended.pid}_517860229120.bundle`)
      const inUse = join(kept, `CD34.tmp.${process.pid}_517860229121.bundle`)
      for (const d of [left, inUse, join(kept, 'CD34.bundle')]) mkdirSync(join(d, 'model'), { recursive: true })
      writeFileSync(join(dir, 'slow'), '')
      expect(await read('row1.jpg')).toMatchObject({ inARow: 1 })
      expect(await read('row2.jpg')).toMatchObject({ inARow: 1 })
      rmSync(join(dir, 'slow'))
      expect(await read('next.jpg')).toBe('read at last')
      expect(warmed()).toBe(3)
      expect([left, inUse, join(kept, 'CD34.bundle')].map((d) => existsSync(d))).toEqual([false, true, true])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)

  test.skipIf(process.platform === 'win32')('models that cannot be made ready are made anew once, from nothing kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-picture-'))
    try {
      // A stand-in that cannot make the models ready for as long as what the system kept of them is there.
      const helper = join(dir, 'ocr-helper')
      const kept = join(dir, 'caches', 'ocr-helper', 'com.apple.e5rt.e5bundlecache')
      mkdirSync(join(kept, 'stale'), { recursive: true })
      const out = JSON.stringify({ jpeg: '', lines: [{ text: 'read at last', confidence: 1 }], width: 640, height: 480 })
      writeFileSync(helper, `#!/bin/sh\nif [ "$1" = --warm ]; then [ -e "${kept}" ] && { echo "no text could be read: error 13" >&2; exit 3; }; exit 0; fi\ncat <<'EOF'\n${out}\nEOF\n`)
      chmodSync(helper, 0o755)
      const logged: string[] = []
      const reading = new TextReading(5000, join(dir, 'caches'))
      const pictures = new VisionPictures(helper, (line) => logged.push(line), 300, 5000, reading)
      expect((await pictures.read('one.jpg', { text: true })).text).toBe('read at last')
      expect(existsSync(kept)).toBe(false)
      expect(reading.warm).toBe(true)
      expect(logged).toEqual([
        "the system's models for reading text were not made ready ahead of the first file: no text could be read: error 13",
        'what the system had kept of those models is removed, and they are made ready once more',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(process.platform === 'win32')("the helper's lines are what Apple Vision's text is kept from", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-picture-'))
    try {
      // A stand-in for the helper that prints what it printed for a photo of a menu.
      const helper = join(dir, 'ocr-helper')
      const out = { jpeg: '', lines: VISION['a menu']!.map(([text, confidence]) => ({ text, confidence })), width: 640, height: 480 }
      writeFileSync(helper, `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(out)}\nEOF\n`)
      chmodSync(helper, 0o755)
      expect((await new VisionPictures(helper).read('menu.jpg', { text: true })).text).toBe('お好み焼き\nお好み焼き！')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!ffmpeg)('PaddleOCR is told the file is a picture, and its stray text is not kept', async () => {
    const asked: OcrOptions[] = []
    const engine = (text: string): OcrEngine => ({
      name: 'recorded',
      async ocrPdf(_path, pages, opts = {}) {
        asked.push(opts)
        return pages.map((page) => ({ page, text, confidence: 0.9 }))
      },
    })
    const picture = join(fixtures, 'sample-picture.jpg')
    expect((await new FfmpegPictures(ffmpeg!, engine('B'), false).read(picture, { text: true })).text).toBe('')
    expect((await new FfmpegPictures(ffmpeg!, engine('STOP'), false).read(picture, { text: true })).text).toBe('STOP')
    expect(asked.map((o) => o.picture)).toEqual([true, true])
  })
})
