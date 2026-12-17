// A file copied from another device of the group. That device may have been stolen or taken over, so what it says
// of the file is not trusted: the name comes from what this device listed, the file is marked for the system as
// having come from elsewhere, and a kind that runs when opened is never opened for the user.

import { spawnSync } from 'node:child_process'
import { statfsSync, writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'

/** Kept free on the disk whatever another device sends. */
const RESERVE_BYTES = 1024 ** 3
/** How far a file may have grown since it was listed. */
const GROWTH_BYTES = 256 * 1024 ** 2

/**
 * Extensions that start a program, a script or a link to one when the file is opened, on any of the three systems.
 * The system's own check (Gatekeeper, SmartScreen) is the wider net; this is what Trove will not open by itself.
 */
const RUNS = new Set(
  (
    'exe com bat cmd ps1 psm1 vbs vbe js jse wsf wsh msi msp msix appx scr hta cpl lnk pif reg jar url scf inf application appref-ms gadget chm ' +
    'sh bash zsh fish csh ksh command terminal tool app pkg mpkg workflow action scpt scptd applescript osax fileloc inetloc webloc ' +
    'msc xll library-ms settingcontent-ms diagcab appinstaller msixbundle appxbundle iso img vhd vhdx cab wsc sct ps1xml mht jnlp docm xlsm pptm ' +
    'desktop appimage run deb rpm py pyw pl rb php'
  ).split(' '),
)

/** The longest name in bytes: every system takes 255. */
const MAX_NAME_BYTES = 240

/** The start of `text` that fits in `bytes` of UTF-8, without half a character. */
function fitting(text: string, bytes: number): string {
  let out = ''
  for (const ch of text) {
    if (Buffer.byteLength(out + ch) > bytes) break
    out += ch
  }
  return out
}

/**
 * A name safe to save under on every system: no folders, no control characters, none that are not seen or that
 * turn the letters around (so that `exe.pdf` cannot read as another kind), nothing Windows reads as a stream or
 * a device, and short enough with its extension kept.
 */
export function safeName(name: string): string {
  const last = basename(name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').replaceAll('\\', '/')).replace(/[<>:"|?*]/g, '_')
  const ext = fitting(extname(last), 32)
  const clean = (fitting(last.slice(0, last.length - extname(last).length), MAX_NAME_BYTES - Buffer.byteLength(ext)) + ext).replace(/[. ]+$/, '')
  if (!clean || clean === '.' || clean === '..') return 'file'
  return /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[\d\u00b9\u00b2\u00b3])(\.|$)/i.test(clean) ? `_${clean}` : clean
}

/** Whether opening the file would run it, going by its name. */
export const runsWhenOpened = (path: string): boolean => RUNS.has(extname(path).slice(1).toLowerCase())

/**
 * Marks a file as having come from another machine, so the system checks it before running it: the quarantine
 * attribute on macOS, the zone mark on Windows. Linux has no such mark. A failure is not one of the copy.
 */
export function markFromElsewhere(path: string, platform: NodeJS.Platform = process.platform): void {
  try {
    if (platform === 'darwin') spawnSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0083;${Math.floor(Date.now() / 1000).toString(16)};Trove;`, path], { stdio: 'ignore' })
    if (platform === 'win32') writeFileSync(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n')
  } catch {}
}

/**
 * The most bytes to take for one file: what the disk has beyond a reserve and, when the file is listed, not much
 * more than the size it was listed with. `owed` is what the copies under way have still to take: the room is not
 * promised twice.
 */
export function sizeLimit(dir: string, listed: number | null, owed = 0): number {
  let free = Number.MAX_SAFE_INTEGER
  try {
    const fs = statfsSync(dir)
    free = Math.max(0, fs.bavail * fs.bsize - RESERVE_BYTES - owed)
  } catch {}
  return listed === null ? free : Math.min(free, Math.max(listed * 2, listed + GROWTH_BYTES))
}
