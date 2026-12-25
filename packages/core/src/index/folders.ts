// The source plugin for a folder on this machine (source/plugin.ts): walks it, watches it and names each file with a
// version made of its size and times. It knows nothing of the index: trove compares what it lists with what it holds.
//
// Deletion rule: a file is said to be gone only on positive evidence, meaning ENOENT (or a different real casing) for
// that exact path, or a folder that was listed without it, while the folder of the source still exists and is
// readable. Any other failure (unreadable folder, I/O error, vanished root, unplugged drive) says nothing: an
// unreadable folder is named in `unlisted`, and a missing root makes the session answer `Unreachable`.
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type Classification, classifier, extOf, isCodeExt, type MediaFormats } from '../extract/classify.ts'
import { fileFlags } from '../fs/flags.ts'
import { folderFiles, type IgnoreFn, isIgnoredPath, makeIgnore, type SkipReason, walk, type WalkEntry } from '../fs/walk.ts'
import { type TreeWatcher, watchTree } from '../fs/watcher.ts'
import { indexingInForce } from '../settings.ts'
import { type Change, type Config, type Content, type Item, type LeftOut, type Session, SOURCE_API, type SourcePlugin, StaleCursor, type SyncResult, TryLater, Unreachable } from '../source/plugin.ts'
import { NOT_ALLOWED } from '../types.ts'
import { datasetFiles, mediaKindOf } from './dataset.ts'
import { entryOf, folderOf, probe, under } from './fs-probe.ts'

export const FOLDER_PLUGIN = 'folder'
/** Ends the version of a file the folder says is found by its name alone: code it leaves out, the media of a dataset. */
const BY_NAME = '+name'

export interface FolderPluginDeps {
  /** The indexing settings in force: the exclude rules of every folder, and the kinds that are not read. */
  policy: () => ReturnType<typeof indexingInForce>
  /** The picture and sound formats that are read now. */
  media: () => MediaFormats
  log: (line: string) => void
  /** st_flags bit of a dataless (cloud placeholder) file. */
  datalessFlag: number
  watch?: boolean
  watchDebounceMs?: number
}

