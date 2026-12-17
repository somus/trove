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
/** What encrypts the disk, in the system's own name for it. */
export const DISK_ENCRYPTION = MAC ? 'FileVault' : process.platform === 'win32' ? 'BitLocker' : 'disk encryption'
export const FILE_MANAGER = MAC ? 'Finder' : process.platform === 'win32' ? 'File Explorer' : 'File Manager'
/**
 * The shortcut on Windows and Linux, where the system holds it and not Trove. Windows has one from the installer, on
 * the Start menu entry. On Linux there is none until the person binds a key to `command` in the desktop's settings:
 * the one place the interface shows a command, as it is what has to be entered there.
 */
export const SHORTCUT_ELSEWHERE: { title: string; detail: string; command?: string } =
  process.platform === 'win32'
    ? { title: 'Ctrl+Shift+Space', detail: "Windows keeps this shortcut on the Trove entry in the Start menu. To change it, open that entry's properties." }
    : { title: 'No shortcut yet', detail: 'In your keyboard settings, add a custom shortcut that runs the Trove command. Copy it from here.', command: `${process.execPath} --toggle` }
/** The modifier of the panel's shortcuts: Command on a Mac, Control elsewhere. */
export const mod = (event: KeyEvent): boolean => (MAC ? event.modifiers?.cmd : event.modifiers?.ctrl) ?? false
/** A shortcut as the footer shows it: keys('⇧', 'C') is ⌘⇧C or Ctrl+Shift+C. */
export const keys = (...parts: string[]): string => (MAC ? `⌘${parts.join('')}` : ['Ctrl', ...parts.map((p) => (p === '⇧' ? 'Shift' : p === '↵' ? 'Enter' : p))].join('+'))
