import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diskEncrypted, excludeFromBackups, readsAs } from './disk.ts'

test('each system says in its own words whether the disk is encrypted', () => {
  expect(readsAs.darwin('FileVault is On.\n')).toBe(true)
  expect(readsAs.darwin('FileVault is Off.\n')).toBe(false)
  expect(readsAs.darwin('')).toBeNull()
  expect(readsAs.linux('lvm\ncrypt\npart\ndisk\n')).toBe(true)
  expect(readsAs.linux('part\ndisk\n')).toBe(false)
  expect(readsAs.linux('')).toBeNull()
  for (const on of ['1', '3', '6\r\n']) expect(readsAs.win32(on)).toBe(true)
  for (const off of ['2', '4', '5']) expect(readsAs.win32(off)).toBe(false)
  for (const unknown of ['', '0', 'error']) expect(readsAs.win32(unknown)).toBeNull()
})

test('the disk of this machine is asked about without an error', async () => {
  expect([true, false, null]).toContain(await diskEncrypted(tmpdir()))
  expect(await diskEncrypted(tmpdir(), 'freebsd')).toBeNull()
})

test.if(process.platform === 'darwin')('what can be made again is kept out of Time Machine, and what is not there is passed over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trove-backup-'))
  const [kept, out] = [join(dir, 'settings.json'), join(dir, 'index.db')]
  writeFileSync(kept, '{}')
  writeFileSync(out, 'x')
  await excludeFromBackups([out, join(dir, 'missing')])
  const marked = (file: string) => spawnSync('/usr/bin/xattr', [file]).stdout.toString().includes('com_apple_backup_excludeItem')
  expect(marked(out)).toBe(true)
  expect(marked(kept)).toBe(false)
})
