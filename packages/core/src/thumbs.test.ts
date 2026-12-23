import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Unreadable } from './extract/extractor.ts'
import { defaultPages } from './extract/pages.ts'
import { defaultPictures, type PictureReader } from './extract/picture.ts'
import { defaultVideo, FfmpegVideo, type VideoReader } from './extract/video.ts'
import { nativeDir } from './paths.ts'
import { createThumbs } from './thumbs.ts'
import type { Item } from './types.ts'

const fixtures = join(import.meta.dir, '..', 'test-fixtures')
const dir = mkdtempSync(join(tmpdir(), 'trove-thumbs-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const item = (over: Partial<Item>): Item => ({ id: 1, sourceId: 1, kind: 'image', path: 'a.jpg', title: 'a.jpg', ext: 'jpg', size: 50_000, mtime: 1, birthtime: null, inode: null, contentHash: null, state: 'indexed', error: null, indexedAt: 1, externalId: null, version: null, parentId: null, author: null, link: null, ...over })
const noVideo: VideoReader = { exts: new Set(), command: () => [] }

describe('small pictures', () => {
  test('a picture is made small once, and a file of another kind has none', async () => {
    let made = 0
    const pictures: PictureReader = {
      exts: new Set(['jpg']),
      read: async () => ({ image: new Uint8Array(), text: '' }),
      thumbnail: async () => (made++, new Uint8Array([0xff, 0xd8, 1, 2])),
    }
    const thumbs = createThumbs({ dir: join(dir, 'a'), pictures, video: noVideo })
    const [one, two] = await Promise.all([thumbs.of(item({}), '/x/a.jpg'), thumbs.of(item({}), '/x/a.jpg')])
    expect(one).toBe(join(dir, 'a', '1-1-0.jpg'))
    expect(two).toBe(one)
    expect(made).toBe(1)
    expect(statSync(one!).size).toBe(4)
    // The one shown at length is another file, made at its own size.
    expect(await thumbs.of(item({}), '/x/a.jpg', 0, true)).toBe(join(dir, 'a', '1-1-0-large.jpg'))
    expect(made).toBe(2)
    // A PDF has no picture where nothing draws pages.
    expect(await thumbs.of(item({ kind: 'pdf', ext: 'pdf' }), '/x/a.pdf')).toBeNull()
    expect(await thumbs.of(item({ id: 2, ext: 'svg' }), '/x/a.svg')).toBeNull()
  })

  test('a PDF shows the page asked for, its first when none is', async () => {
    const asked: Array<[number, number]> = []
    const pages = { page: async (_path: string, page: number, side: number) => (asked.push([page, side]), new Uint8Array([0xff, 0xd8, page])) }
    const pictures: PictureReader = { exts: new Set(), read: async () => ({ image: new Uint8Array(), text: '' }), thumbnail: async () => new Uint8Array() }
    const thumbs = createThumbs({ dir: join(dir, 'p'), pictures, video: noVideo, pages })
    const pdf = item({ kind: 'pdf', ext: 'pdf' })
    expect(await thumbs.of(pdf, '/x/a.pdf')).toBe(join(dir, 'p', '1-1-1.jpg'))
    expect(await thumbs.of(pdf, '/x/a.pdf', 0, true, 7)).toBe(join(dir, 'p', '1-1-7-large.jpg'))
    expect(asked).toEqual([[1, 256], [7, 640]])
    // Nothing of a PDF is kept or sent.
    expect(await thumbs.jpeg(pdf, '/x/a.pdf')).toBeNull()
  })

  test.skipIf(!defaultPages())('a page is drawn as a JPEG of at most the side asked for, and a file that is no PDF has none', async () => {
    const pages = defaultPages()!
    const data = await pages.page(join(fixtures, 'sample-text.pdf'), 1, 256)
    expect([data[0], data[1]]).toEqual([0xff, 0xd8])
    const pictures: PictureReader = { exts: new Set(), read: async () => ({ image: new Uint8Array(), text: '' }), thumbnail: async () => new Uint8Array() }
    const thumbs = createThumbs({ dir: join(dir, 'q'), pictures, video: noVideo, pages })
    expect(await thumbs.of(item({ kind: 'pdf', ext: 'pdf' }), join(fixtures, 'sample-text.pdf'))).toBe(join(dir, 'q', '1-1-1.jpg'))
    expect(await thumbs.of(item({ id: 2, kind: 'pdf', ext: 'pdf' }), join(fixtures, 'sample-text.pdf'), 0, false, 99)).toBeNull()
    expect(await thumbs.of(item({ id: 3, kind: 'pdf', ext: 'pdf' }), join(fixtures, 'sample-picture.jpg'))).toBeNull()
  })

  test('a picture that cannot be read has none', async () => {
    const pictures: PictureReader = { exts: new Set(['jpg']), read: async () => ({ image: new Uint8Array(), text: '' }), thumbnail: () => Promise.reject(new Unreadable('damaged')) }
    expect(await createThumbs({ dir: join(dir, 'b'), pictures, video: noVideo }).of(item({}), '/x/a.jpg')).toBeNull()
  })

  test('with no decoder here yet, a small picture shows itself and a large one keeps its icon', async () => {
    const pictures: PictureReader = { exts: new Set(['jpg', 'heic']), read: async () => ({ image: new Uint8Array(), text: '' }), thumbnail: () => Promise.reject(new Error('ENOENT')) }
    const thumbs = createThumbs({ dir: join(dir, 'd'), pictures, video: noVideo })
    expect(await thumbs.of(item({}), '/x/a.jpg')).toBe('/x/a.jpg')
    expect(await thumbs.of(item({ id: 2, size: 5_000_000 }), '/x/b.jpg')).toBeNull()
    expect(await thumbs.of(item({ id: 3, ext: 'heic' }), '/x/c.heic')).toBeNull()
  })

  test('the picture to keep is a JPEG that leaves no file, and a kept one is a file while it is shown', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 1, 2])
    const pictures: PictureReader = { exts: new Set(['jpg', 'png']), read: async () => ({ image: new Uint8Array(), text: '' }), thumbnail: async (path) => (path.endsWith('.png') ? new Uint8Array(300_000).fill(0xff) : jpeg) }
    const thumbs = createThumbs({ dir: join(dir, 'e'), pictures, video: noVideo })
    expect(await thumbs.jpeg(item({}), '/x/a.jpg')).toEqual(jpeg)
    expect(existsSync(join(dir, 'e'))).toBe(false)
    // What is not a small JPEG is not kept, nor is anything of a file of another kind.
    expect(await thumbs.jpeg(item({ ext: 'png' }), '/x/a.png')).toBeNull()
    expect(await thumbs.jpeg(item({ kind: 'pdf', ext: 'pdf' }), '/x/a.pdf')).toBeNull()
    const file = thumbs.kept('kept-1-1', jpeg)
    expect(file).toBe(join(dir, 'e', 'kept-1-1.jpg'))
    expect(statSync(file).size).toBe(4)
    expect(thumbs.kept('kept-1-1', new Uint8Array([0xff, 0xd8]))).toBe(file)
    expect(statSync(file).size).toBe(4)
  })
})

