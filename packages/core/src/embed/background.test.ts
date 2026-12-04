import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backgroundEmbedder } from './background.ts'

let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

test('held, the model is not fetched or started, and a query falls back at once', async () => {
  dir = mkdtempSync(join(tmpdir(), 'trove-held-'))
  const logs: string[] = []
  let ready = 0
  const model = backgroundEmbedder(dir, (line) => logs.push(line), () => ready++, true, () => {}, true)
  await model.setMedia({ pictures: true, audio: false, video: false, transcripts: false })
  await Bun.sleep(300)
  expect(existsSync(join(dir, 'models'))).toBe(false)
  expect(logs).toEqual([])
  expect(ready).toBe(0)
  expect(model.ready()).toBe(false)
  expect(model.download()).toBeNull()
  expect(model.media('pictures').state).toBe('downloading')
  expect(model.embedder.embedQuery('budget')).rejects.toThrow('not ready')
  model.close()
})
