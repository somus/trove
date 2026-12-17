import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markFromElsewhere, runsWhenOpened, safeName, sizeLimit } from './received.ts'
import { receiveFile, sendFile, TransferRefused } from './transfer.ts'

describe('a file from another device', () => {
  test('is saved under a name with no folders, streams or device names in it', () => {
    expect(safeName('notes.md')).toBe('notes.md')
    expect(safeName('../../.ssh/authorized_keys')).toBe('authorized_keys')
    expect(safeName('C:\\Users\\me\\run.bat')).toBe('run.bat')
    expect(safeName('report.pdf:hidden.exe')).toBe('report.pdf_hidden.exe')
    expect(safeName('report.pdf. . ')).toBe('report.pdf')
    expect(safeName('a\u0000b\nc.txt')).toBe('abc.txt')
    expect(safeName('NUL.txt')).toBe('_NUL.txt')
    expect(safeName('..')).toBe('file')
    expect(safeName('')).toBe('file')
    expect(safeName('COM\u00b9.txt')).toBe('_COM\u00b9.txt')
    // Nothing that turns the letters around, so that this cannot read as report-exe.pdf.
    expect(safeName('report-\u202efdp.exe')).toBe('report-fdp.exe')
    // Short enough for every system in bytes, with the extension kept and no dot or space left at the end.
    expect(safeName(`${'x'.repeat(500)}.pdf`)).toBe(`${'x'.repeat(236)}.pdf`)
    const wide = safeName(`${'\u6587'.repeat(200)}.pdf`)
    expect(Buffer.byteLength(wide)).toBeLessThanOrEqual(240)
    expect(wide.endsWith('.pdf')).toBe(true)
    expect(safeName(`${'x'.repeat(239)} ${'y'.repeat(9)}`)).toBe(`${'x'.repeat(239)}`)
  })

  test('is known for what it would run', () => {
    for (const name of ['a.bat', 'a.LNK', 'a.command', 'a.terminal', 'a.desktop', 'a.AppImage', 'a.jar', 'a.hta', 'a.ps1']) expect(runsWhenOpened(name)).toBe(true)
    for (const name of ['a.pdf', 'a.md', 'a.docx', 'a.png', 'a', 'bat']) expect(runsWhenOpened(name)).toBe(false)
  })

  test('is taken only up to what the disk has and near the size it was listed with', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-received-'))
    const free = sizeLimit(dir, null)
    expect(free).toBeGreaterThan(0)
    expect(sizeLimit(dir, 1000)).toBe(Math.min(free, 1000 + 256 * 1024 ** 2))
    expect(sizeLimit(dir, 1024 ** 3)).toBe(Math.min(free, 2 * 1024 ** 3))
    expect(sizeLimit(join(dir, 'missing'), 10)).toBe(10 + 256 * 1024 ** 2)
    // What other copies have still to take is not promised to this one too.
    expect(sizeLimit(dir, null, 1024 ** 3)).toBeLessThan(free)
    expect(sizeLimit(dir, null, Number.MAX_SAFE_INTEGER)).toBe(0)
  })

  test.if(process.platform === 'darwin')('is marked for the system as having come from elsewhere', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'trove-received-')), 'a.txt')
    writeFileSync(file, 'x')
    markFromElsewhere(file)
    expect(spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', file]).stdout.toString()).toMatch(/^0083;[0-9a-f]+;Trove;/)
  })

  test('is refused before a byte of it is written when it says it is too large', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-received-'))
    const [from, part] = [join(dir, 'big.bin'), join(dir, 'big.part')]
    writeFileSync(from, Buffer.alloc(5000, 1))
    const sent: number[] = []
    await sendFile({ writeAll: async (data) => void sent.push(...data) }, from, 'big.bin', null)
    let at = 0
    const take = (n: number) => sent.slice(at, (at += n))
    const recv = { read: async (limit: number) => take(limit), readExact: async (size: number) => take(size) }
    await expect(receiveFile(recv, part, undefined, 4999)).rejects.toThrow(TransferRefused)
    expect(await Bun.file(part).exists()).toBe(false)
    at = 0
    expect(await receiveFile(recv, part, undefined, 5000)).toMatchObject({ size: 5000 })
  })
})
