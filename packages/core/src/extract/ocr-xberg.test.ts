// PaddleOCR through Xberg, when TROVE_OCR_MODELS names its models (a build ships them; see fetch-ocr-models.sh).
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { ocrModelDir, XbergOcr } from './ocr-xberg.ts'
import { FfmpegPictures } from './picture.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const models = process.env.TROVE_OCR_MODELS ? ocrModelDir() : null

describe.skipIf(!models)('PaddleOCR', () => {
  const ocr = new XbergOcr(models!)

  test('reads a scanned page with nothing fetched', async () => {
    const pages = await ocr.ocrPdf(join(fixtures, 'sample-scan.pdf'), [1])
    expect(pages).toHaveLength(1)
    expect(pages[0]!.page).toBe(1)
    expect(pages[0]!.text).toContain('Mary had neither genius nor taste')
    expect(pages[0]!.confidence).toBeGreaterThan(0.8)
  }, 120_000)

  test('each page is read in its own script: Hindi, Tamil beside English, English, and a blank page left out', async () => {
    const pages = await ocr.ocrPdf(join(fixtures, 'sample-scan-scripts.pdf'), [1, 2, 3, 4])
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3])
    expect(pages[0]!.text).toContain('सामुदायिक भवन')
    expect(pages[1]!.text).toContain('மாலை வகுப்புகள்')
    expect(pages[1]!.text).toContain('twelve benches')
    expect(pages[2]!.text).toContain('The water filter was repaired in July')
    for (const p of pages) expect(p.confidence).toBeGreaterThan(0.9)
  }, 180_000)

  test.skipIf(!Bun.which('ffmpeg'))('a picture is read as a page, and handed on as a JPEG', async () => {
    const p = await new FfmpegPictures(Bun.which('ffmpeg')!, ocr, false).read(join(fixtures, 'sample-picture.jpg'), { text: true })
    expect(p.text).toContain('Mary had neither genius nor taste')
    expect([...p.image.subarray(0, 2)]).toEqual([0xff, 0xd8])
  }, 120_000)

  test('an abort ends the child and the call', async () => {
    const ac = new AbortController()
    const t0 = performance.now()
    const job = ocr.ocrPdf(join(fixtures, 'sample-scan.pdf'), [1], { signal: ac.signal })
    setTimeout(() => ac.abort(), 20)
    await expect(job).rejects.toThrow(/abort/i)
    expect(performance.now() - t0).toBeLessThan(2000)
  })

  test('a file that cannot be read is an error, not a hang', async () => {
    await expect(ocr.ocrPdf(join(fixtures, 'no-such-file.pdf'), [1])).rejects.toThrow(/OCR/)
  }, 60_000)
})
