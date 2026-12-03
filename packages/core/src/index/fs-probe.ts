// What the indexer asks of the file system about one path: whether it is there, and its entry as a walk would give it.
import { lstatSync, realpathSync, type Stats } from 'node:fs'
import { sep } from 'node:path'
import { type WalkEntry } from '../fs/walk.ts'
import type { ItemStat } from '../types.ts'

const toSeconds = (ms: number) => Math.floor(ms / 1000)
export const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function statOf(rel: string, s: Pick<WalkEntry, 'size' | 'mtimeMs' | 'birthtimeMs' | 'inode'>): ItemStat {
  return { path: rel, size: s.size, mtime: toSeconds(s.mtimeMs), birthtime: s.birthtimeMs > 0 ? toSeconds(s.birthtimeMs) : null, inode: s.inode }
}

export function entryOf(rel: string, s: Stats, flags: number): WalkEntry {
  return { rel, size: s.size, mtimeMs: s.mtimeMs, birthtimeMs: s.birthtimeMs, inode: s.ino, flags }
}

/** `path` is `dir` or lies below it; '' is the source root. */
export const under = (path: string, dir: string) => dir === '' || path === dir || path.startsWith(`${dir}/`)
/** The folder a root-relative path is in; '' is the source root. */
export const folderOf = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')))

type Probe = { kind: 'present'; stats: Stats } | { kind: 'gone' } | { kind: 'unknown'; error: string }

/**
 * What is at `abs` (= root + `rel`). 'gone' is positive evidence: ENOENT/ENOTDIR, or a file that only answers to this
 * name because the volume is case-insensitive (after renaming 'report.pdf' to 'Report.pdf' both names stat).
 * Anything else that fails is 'unknown' and must not be read as a deletion.
 */
export function probe(abs: string, rel: string): Probe {
  let stats: Stats
  try {
    stats = lstatSync(abs)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'gone' }
    return { kind: 'unknown', error: message(err) }
  }
  if (stats.isSymbolicLink()) return { kind: 'present', stats }
  let real: string
  try {
    real = realpathSync.native(abs)
  } catch (err) {
    return { kind: 'unknown', error: message(err) }
  }
  // `rel` is written with forward slashes on every platform.
  return real.split(sep).join('/').normalize('NFC').endsWith(`/${rel}`.normalize('NFC')) ? { kind: 'present', stats } : { kind: 'gone' }
}

/** Adds every folder above `path` to `dirs`. */
export function addDirs(dirs: Set<string>, path: string): void {
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    const d = path.slice(0, i)
    if (dirs.has(d)) return
    dirs.add(d)
  }
}
