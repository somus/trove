import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { markFromElsewhere, safeName } from '../p2p/received.ts'
import type { Item } from '../types.ts'

/** What the files kept may come to together before the ones opened longest ago go. */
export const OPENED_LIMIT = 500 * 1024 * 1024

/**
 * The files of accounts that were fetched to be opened, under `dir`: one folder a source, one in it for each item
 * at each version, so a file is fetched once and an account that is removed takes its files along.
 */
export function openedFiles(dir: string, limit = OPENED_LIMIT) {
  const place = (item: Item) => join(dir, String(item.sourceId), `${item.id}-${createHash('sha256').update(item.version ?? '').digest('hex').slice(0, 16)}`, safeName(item.title))

  function prune(keep: string): void {
    // A file manager shown one of these folders may leave a file of its own beside them: only folders are counted.
    const folders = (at: string) => readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(at, e.name))
    const held = folders(dir).flatMap(folders).map((folder) => {
      const files = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => statSync(join(folder, e.name)))
      return { folder, size: files.reduce((n, s) => n + s.size, 0), at: Math.max(0, ...files.map((s) => s.mtimeMs)) }
    })
    let total = 0
    for (const h of held.sort((a, b) => b.at - a.at)) {
      total += h.size
      if (h.folder !== keep && (total > limit || h.size === 0)) rmSync(h.folder, { recursive: true, force: true })
    }
  }

  return {
    /** The file of this item if it is kept, counted as opened now. */
    held(item: Item): string | null {
      const file = place(item)
      if (!existsSync(file)) return null
      utimesSync(file, new Date(), new Date())
      return file
    },
    /** Moves a fetched file in, and makes room for it. */
    keep(item: Item, fetched: string): string {
      const file = place(item)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      renameSync(fetched, file)
      // It came from whoever sent the message: the system checks it before running it.
      markFromElsewhere(file)
      prune(dirname(file))
      return file
    },
    forget(sourceId: number): void {
      rmSync(join(dir, String(sourceId)), { recursive: true, force: true })
    },
  }
}
