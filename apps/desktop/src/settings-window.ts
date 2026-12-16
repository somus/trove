// How the panel opens Trove's settings, which are a window of their own: the toolkit gives a process one window, so
// the settings are a second run of this program (main-settings.tsx).
import { join } from 'node:path'
import { COMPILED, trovePaths } from '@trove/core/paths'

/** Where the open settings window listens for a later launch. */
export const settingsSocket = () => join(trovePaths().dataDir, 'settings.sock')

/** The command that opens the settings on `pane`, or on the one they were left on. With a window open already, it brings that one forward and ends. */
export function settingsCommand(pane?: string): string[] {
  const args = ['--settings', ...(pane ? ['--pane', pane] : [])]
  return COMPILED ? [process.execPath, ...args] : [process.execPath, join(import.meta.dir, 'main-settings.tsx'), ...args]
}

/** What the Mac panel tells the settings window it started, on that window's socket: the shortcut is the panel's to register. */
export type ToSettings = { hotkey?: { label: string; registered: boolean }; appearance?: 'light' | 'dark' }
/** What that window asks of the panel, a word to a line of its output. */
export const CHANGE_HOTKEY = 'changeHotkey'
export const SHOW_SETUP = 'showSetup'

/** The command that opens the panel where it is a window of its own, on Linux and Windows. */
export const panelCommand = (): string[] => (COMPILED ? [process.execPath] : [process.execPath, join(import.meta.dir, 'main-window.tsx')])