/** The folder, when it exists and can be read: only then is a missing file really gone. */
export function folderPresent(root: string): boolean {
  try {
    if (!statSync(root).isDirectory()) return false
    // Windows has no search permission on a folder to ask about.
    accessSync(root, process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

const lines = (value: Config[string] | undefined): string[] => (Array.isArray(value) ? value : [])
const trailOf = (rel: string): string[] => (rel === '' ? [] : rel.split('/'))
const seconds = (ms: number) => Math.floor(ms / 1000)

export function folderPlugin(deps: FolderPluginDeps): SourcePlugin {
  const { policy, media, log, datalessFlag } = deps
  /**
   * Per folder, the folders in it that look like a dataset, with how many of their files are listed by name for it.
   * Kept across sessions: a folder stays one by a lower bar than it takes to become one.
   */
  const datasets = new Map<string, Map<string, number>>()

  async function open(config: Config): Promise<Session> {
    const root = String(config.folder ?? '')
    const includeCode = config.includeCode === true
    const readAnyway = lines(config.readAnyway)
    const missing = () => new Unreachable(`folder not found: ${root}`)
    if (!root || !folderPresent(root)) throw missing()
    const refused = (err: NodeJS.ErrnoException) => new Unreachable(err.code === 'EPERM' || err.code === 'EACCES' ? `${NOT_ALLOWED} ${root}` : `${root} could not be listed: ${err.code ?? err.message}`)
    try {
      // The folder is there and the system may still not let it be listed: said before anything is watched.
      readdirSync(root)
    } catch (err) {
      throw refused(err as NodeJS.ErrnoException)
    }

    const g = policy().exclude
    const ignore: IgnoreFn = makeIgnore(root, { excludeGlobs: [...g.patterns, ...lines(config.exclude)], includeHidden: !g.hidden, folders: g.folders, projectFolders: g.projectFolders, projectMarkers: g.projectMarkers, packages: g.packages })
    let known = datasets.get(root)
    if (!known) datasets.set(root, (known = new Map()))
    const sets = known
    /** Asked to be read: from the moment it is asked, before the listing that follows has reached the folder. */
    const asked = (dir: string) => readAnyway.some((r) => under(dir, r))

    /**
     * Decides from the names of its files whether a folder looks like a dataset. Never the root, which the user
     * chose, nor a folder they asked to have read. True when the answer changed.
     */
    function judge(dir: string, names: string[]): boolean {
      const was = sets.has(dir)
      const files = dir === '' || asked(dir) ? 0 : datasetFiles(names, mediaKindOf(media()), was)
      if (files) sets.set(dir, files)
      else sets.delete(dir)
      return was !== files > 0
    }

    /** The files each folder was last listed with: what a folder listed again no longer holds is gone. */
    const listed = new Map<string, Set<string>>()
    const note = (rel: string) => {
      const dir = folderOf(rel)
      let names = listed.get(dir)
      if (!names) listed.set(dir, (names = new Set()))
      names.add(rel.slice(dir ? dir.length + 1 : 0))
    }
    const forget = (rel: string) => listed.get(folderOf(rel))?.delete(rel.slice(rel.lastIndexOf('/') + 1))
    const below = (dir: string) => [...listed.keys()].filter((d) => under(d, dir))

    /** How a file is filed by the settings in force: made again for each answer, which the settings can change between. */
    let filed: (path: string, size: number) => Classification = classifier({ includeCode }, policy().unread, media())
    /** The trail of the folder a file was last given from: a walk gives the files of one folder together. */
    let last: { dir: string; trail: string[] } = { dir: '', trail: [] }

    function toItem(f: WalkEntry): Item {
      const dir = folderOf(f.rel)
      if (dir !== last.dir) last = { dir, trail: trailOf(dir) }
      const name = f.rel.slice(dir ? dir.length + 1 : 0)
      // What the folder decides: code it leaves out, and the media of a folder that looks like a dataset. Most
      // files are neither, and are not filed here at all.
      let byName = false
      if ((!includeCode && isCodeExt(extOf(name))) || (sets.has(dir) && !asked(dir))) {
        const c = filed(f.rel, f.size)
        byName = c.kind === 'code' ? !includeCode : sets.has(dir) && (c.mode === 'picture' || c.mode === 'audio' || c.mode === 'video')
      }
      const born = f.birthtimeMs > 0 ? seconds(f.birthtimeMs) : ''
      const item: Item = {
        id: f.rel,
        version: `${f.size}-${seconds(f.mtimeMs)}-${born}${byName ? BY_NAME : ''}`,
        name,
        trail: last.trail,
        collection: '',
        modifiedAt: f.mtimeMs,
        size: f.size,
        // A cloud placeholder: reading it would download it. One evicted after it was read keeps its version, and so its text.
        content: byName || (f.flags & datalessFlag) !== 0 ? 'none' : 'file',
      }
      if (f.birthtimeMs > 0) item.createdAt = f.birthtimeMs
      if (Number.isSafeInteger(f.inode) && f.inode >= 0) item.key = String(f.inode)
      return item
    }

    /**
     * What a path that a listing no longer names holds. `gone` is proof: the rules leave it out now, nothing is
     * there, or a folder is. `kept`: the disk did not say, or something that is not read is there, and the item stays.
     */
    const left = (rel: string): 'gone' | 'file' | 'kept' => {
      if (isIgnoredPath(ignore, rel, false)) return 'gone'
      const p = probe(join(root, rel), rel)
      if (p.kind === 'unknown') return 'kept'
      if (p.kind === 'gone' || p.stats.isDirectory()) return 'gone'
      return p.stats.isFile() ? 'file' : 'kept'
    }

    /** What the last whole listing left out. */
    let skipped: LeftOut['counts'] = {}
    /** Paths the watcher reported, and changes found while a file was handed over, not given yet. */
    const reported = new Set<string>()
    const found: Change[] = []
    let overflowed = false
    let failed: string | null = null
    let changed: (() => void) | null = null
    let closed = false

    /**
     * Walks a folder and what is below it, giving each file. What a folder was listed with before and is not now is
     * given as removed. `unlisted` takes what could not be read: nothing below it is known to be gone.
     */
    function* list(from: string, whole: { counts: LeftOut['counts']; unlisted: string[][] } | null): Generator<Change> {
      const before = whole ? [] : below(from)
      const seen = new Set<string>()
      const failedDirs: string[] = []
      const sample: string[] = []
      const gone: Change[] = []
      const onFolder = (dir: string, names: string[]) => {
        seen.add(dir)
        judge(dir, names)
        const now = new Set(names)
        if (!whole) {
          for (const name of listed.get(dir) ?? []) {
            if (now.has(name)) continue
            // Looked at once more: a listing that lacks a name is not proof that its file is gone.
            const rel = dir ? `${dir}/${name}` : name
            if (left(rel) === 'gone') gone.push({ removed: rel })
            else now.add(name)
          }
        }
        listed.set(dir, now)
      }
      const onError = (rel: string, err: NodeJS.ErrnoException, isDir: boolean) => {
        if (isDir) {
          if (rel === '') throw refused(err)
          failedDirs.push(rel)
          if (failedDirs.length <= 3) sample.push(`${rel} (${err.code ?? err.message})`)
          whole?.unlisted.push(trailOf(rel))
        } else if (err.code !== 'ENOENT') whole?.unlisted.push(trailOf(rel))
      }
      const onSkip = (_rel: string, isDir: boolean, why: SkipReason) => {
        if (!whole) return
        const n = (whole.counts[why] ??= { folders: 0, files: 0 })
        if (isDir) n.folders++
        else n.files++
      }
      for (const f of walk(root, ignore, { from, onError, onSkip, onFolder })) {
        yield* gone.splice(0)
        yield { item: toItem(f) }
      }
      yield* gone.splice(0)
      if (failedDirs.length) log(`${root}: could not read ${failedDirs.length} folder(s), what is indexed of them is kept: ${sample.join(', ')}`)
      // A folder the walk did not reach is gone, or left out now; one it could not read stays as it was.
      const kept = (dir: string) => seen.has(dir) || failedDirs.some((f) => under(dir, f))
      for (const dir of whole ? [...listed.keys()] : before) {
        if (kept(dir)) continue
        if (!whole) {
          // The same proof as for a file: the rules leave the folder out now, or no folder is there.
          const p = isIgnoredPath(ignore, dir, true) ? null : probe(join(root, dir), dir)
          if (p && (p.kind === 'unknown' || (p.kind === 'present' && p.stats.isDirectory()))) continue
          yield { removedUnder: trailOf(dir) }
        }
        listed.delete(dir)
      }
      for (const dir of [...sets.keys()]) if (under(dir, from) && !kept(dir)) sets.delete(dir)
    }

    /** What the watcher's paths come to. */
    function* take(paths: string[]): Generator<Change> {
      // A picture, recording or video that came or went can make its folder a dataset, or stop it being one: the
      // folder is judged again from its names before its files are given, and one that changed is listed again.
      const kindOf = mediaKindOf(media())
      const again = new Set<string>()
      for (const dir of new Set(paths.filter((rel) => kindOf(rel)).map(folderOf))) {
        if (!dir) continue
        let names: string[]
        try {
          names = folderFiles(root, dir, ignore)
        } catch {
          continue // gone or unreadable: its own event, or the next listing, settles it
        }
        if (judge(dir, names)) again.add(dir)
      }
      for (const rel of paths) {
        const abs = join(root, rel)
        const p = probe(abs, rel)
        if (p.kind === 'unknown') continue
        const folders = below(rel)
        if (folders.length && (p.kind === 'gone' || !p.stats.isDirectory())) {
          // A folder with files went away (or was renamed; the new name arrives as its own event).
          for (const dir of folders) listed.delete(dir)
          yield { removedUnder: trailOf(rel) }
        } else if (p.kind === 'gone' || p.stats.isDirectory() || (p.stats.isFile() && isIgnoredPath(ignore, rel, false))) {
          forget(rel)
          yield { removed: rel }
        }
        if (p.kind === 'gone') continue
        // Moved or copied in: the system may report only the folder itself.
        if (p.stats.isDirectory()) {
          if (!isIgnoredPath(ignore, rel, true)) again.add(rel)
        } else if (p.stats.isFile() && !isIgnoredPath(ignore, rel, false)) {
          note(rel)
          yield { item: toItem(entryOf(rel, p.stats, fileFlags(abs))) }
        }
      }
      // Nested folders are covered by their parent.
      for (const dir of again) if (![...again].some((g) => g !== dir && under(dir, g))) yield* list(dir, null)
    }

    /** The work under way: a whole listing, or the changes of the watcher. */
    let work: { changes: Generator<Change>; whole: { counts: LeftOut['counts']; unlisted: string[][] } | null } | null = null
    let asks = 0
    let expected: string | null = null

    async function sync({ cursor, limit }: { cursor: string | null; limit: number }): Promise<SyncResult> {
      if (failed) throw new Unreachable(failed)
      if (!folderPresent(root)) throw missing()
      filed = classifier({ includeCode }, policy().unread, media())
      if (cursor === null) {
        // Everything is listed, so what was reported before now is covered.
        reported.clear()
        found.length = 0
        overflowed = false
        listed.clear()
        const whole = { counts: {}, unlisted: [] }
        work = { changes: list('', whole), whole }
      } else if (cursor !== expected) throw new StaleCursor('the folder is listed from its start')
      else if (overflowed) throw new StaleCursor('the system reported more changes than it could name')
      // Nothing happened: the cursor stays, and trove has nothing to write.
      if (!work && cursor !== null && !reported.size && !found.length) return { changes: [], cursor, more: false }
      if (!work) {
        const paths = [...reported]
        reported.clear()
        const first = found.splice(0)
        work = { changes: (function* () { yield* first; yield* take(paths) })(), whole: null }
      }
      const current = work
      const changes: Change[] = []
      let done = false
      try {
        while (changes.length < limit) {
          const next = current.changes.next()
          if (next.done) {
            done = true
            break
          }
          changes.push(next.value)
        }
      } catch (err) {
        work = null
        throw err
      }
      // The folder went away while it was read (moved, renamed, unplugged): what looked gone proves nothing.
      if (!folderPresent(root)) {
        work = null
        throw missing()
      }
      if (done) work = null
      expected = `${++asks}`
      const complete = done && current.whole !== null
      if (complete) skipped = current.whole!.counts
      return {
        changes,
        cursor: expected,
        more: !done || reported.size > 0 || found.length > 0,
        ...(complete ? { complete: true, unlisted: current.whole!.unlisted } : {}),
      }
    }

    let watcher: TreeWatcher | null = null
    if (deps.watch !== false) {
      watcher = await watchTree(root, {
        ignore,
        ...(deps.watchDebounceMs ? { debounceMs: deps.watchDebounceMs } : {}),
        // Runs on a timer: a throw here would be an uncaught exception that ends the daemon.
        onChanges: (paths) => {
          if (closed) return
          // The folder itself was deleted, moved or replaced: it is listed from its start, if it is there.
          if (paths.has('')) overflowed = true
          else for (const p of paths) reported.add(p)
          changed?.()
        },
        onOverflow: () => {
          overflowed = true
          changed?.()
        },
        onError: (err) => {
          // A watcher that failed reports nothing more: on Windows that is what deleting the folder does to it. The
          // session ends here, and the next one watches again.
          failed = `watcher: ${err.message}`
          changed?.()
        },
      })
      // On Windows the watcher's addon says it is subscribed before it has asked the system for changes (it queues
      // that for its own thread), and what happens until then is never reported: on a busy machine a write 20 ms
      // later was missed, one 100 ms later was not.
      if (process.platform === 'win32') await Bun.sleep(250)
    }

    return {
      account: { label: root, collections: [] },
      sync,

      async content(id) {
        const abs = join(root, id)
        // What became of it comes with the next answer: nothing is read now, and nothing is blamed.
        const none = (change?: Change): Content => {
          if (change) {
            forget(id)
            found.push(change)
          } else reported.add(id)
          changed?.()
          return { none: true }
        }
        // A path the rules now leave out (a rule was added, or a folder became a code project) leaves the index
        // even though the file is still on disk.
        if (isIgnoredPath(ignore, id, false)) return none({ removed: id })
        const p = probe(abs, id)
        // Not evidence of anything: it is tried again, and the item stays.
        if (p.kind === 'unknown') throw new TryLater(p.error)
        if (p.kind === 'gone' || p.stats.isDirectory()) {
          if (!folderPresent(root)) throw missing()
          return none({ removed: id })
        }
        // Symlinks, sockets and the like are not read: whatever the item says is left.
        if (!p.stats.isFile()) return { none: true }
        // Evicted since it was listed: the next answer gives it as it is now, to be found by its name.
        if ((fileFlags(abs) & datalessFlag) !== 0) return none()
        return { path: abs }
      },

      async gone(ids) {
        if (!folderPresent(root)) throw missing()
        return ids.filter((id) => {
          const at = left(id)
          // A file after all, which the listing missed as it moved: the next answer gives it as it is.
          if (at === 'file') reported.add(id)
          return at === 'gone'
        })
      },

      watch(fn) {
        changed = fn
      },

      async leftOut(limit) {
        const shown = [...sets].filter(([dir]) => !asked(dir))
        const counts = { ...skipped, ...(shown.length ? { dataset: { folders: shown.length, files: shown.reduce((n, [, files]) => n + files, 0) } } : {}) }
        const entries: LeftOut['entries'] = shown
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit)
          .map(([dir, files]) => ({ trail: trailOf(dir), folder: true, why: 'dataset', files }))
        if (entries.length < limit && folderPresent(root)) {
          for (const _ of walk(root, ignore, { onSkip: (path, folder, why) => void (entries.length < limit && entries.push({ trail: trailOf(path), folder, why })) })) if (entries.length >= limit) break
        }
        return { counts, entries }
      },

      async close() {
        closed = true
        changed = null
        // @parcel/watcher shares one stream per path: this one must be gone before the next session starts its own.
        await watcher?.close()
      },
    }
  }

  return {
    manifest: {
      id: FOLDER_PLUGIN,
      name: 'Folder',
      api: SOURCE_API,
      fields: [
        { key: 'folder', type: 'folder', label: 'Folder' },
        { key: 'exclude', type: 'list', label: 'Exclude', optional: true },
        { key: 'includeCode', type: 'toggle', label: 'Read code', default: false },
        { key: 'readAnyway', type: 'list', label: 'Read although it looks like a dataset', optional: true },
      ],
      watches: true,
    },
    open,
  }
}
