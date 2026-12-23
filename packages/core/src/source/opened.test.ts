import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Item } from '../types.ts'
import { openedFiles } from './opened.ts'

test('the files opened longest ago go once the limit is passed, whatever else lies in the folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trove-opened-'))
  const opened = openedFiles(join(root, 'opened'), 25)
  const keep = (id: number, title: string) => {
    const fetched = join(root, `fetched-${id}`)
    writeFileSync(fetched, 'x'.repeat(10))
    return opened.keep({ id, sourceId: 1, title, version: '1' } as Item, fetched)
  }
  const first = keep(1, 'a.txt')
  // What a file manager leaves behind is neither counted nor in the way.
  writeFileSync(join(root, 'opened', '.DS_Store'), 'x')
  writeFileSync(join(dirname(dirname(first)), '.DS_Store'), 'x')
  writeFileSync(join(dirname(first), '.DS_Store'), 'x'.repeat(3))
  await Bun.sleep(20)
  const second = keep(2, 'b.txt')
  expect([first, second].map(existsSync)).toEqual([true, true])
  await Bun.sleep(20)
  const third = keep(3, '../c.txt')
  expect(third.startsWith(join(root, 'opened', '1'))).toBe(true)
  expect([first, second, third].map(existsSync)).toEqual([false, true, true])
  opened.forget(1)
  expect(existsSync(second)).toBe(false)
})
