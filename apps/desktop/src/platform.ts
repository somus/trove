/** What differs between the Mac app and the others in the words and keys of the panel. */
import type { KeyEvent } from '@gpuix/react'
import { msg } from './i18n'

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
/**
 * A message's address in the form this system's mail application takes. A result holds the standard `mid:` form,
 * the same on every device; Mail on a Mac answers only its own, with the ID in angle brackets.
 */
export function mailAppLink(link: string, platform: NodeJS.Platform = process.platform): string {
  const m = /^(?:mid:|message:\/\/)(.+)$/i.exec(link)
  if (!m) return link
  const id = decodeURIComponent(m[1]!).replace(/^<|>$/g, '')
  return platform === 'darwin' ? `message://${encodeURIComponent(`<${id}>`)}` : `mid:${encodeURIComponent(id)}`
}

export const caps = (label: string): string => (process.platform === 'win32' ? sentenceCase(label) : label)
/**
 * The shortcut on Windows and Linux, where the system holds it and not Trove. Windows has one from the installer, on
 * the Start menu entry. On Linux there is none until the person binds a key to `command` in the desktop's settings:
 * the one place the interface shows a command, as it is what has to be entered there.
 */
export const SHORTCUT_ELSEWHERE: { title: string; detail: string; command?: string } =
  process.platform === 'win32'
    ? { title: [msg('key.ctrl'), msg('key.shift'), msg('key.space')].join('+'), detail: msg('shortcut.detail') }
    : { title: msg('shortcut.none'), detail: msg('shortcut.detail'), command: `${process.execPath} --toggle` }
/** The modifier of the panel's shortcuts: Command on a Mac, Control elsewhere. */
export const mod = (event: KeyEvent): boolean => (MAC ? event.modifiers?.cmd : event.modifiers?.ctrl) ?? false
/** A shortcut as the footer shows it: keys('⇧', 'C') is ⌘⇧C or Ctrl+Shift+C. */
export const keys = (...parts: string[]): string => (MAC ? `⌘${parts.join('')}` : [msg('key.ctrl'), ...parts.map((p) => (p === '⇧' ? msg('key.shift') : p === '↵' ? msg('key.enter') : p))].join('+'))
