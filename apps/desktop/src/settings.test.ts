import { afterAll, describe, expect, it } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSettings, saveSettings } from './settings'

const base = mkdtempSync(join(tmpdir(), 'trove-desktop-'))
const previous = process.env.TROVE_DATA_DIR
afterAll(() => {
  if (previous === undefined) delete process.env.TROVE_DATA_DIR
  else process.env.TROVE_DATA_DIR = previous
  rmSync(base, { recursive: true, force: true })
})

describe('desktop settings', () => {
  // Windows has no such modes: a folder there reads as 0666 whatever it was made with.
  it.skipIf(process.platform === 'win32')('writes desktop.json 0600 in a 0700 data dir, also when the dir already existed with a looser mode', () => {
    const fresh = join(base, 'fresh')
    process.env.TROVE_DATA_DIR = fresh
    saveSettings({ hotkey: 2, setupDone: true, tiles: 5 })
    expect(statSync(fresh).mode & 0o777).toBe(0o700)
    expect(statSync(join(fresh, 'desktop.json')).mode & 0o777).toBe(0o600)
    expect(loadSettings()).toEqual({ hotkey: 2, setupDone: true, tiles: 5 })

    const loose = join(base, 'loose')
    mkdirSync(loose)
    chmodSync(loose, 0o755)
    process.env.TROVE_DATA_DIR = loose
    saveSettings({ hotkey: 1, setupDone: false, tiles: 9 })
    // A number of tiles the grid cannot show is read as the usual one.
    expect(loadSettings().tiles).toBe(4)
    // One setting is changed and the others stay as they were written.
    saveSettings({ pane: 'devices' })
    expect(loadSettings()).toEqual({ hotkey: 1, setupDone: false, tiles: 4, pane: 'devices' })
    expect(statSync(loose).mode & 0o777).toBe(0o700)
    expect(statSync(join(loose, 'desktop.json')).mode & 0o777).toBe(0o600)
  })
})
