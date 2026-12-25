// What the plugin asks of the file system about one path: whether it is there, and its entry as a walk would give it.
import { lstatSync, realpathSync, type Stats } from 'node:fs'
import { sep } from 'node:path'
import { type WalkEntry } from './walk.ts'

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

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
