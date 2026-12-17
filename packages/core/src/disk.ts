// What protects the index when the machine is off or lost is the disk's own encryption: the index holds the names
// and text of the user's files, and a key on the same disk would add nothing to that. So Trove says when the disk
// is not encrypted, and keeps what can be made again out of backups.

import { existsSync } from 'node:fs'

async function said(command: string[]): Promise<string | null> {
  try {
    const proc = Bun.spawn(command, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', windowsHide: true })
    const timer = setTimeout(() => proc.kill(), 10_000)
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    clearTimeout(timer)
    return code === 0 ? out : null
  } catch {
    return null
  }
}

/** What each system's answer means: true for an encrypted disk, false for one that is not, null when it does not say. */
export const readsAs = {
  darwin: (out: string) => (/FileVault is On/.test(out) ? true : /FileVault is Off/.test(out) ? false : null),
  // The kinds of every device under the folder's, one a line: `crypt` among them is LUKS or another dm-crypt layer.
  linux: (out: string) => (out.trim() ? /^crypt$/m.test(out) : null),
  // System.Volume.BitLockerProtection: 1 on, 3 being turned on, 6 on and locked; 2, 4 and 5 off, going off or suspended.
  win32: (out: string) => (/^[136]$/.test(out.trim()) ? true : /^[245]$/.test(out.trim()) ? false : null),
}

/** Whether the disk that holds `dir` is encrypted, or null where that cannot be told. */
export async function diskEncrypted(dir: string, platform: NodeJS.Platform = process.platform): Promise<boolean | null> {
  if (platform === 'darwin') return readsAs.darwin((await said(['/usr/bin/fdesetup', 'status'])) ?? '')
  if (platform === 'linux') {
    const device = (await said(['findmnt', '-no', 'SOURCE', '-T', dir]))?.trim().replace(/\[.*\]$/, '')
    return device?.startsWith('/dev/') ? readsAs.linux((await said(['lsblk', '-nso', 'TYPE', device])) ?? '') : null
  }
  if (platform === 'win32') {
    const drive = /^[a-z]:/i.exec(dir)?.[0]
    if (!drive) return null
    return readsAs.win32((await said(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Shell.Application).NameSpace('${drive}').Self.ExtendedProperty('System.Volume.BitLockerProtection')`])) ?? '')
  }
  return null
}

/**
 * Keeps `paths` out of Time Machine: the index, the pictures and text made from the files, the models and the log
 * can all be made or fetched again, and a backup of them is a second copy of the names and text of the user's
 * files, often on a disk that is not encrypted. The settings are not among them. Other systems have no such mark.
 */
export function excludeFromBackups(paths: string[], platform: NodeJS.Platform = process.platform): Promise<void> {
  const there = paths.filter((p) => existsSync(p))
  if (platform !== 'darwin' || !there.length) return Promise.resolve()
  return said(['/usr/bin/tmutil', 'addexclusion', ...there]).then(() => {})
}
