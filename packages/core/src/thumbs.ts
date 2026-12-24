// Small pictures of pictures, of videos and of a PDF's pages, shown beside their results. Made when first asked for and kept as files
// in the data directory until the daemon next starts. One of a file that can go away, on a drive that is unplugged
// or on another device, is kept in the index instead (see Store.thumbsDue), and is a file here while it is shown.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Unreadable } from './extract/extractor.ts'
import type { PageReader } from './extract/pages.ts'
import { MAX_PICTURE_BYTES, type PictureReader } from './extract/picture.ts'
import { type VideoReader, videoFrames } from './extract/video.ts'
import type { Item } from './types.ts'

/** A tile of the grid is 100 points across; this is enough for a screen of two pixels a point. */
const SIDE = 256
/** The picture beside the results is some 280 points across. */
const LARGE_SIDE = 640
/** A picture the panel is given as it is, where nothing here can make it smaller. */
const SHOWN_WHOLE_BYTES = 2 * 1024 * 1024
const SHOWN_WHOLE = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp'])
/** Decoders run at once: a screen of results asks for all of its pictures together. */
const AT_ONCE = 4
/** A small picture is some 20 KB (19.7 on average over 40 photos); one from another device is not taken beyond this. */
export const MAX_KEPT_BYTES = 200 * 1024

/** Whether `data` is a JPEG small enough to be a small picture: what another device sent is not trusted to be. */
export const isSmallJpeg = (data: Uint8Array) => data.length > 3 && data.length <= MAX_KEPT_BYTES && data[0] === 0xff && data[1] === 0xd8

const remotePrefix = (device: string) => `${device.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}-`
/** The name of the file that shows the small picture of another device's item. */
export const remotePictureName = (device: string, itemId: number, mtime: number) => `${remotePrefix(device)}${itemId}-${mtime}`

/** Deletes the files that show the small pictures of a device's items, but for those `listed` says are still known here. */
export function dropRemotePictures(dir: string, device: string, listed: (itemId: number) => boolean): void {
  if (!existsSync(dir)) return
  const prefix = remotePrefix(device)
  for (const name of readdirSync(dir)) if (name.startsWith(prefix) && !listed(parseInt(name.slice(prefix.length), 10))) rmSync(join(dir, name), { force: true })
}

export interface Thumbs {
  /**
   * The file holding the small picture of `item`, which is at `path`; null when there is none to show. A video is
   * shown at `second`, a PDF by its page `page`.
   */
  of(item: Item, path: string, second?: number, large?: boolean, page?: number): Promise<string | null>
  /** The small picture of `item` as a JPEG, to be kept or sent; null when there is none. No file is left of it. */
  jpeg(item: Item, path: string): Promise<Uint8Array | null>
  /** The file holding `data`, a small picture that was kept, under a name that tells it from every other. */
  kept(name: string, data: Uint8Array): string
}

export function createThumbs(opts: { dir: string; pictures: PictureReader; video: VideoReader; pages?: PageReader | null }): Thumbs {
  rmSync(opts.dir, { recursive: true, force: true })
  const making = new Map<string, Promise<string | null>>()
  let running = 0
  const waiting: Array<() => void> = []
  let frames = 0

  async function limited<T>(fn: () => Promise<T>): Promise<T> {
    if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go))
    else running++
    try {
      return await fn()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }

  /** A JPEG of a picture or of a page, a JPEG or a BMP of a video's frame. `at` is the video's second or the PDF's page. */
  async function decode(item: Item, path: string, at: number, side: number): Promise<Uint8Array | null> {
    if (item.kind === 'pdf') return opts.pages ? opts.pages.page(path, at, side) : null
    if (item.kind === 'video') {
      if (!opts.video.exts.has(item.ext)) return null
      for await (const f of videoFrames(opts.video, path, at, undefined, side)) return f.data
      return null
    }
    if (!opts.pictures.exts.has(item.ext) || item.size > MAX_PICTURE_BYTES) return null
    return opts.pictures.thumbnail(path, side)
  }

  function write(name: string, data: Uint8Array): string {
    mkdirSync(opts.dir, { recursive: true })
    const file = join(opts.dir, `${name}.${data[0] === 0x42 ? 'bmp' : 'jpg'}`)
    writeFileSync(`${file}.part`, data)
    renameSync(`${file}.part`, file)
    return file
  }

  return {
    of(item, path, second = 0, large = false, page = 1) {
      if (item.kind !== 'image' && item.kind !== 'video' && item.kind !== 'pdf') return Promise.resolve(null)
      const at = item.kind === 'pdf' ? Math.max(1, Math.floor(page)) : Math.floor(second)
      const name = `${item.id}-${item.mtime}-${at}${large ? '-large' : ''}`
      let p = making.get(name)
      if (!p) {
        p = limited(async () => {
          try {
            const data = await decode(item, path, at, large ? LARGE_SIDE : SIDE)
            return data && write(name, data)
          } catch (err) {
            // A file that cannot be decoded keeps its icon. With no ffmpeg here yet to decode anything, a small
            // picture the panel can read shows itself.
            return !(err instanceof Unreadable) && item.kind === 'image' && SHOWN_WHOLE.has(item.ext) && item.size <= SHOWN_WHOLE_BYTES ? path : null
          }
        })
        making.set(name, p)
      }
      return p
    },
    jpeg(item, path) {
      if (item.kind !== 'image' && item.kind !== 'video') return Promise.resolve(null)
      return limited(async () => {
        let data = await decode(item, path, 0, SIDE)
        // A frame as it was decoded is several times the size of a JPEG: the picture reader makes it one.
        if (data?.[0] === 0x42) {
          if (!opts.pictures.exts.has('bmp')) return null
          const frame = write(`frame-${frames++}`, data)
          try {
            data = await opts.pictures.thumbnail(frame, SIDE)
          } finally {
            rmSync(frame, { force: true })
          }
        }
        return data && isSmallJpeg(data) ? data : null
      })
    },
    kept(name, data) {
      const file = join(opts.dir, `${name}.jpg`)
      return existsSync(file) ? file : write(name, data)
    },
  }
}
