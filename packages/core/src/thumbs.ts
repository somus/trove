// Small pictures of pictures and of videos, shown beside their results. Made when first asked for and kept as files
// in the data directory until the daemon next starts.
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Unreadable } from './extract/extractor.ts'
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

export interface Thumbs {
  /** The file holding the small picture of `item`, which is at `path`; null when there is none to show. */
  of(item: Item, path: string, second?: number, large?: boolean): Promise<string | null>
}

export function createThumbs(opts: { dir: string; pictures: PictureReader; video: VideoReader }): Thumbs {
  rmSync(opts.dir, { recursive: true, force: true })
  const making = new Map<string, Promise<string | null>>()
  let running = 0
  const waiting: Array<() => void> = []

  async function make(item: Item, path: string, second: number, side: number, name: string): Promise<string | null> {
    let data: Uint8Array | null = null
    if (item.kind === 'video') {
      if (!opts.video.exts.has(item.ext)) return null
      for await (const f of videoFrames(opts.video, path, second, undefined, side)) {
        data = f.data
        break
      }
    } else {
      if (!opts.pictures.exts.has(item.ext) || item.size > MAX_PICTURE_BYTES) return null
      data = await opts.pictures.thumbnail(path, side)
    }
    if (!data) return null
    mkdirSync(opts.dir, { recursive: true })
    const file = join(opts.dir, `${name}.${data[0] === 0x42 ? 'bmp' : 'jpg'}`)
    writeFileSync(`${file}.part`, data)
    renameSync(`${file}.part`, file)
    return file
  }

  return {
    of(item, path, second = 0, large = false) {
      if (item.kind !== 'image' && item.kind !== 'video') return Promise.resolve(null)
      const name = `${item.id}-${item.mtime}-${Math.floor(second)}${large ? '-large' : ''}`
      let p = making.get(name)
      if (!p) {
        p = (async () => {
          if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go))
          else running++
          try {
            return await make(item, path, Math.floor(second), large ? LARGE_SIDE : SIDE, name)
          } catch (err) {
            // A file that cannot be decoded keeps its icon. With no ffmpeg here yet to decode anything, a small
            // picture the panel can read shows itself.
            return !(err instanceof Unreadable) && item.kind === 'image' && SHOWN_WHOLE.has(item.ext) && item.size <= SHOWN_WHOLE_BYTES ? path : null
          } finally {
            const next = waiting.shift()
            if (next) next()
            else running--
          }
        })()
        making.set(name, p)
      }
      return p
    },
  }
}
