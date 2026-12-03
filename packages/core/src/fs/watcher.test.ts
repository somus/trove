import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeIgnore } from './walk.ts'
import { watchTree } from './watcher.ts'

test('watchTree batches changes as root-relative paths and drops ignored ones', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'trove-watch-')))
  const batches: Set<string>[] = []
  const w = await watchTree(root, {
    ignore: makeIgnore(root),
    debounceMs: 100,
    onChanges: (p) => batches.push(p),
    onOverflow: () => {},
  })
  try {
    await Bun.sleep(100)
    mkdirSync(join(root, 'sub'))
    writeFileSync(join(root, 'sub', 'a.txt'), 'a')
    writeFileSync(join(root, '.hidden'), 'h')
    const deadline = Date.now() + 5000
    // inotify watches a new folder only once it has seen it, so a file written straight after may be reported as
    // the folder alone. The indexer scans a changed folder, so either is enough.
    const seen = (b: Set<string>) => b.has('sub/a.txt') || b.has('sub')
    while (!batches.some(seen) && Date.now() < deadline) await Bun.sleep(50)
    const all = new Set(batches.flatMap((b) => [...b]))
    expect(seen(all)).toBe(true)
    expect(all.has('.hidden')).toBe(false)
  } finally {
    await w.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('a watcher whose folder was just deleted closes without an error', async () => {
  // The fault this guards against is one of timing on Linux, so it is tried many times.
  for (let i = 0; i < 40; i++) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'trove-watch-')))
    const w = await watchTree(root, { ignore: makeIgnore(root), onChanges: () => {}, onOverflow: () => {} })
    rmSync(root, { recursive: true, force: true })
    await w.close()
  }
  // On Windows a close waits up to half a second to hear the folder went, and is not always told: 3 times of 10 on
  // Windows Server 2025 in a virtual machine, where the 40 took from 3 s to over 5.
}, 30_000)
