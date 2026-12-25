// Live change feed for one source root over @parcel/watcher (FSEvents on macOS), debounced into batches of
// root-relative paths. Callers stat each path to learn what happened; a rename arrives as delete + create.
import { existsSync } from 'node:fs'
import { relative, sep } from 'node:path'
import { type IgnoreFn, isIgnoredPath } from './walk.ts'

export interface TreeWatcher {
  close(): Promise<void>
}

export interface WatchOptions {
  ignore: IgnoreFn
  /**
   * Changed paths, relative to the root, after `debounceMs` of quiet (at most `maxWaitMs` after the first event). ''
   * means the root itself was created or deleted; the subscription may not survive that.
   */
  onChanges(paths: Set<string>): void
  /** The system dropped events; the tree must be rescanned. */
  onOverflow(): void
  onError?(err: Error): void
  debounceMs?: number
  maxWaitMs?: number
}

export async function watchTree(root: string, opts: WatchOptions): Promise<TreeWatcher> {
  const debounceMs = opts.debounceMs ?? 500
  const maxWaitMs = opts.maxWaitMs ?? 2000
  let pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let firstAt = 0

  const flush = () => {
    timer = null
    const paths = pending
    pending = new Set()
    if (paths.size) opts.onChanges(paths)
  }

  let closed = false
  /** The addon has reported that the root itself went. `rootGone` is called when it does. */
  let rootWent = false
  let rootGone: (() => void) | null = null
  // Loaded when first used: a device that only searches the others (client mode) has no addon for it.
  const { default: watcher } = await import('@parcel/watcher')
  const sub = await watcher.subscribe(root, (err, events) => {
    if (err) {
      // FSEvents says events were dropped; Windows says its buffer overflowed.
      if (/dropped|re-?scan|overflow/i.test(err.message)) opts.onOverflow()
      else opts.onError?.(err)
      return
    }
    if (events.some((e) => e.path === root)) {
      rootWent = true
      rootGone?.()
    }
    if (closed) return
    for (const e of events) {
      const rel = relative(root, e.path).split(sep).join('/')
      // '' is the root itself (deleted, moved away or back): passed on so the caller can start over.
      if (rel.startsWith('..') || (rel && isIgnoredPath(opts.ignore, rel, false))) continue
      pending.add(rel)
    }
    if (!pending.size) return
    const now = Date.now()
    if (!timer) firstAt = now
    else clearTimeout(timer)
    timer = setTimeout(flush, Math.max(0, Math.min(debounceMs, firstAt + maxWaitMs - now)))
  })

  return {
    async close() {
      if (timer) clearTimeout(timer)
      timer = null
      pending.clear()
      closed = true
      if (process.platform === 'win32') {
        // On Windows the addon (2.6.0, parcel-bundler/watcher#262) frees a subscription while the system still holds a
        // read that points into it, and what arrives for that read is written into freed memory: with files changing,
        // every one of 6 processes that closed watchers in a loop crashed, and none of 6 that left them open. So a
        // watcher on a folder that is still there is left open, and only stops passing changes on; a later watcher on
        // the same folder got its changes all the same (60 of 60). A folder that is gone has no read waiting once the
        // addon has noticed, which took a quarter of a second, and must be closed: left open, the folder made again
        // was watched 18 times of 60.
        if (existsSync(root)) return
        if (!rootWent) await Promise.race([new Promise<void>((seen) => (rootGone = seen)), Bun.sleep(500)])
      }
      // On Linux a folder that was deleted takes its watch with it, and for a moment after (until the addon has read
      // of the deletion) asking to remove that watch is an error: measured, 78 times of 200 when it is asked for at
      // once and never 50 ms later. There is nothing left to close.
      await sub.unsubscribe().catch((err: Error) => {
        if (!/Unable to remove watcher/.test(err.message)) throw err
      })
    },
  }
}
