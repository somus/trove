/** What differs between the Mac app and the others in the words and keys of the panel. */
import type { KeyEvent } from '@gpuix/react'

export const MAC = process.platform === 'darwin'

/** Names that keep their capital in a label wherever they stand. */
const NAMES = new Set(['Trove', 'Finder', 'File', 'Explorer', 'Manager', 'Quick', 'Look', 'Tailscale', 'GitHub', 'Mac', 'PDFs', 'Downloads'])
/** A label written in title case ("Add Folder…") as Windows writes one: "Add folder…". Names and words in capitals stay. */
export const sentenceCase = (label: string): string =>
  label
    .split(' ')
    .map((word, i) => (i === 0 || !/^[A-Z][a-z]/.test(word) || NAMES.has(word.replace(/[^A-Za-z]/g, '')) ? word : word[0]!.toLowerCase() + word.slice(1)))
    .join(' ')
/**
 * A button, menu item or tab as this system writes it: title case on macOS and Linux, sentence case on Windows
 * (docs/copy.md). Labels are written in title case in the code.
 */
export const caps = (label: string): string => (process.platform === 'win32' ? sentenceCase(label) : label)
/** "this Mac" in a sentence. */
export const MACHINE = MAC ? 'Mac' : 'computer'
/** "Start Trove at login": the system's own words for it. */
export const AT_LOGIN = MAC ? 'at login' : 'when you sign in'
export const FILE_MANAGER = MAC ? 'Finder' : process.platform === 'win32' ? 'File Explorer' : 'File Manager'
/** Where the key that opens the panel is set on Linux and Windows, said in place of the key: the system holds it, not Trove. */
export const HOTKEY_ELSEWHERE = process.platform === 'win32' ? 'Ctrl+Shift+Space, set in the properties of the Trove shortcut in the Start menu' : 'Bind a key to "trove-app --toggle" in your keyboard settings'
/** The modifier of the panel's shortcuts: Command on a Mac, Control elsewhere. */
export const mod = (event: KeyEvent): boolean => (MAC ? event.modifiers?.cmd : event.modifiers?.ctrl) ?? false
/** A shortcut as the footer shows it: keys('⇧', 'C') is ⌘⇧C or Ctrl+Shift+C. */
export const keys = (...parts: string[]): string => (MAC ? `⌘${parts.join('')}` : ['Ctrl', ...parts.map((p) => (p === '⇧' ? 'Shift' : p === '↵' ? 'Enter' : p))].join('+'))
