// Recursive walk with ignore rules. Synchronous on purpose: in Bun 1.4 sync readdir + lstat measured about twice as
// fast as opendir with batched async lstat. Callers yield to the event loop between batches.
import { type Dirent, existsSync, lstatSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { INDEXING_DEFAULTS } from '@trove/core/settings'
import type { SkipReason } from '@trove/core/types'

export type { SkipReason }
import { fileFlags, lstatFast } from './flags.ts'

export interface WalkEntry {
  /** Path relative to the walk root, '/' separated. */
  rel: string
  size: number
  mtimeMs: number
  birthtimeMs: number
  inode: number
  /** BSD st_flags (see flags.ts); SF_DATALESS marks a cloud placeholder whose bytes are not on disk. */
  flags: number
}

export interface WalkOptions {
  /** Start below the root at this root-relative directory instead of the root itself. */
  from?: string
  /**
   * A directory that could not be listed (isDir) or a file that could not be stat'ed. `rel` is root-relative ('' is the
   * root). The walk skips it and continues; callers must not read its absence as a deletion.
   */
  onError?: (rel: string, err: NodeJS.ErrnoException, isDir: boolean) => void
  /** A file or folder the rules leave out, and why. A folder is reported once, not the files inside it. */
  onSkip?: (rel: string, isDir: boolean, why: SkipReason) => void
  /** The names of the files about to be yielded from folder `rel`, without what is below it ('' is the root). */
  onFolder?: (rel: string, names: string[]) => void
}

export interface IgnoreRules {
  /** Bun.Glob patterns matched against the path relative to the root. A matching directory is pruned. */
  excludeGlobs?: string[]
  /** Include dotfiles and dot-directories. Default false. */
  includeHidden?: boolean
  /** The lists below default to INDEXING_DEFAULTS.exclude (settings.ts), where the user changes them. */
  folders?: string[]
  projectFolders?: string[]
  projectMarkers?: string[]
  packages?: string[]
}


/** ~/Library holds app data, caches and mail stores. */
const IGNORED_ABSOLUTE = new Set([join(homedir(), 'Library')])

/**
 * Over root-relative paths: the reason a path is left out, or false. A directory that is left out is pruned with
 * everything below it.
 */
export type IgnoreFn = (rel: string, isDir: boolean) => SkipReason | false

export function makeIgnore(root: string, rules: IgnoreRules = {}): IgnoreFn {
  const globs = (rules.excludeGlobs ?? []).map((g) => new Bun.Glob(g))
  const includeHidden = rules.includeHidden ?? false
  const d = INDEXING_DEFAULTS.exclude
  // Dependency folders, caches and version control, wherever they are.
  const folders = new Set(rules.folders ?? d.folders)
  // Build output and vendored code: ordinary names elsewhere, so they are left out only inside a code project.
  const projectFolders = new Set(rules.projectFolders ?? d.projectFolders)
  // macOS packages (Finder shows them as one file) and bundles; their insides are not user documents. The exact
  // check is NSWorkspace.isFilePackage, which needs a native call; the list covers the common cases.
  const packages = new Set((rules.packages ?? d.packages).map((e) => e.toLowerCase()))
  const markers = rules.projectMarkers ?? d.projectMarkers
  /** True when the directory holding `rel`, or one above it up to the root, has a project marker. */
  const insideProject = (rel: string): boolean => {
    let dir = rel
    while (dir) {
      const cut = dir.lastIndexOf('/')
      dir = cut < 0 ? '' : dir.slice(0, cut)
      if (markers.some((m) => existsSync(join(root, dir, m)))) return true
    }
    return false
  }
  return (rel, isDir) => {
    const name = rel.slice(rel.lastIndexOf('/') + 1)
    // A name on the folder list is that, not "hidden": .git is left out for being version control.
    if (isDir && folders.has(name)) return 'folder'
    if (!includeHidden && name.startsWith('.')) return 'hidden'
    if (isDir) {
      if (IGNORED_ABSOLUTE.has(join(root, rel))) return 'library'
      if (projectFolders.has(name) && insideProject(rel)) return 'project'
      // Spotlight's own opt-outs: a folder named *.noindex, or one holding a .metadata_never_index file.
      if (name.endsWith('.noindex') || existsSync(join(root, rel, '.metadata_never_index'))) return 'optout'
      const dot = name.lastIndexOf('.')
      if (dot > 0 && packages.has(name.slice(dot + 1).toLowerCase())) return 'package'
    }
    // `Archive/**` names what is inside the folder; with the slash it matches the folder too, which is then pruned whole.
    return globs.some((g) => g.match(rel) || (isDir && g.match(`${rel}/`))) ? 'pattern' : false
  }
}

/** True when `rel` or any directory above it is ignored. For watcher events, which arrive without the walk's pruning. */
export function isIgnoredPath(ignore: IgnoreFn, rel: string, isDir: boolean): boolean {
  const parts = rel.split('/')
  for (let i = 1; i < parts.length; i++) if (ignore(parts.slice(0, i).join('/'), true)) return true
  return ignore(rel, isDir) !== false
}

/** The names of the files `walk` yields from folder `rel` alone, as its onFolder hears them. Throws when it cannot be listed. */
export function folderFiles(root: string, rel: string, ignore: IgnoreFn): string[] {
  return readdirSync(join(root, rel), { withFileTypes: true })
    .filter((d) => d.isFile() && !ignore(rel ? `${rel}/${d.name}` : d.name, false))
    .map((d) => d.name)
}

/**
 * Depth-first walk yielding regular files. Symlinks are not followed (no cycles, no escaping the root). Directories
 * that cannot be listed (EACCES from TCC/SIP, or a folder that vanished mid-walk) go to onError and are skipped.
 */
export function* walk(root: string, ignore: IgnoreFn, opts: WalkOptions = {}): Generator<WalkEntry> {
  const stack = [opts.from ?? '']
  while (stack.length) {
    const dir = stack.pop()!
    let entries: Dirent[]
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true })
    } catch (err) {
      opts.onError?.(dir, err as NodeJS.ErrnoException, true)
      continue
    }
    const files: string[] = []
    for (const d of entries) {
      const rel = dir ? `${dir}/${d.name}` : d.name
      if (d.isDirectory()) {
        const why = ignore(rel, true)
        if (why) opts.onSkip?.(rel, true, why)
        else stack.push(rel)
        continue
      }
      // Symlinks, sockets, FIFOs and devices are skipped.
      if (!d.isFile()) continue
      const why = ignore(rel, false)
      if (why) opts.onSkip?.(rel, false, why)
      else files.push(d.name)
    }
    opts.onFolder?.(dir, files)
    for (const name of files) {
      const rel = dir ? `${dir}/${name}` : name
      const abs = join(root, rel)
      try {
        const fast = lstatFast(abs)
        if (fast) yield { rel, ...fast }
        else {
          const s = lstatSync(abs)
          yield { rel, size: s.size, mtimeMs: s.mtimeMs, birthtimeMs: s.birthtimeMs, inode: s.ino, flags: fileFlags(abs) }
        }
      } catch (err) {
        opts.onError?.(rel, err as NodeJS.ErrnoException, false)
      }
    }
  }
}
