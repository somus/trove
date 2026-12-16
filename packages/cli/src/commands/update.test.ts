import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lockUpdate } from './update.ts'

describe('lockUpdate', () => {
  test.skipIf(process.platform === 'win32')('a second update is refused while another process installs one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-lock-'))
    const other = Bun.spawn(['sleep', '30'])
    writeFileSync(join(dir, 'update.lock'), String(other.pid))
    expect(() => lockUpdate(dir)).toThrow(`another update is being installed (pid ${other.pid})`)
    other.kill()
    await other.exited
    // The process is gone: what it left is taken over, and let go of when this one is done.
    const unlock = lockUpdate(dir)
    expect(existsSync(join(dir, 'update.lock'))).toBe(true)
    unlock()
    expect(existsSync(join(dir, 'update.lock'))).toBe(false)
  })
})