const helper = existsSync(join(nativeDir(), 'ocr-helper'))
const film = join(fixtures, 'sample-film.mp4')

describe.skipIf(!helper)('small pictures on macOS', () => {
  test('of a picture and of a video at a second', async () => {
    const thumbs = createThumbs({ dir: join(dir, 'c'), pictures: defaultPictures(), video: defaultVideo() })
    const photo = await thumbs.of(item({}), join(fixtures, 'sample-picture.jpg'))
    expect(new Uint8Array(await Bun.file(photo!).arrayBuffer()).subarray(0, 2)).toEqual(new Uint8Array([0xff, 0xd8]))
    const frame = await thumbs.of(item({ id: 3, kind: 'video', ext: 'mp4' }), film, 5)
    expect(frame).toBe(join(dir, 'c', '3-1-5.bmp'))
    const bmp = new DataView(await Bun.file(frame!).arrayBuffer())
    expect(Math.max(bmp.getInt32(18, true), Math.abs(bmp.getInt32(22, true)))).toBeLessThanOrEqual(256)
  })
})

const ffmpeg = Bun.which('ffmpeg')
describe.skipIf(!ffmpeg || !existsSync(film))('a video frame through ffmpeg', () => {
  test('is at most the asked side', async () => {
    const { videoFrames } = await import('./extract/video.ts')
    for await (const f of videoFrames(new FfmpegVideo(ffmpeg!), film, 0, undefined, 96)) {
      const v = new DataView(f.data.buffer, f.data.byteOffset)
      expect(Math.max(v.getInt32(18, true), Math.abs(v.getInt32(22, true)))).toBeLessThanOrEqual(96)
      break
    }
  })
})
