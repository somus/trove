/** Desktop-only preferences, stored next to the index in the Trove data dir. */
import { msg } from './i18n'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { trovePaths } from '@trove/core/paths'
import type { HotkeySpec } from './helper'
import { TILES } from './theme'

export type HotkeyPreset = HotkeySpec & { label: string }

/** The shortcuts offered by "Change". Option+Space first: the default. */
export const HOTKEY_PRESETS: HotkeyPreset[] = [
  { key: 'space', modifiers: ['option'], label: `\u2325 ${msg('key.space')}` },
  { key: 'space', modifiers: ['cmd', 'shift'], label: `\u21E7\u2318 ${msg('key.space')}` },
  { key: 'space', modifiers: ['control'], label: `\u2303 ${msg('key.space')}` },
  { key: 'k', modifiers: ['cmd', 'option'], label: '\u2325\u2318 K' },
]

/**
 * What of the getting-started list in the empty panel is behind the user: a search run, a filter used, the actions
 * opened, or the list put away. Absent on an install that was set up before there was such a list: it is not shown one.
 */
export type Started = { searched?: boolean; filtered?: boolean; actions?: boolean; hidden?: boolean }

/**
 * `setupDone`: first-run setup was finished or skipped, and is not shown again. `setupAgain`: it was asked for again
 * in Settings, and the next panel opens on it. `tiles`: how many stand on a line of the grid. `pane`: the pane of
 * Settings that was open last.
 */
type Settings = { hotkey: number; setupDone: boolean; setupAgain?: boolean; started?: Started; tiles: number; pane?: string }

const file = () => join(trovePaths().dataDir, 'desktop.json')

export function loadSettings(): Settings {
  try {
    const parsed = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Settings>
    const hotkey = Number(parsed.hotkey)
    const tiles = Number(parsed.tiles)
    return { hotkey: hotkey >= 0 && hotkey < HOTKEY_PRESETS.length ? hotkey : 0, setupDone: parsed.setupDone === true, tiles: Number.isInteger(tiles) && tiles >= TILES.fewest && tiles <= TILES.most ? tiles : TILES.usual, ...(typeof parsed.pane === 'string' ? { pane: parsed.pane } : {}), ...(parsed.setupAgain === true ? { setupAgain: true } : {}), ...(parsed.started && typeof parsed.started === 'object' ? { started: parsed.started } : {}) }
  } catch {
    return { hotkey: 0, setupDone: false, tiles: TILES.usual }
  }
}

/**
 * Changes some of the settings, leaving the rest as the file has them: the panel and the settings window each write
 * their own. Writes atomically with mode 0600; the data dir (shared with the index) is kept at 0700.
 */
export function saveSettings(change: Partial<Settings>) {
  const settings = { ...loadSettings(), ...change }
  const dir = trovePaths().dataDir
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const tmp = `${file()}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, file())
}
