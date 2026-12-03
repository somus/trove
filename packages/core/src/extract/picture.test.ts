// The text kept from a picture, on what the recognisers returned for COCO photos and pictures of text.
import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type OcrEngine, type OcrOptions, PICTURE_LINE_CONFIDENCE } from './ocr.ts'
import { FfmpegPictures, pictureText, VisionPictures } from './picture.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const ffmpeg = Bun.which('ffmpeg')

/** PaddleOCR's lines and their confidence, as it read them. */
const PADDLE: Record<string, [string, number][]> = {
  'a face': [['人', 0.6], ['一', 0.25]],
  'a field': [['C', 0.52], ['26', 0.75], ['o', 0.17], ['38', 1.0], ['新6', 0.55]],
  'a bus': [['B', 0.88], ['Methl', 0.33]],
  'a stop sign': [['STOP', 1.0]],
  'a sign in Japanese': [['BD', 0.3], ['立入禁止', 1.0], ['BA', 0.62]],
  'a receipt': [['BLUE TOKAI COFFEE ROASTERS', 1.0], ['Cappuccino', 1.0], ['240.00', 1.0], ['TOTAL', 1.0], ['472.50', 1.0], ['Thank you! Visit again', 0.99]],
}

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
  test("PaddleOCR's unsure lines and stray characters are left out, real words kept", () => {
    const kept = Object.fromEntries(
      Object.entries(PADDLE).map(([name, lines]) => {
        const sure = lines.filter(([, c]) => c >= PICTURE_LINE_CONFIDENCE)
        return [name, pictureText(sure.map(([text, confidence]) => ({ text, confidence })))]
      }),
    )
    expect(kept).toEqual({
      'a face': '',
      'a field': '',
      'a bus': '',
      'a stop sign': 'STOP',
      'a sign in Japanese': '立入禁止',
      'a receipt': 'BLUE TOKAI COFFEE ROASTERS\nCappuccino\n240.00\nTOTAL\n472.50\nThank you! Visit again',
    })
  })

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
