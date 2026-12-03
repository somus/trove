/** What differs between the Mac app and the others in the words and keys of the panel. */
import type { KeyEvent } from '@gpuix/react'

export const MAC = process.platform === 'darwin'
/** "this Mac" in a sentence. */
export const MACHINE = MAC ? 'Mac' : 'computer'
export const FILE_MANAGER = MAC ? 'Finder' : process.platform === 'win32' ? 'File Explorer' : 'the file manager'
/** The modifier of the panel's shortcuts: Command on a Mac, Control elsewhere. */
export const mod = (event: KeyEvent): boolean => (MAC ? event.modifiers?.cmd : event.modifiers?.ctrl) ?? false
/** A shortcut as the footer shows it: keys('⇧', 'C') is ⌘⇧C or Ctrl+Shift+C. */
export const keys = (...parts: string[]): string => (MAC ? `⌘${parts.join('')}` : ['Ctrl', ...parts.map((p) => (p === '⇧' ? 'Shift' : p === '↵' ? 'Enter' : p))].join('+'))
