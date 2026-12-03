import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { receiveFile, resumePoint, sendFile } from './transfer.ts'

const dir = mkdtempSync(join(tmpdir(), 'trove-transfer-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** A stream between sender and receiver. `cutAfter` drops the connection once that many bytes have gone through. */
function pipe(cutAfter = Infinity, damage = false) {
  let buffered: number[] = []
  let sent = 0
  let ended = false
  let wake = () => {}
  const waitForData = () => new Promise<void>((r) => (wake = r))
  return {
    sentBytes: () => sent,
    end() {
      ended = true
      wake()
    },
    send: {
      async writeAll(data: number[]) {
        if (sent + data.length > cutAfter) {
          buffered.push(...data.slice(0, Math.max(0, cutAfter - sent)))
          ended = true
          wake()
          throw new Error('connection lost')
        }
        // Flip one byte somewhere in the body.
        if (damage && sent < 5000 && sent + data.length > 5000) data = data.map((b, i) => (i === 5000 - sent ? b ^ 1 : b))
        sent += data.length
        buffered.push(...data)
        wake()
      },
    },
    recv: {
      async read(limit: number) {
        while (!buffered.length && !ended) await waitForData()
        return buffered.splice(0, limit)
      },
      async readExact(size: number) {
        while (buffered.length < size && !ended) await waitForData()
        if (buffered.length < size) throw new Error('connection lost')
        return buffered.splice(0, size)
      },
    },
  }
}

async function transfer(source: string, part: string, cutAfter?: number, damage?: boolean) {
  const p = pipe(cutAfter, damage)
  const sending = sendFile(p.send, source, 'report.pdf', resumePoint(part)).then(
    () => p.end(),
    () => {},
  )
  const header = await receiveFile(p.recv, part)
  await sending
  return { header, sent: p.sentBytes() }
}

test('a file arrives whole, and one that is empty does too', async () => {
  const source = join(dir, 'a.bin')
  writeFileSync(source, randomBytes(700_000))
  const { header } = await transfer(source, join(dir, 'a.part'))
  expect(header).toMatchObject({ name: 'report.pdf', size: 700_000, offset: 0 })
  expect(readFileSync(join(dir, 'a.part')).equals(readFileSync(source))).toBe(true)
  expect(existsSync(join(dir, 'a.part.json'))).toBe(false)

  writeFileSync(join(dir, 'empty'), '')
  expect((await transfer(join(dir, 'empty'), join(dir, 'empty.part'))).header.size).toBe(0)
})

test('a transfer that was cut short continues from where it stopped', async () => {
  const source = join(dir, 'b.bin')
  const part = join(dir, 'b.part')
  writeFileSync(source, randomBytes(1_500_000))
  await expect(transfer(source, part, 600_000)).rejects.toThrow(/closed before/)
  const held = statSync(part).size
  expect(held).toBeGreaterThan(300_000)
  expect(resumePoint(part)).toMatchObject({ offset: held, size: 1_500_000 })
  const second = await transfer(source, part)
  expect(second.header.offset).toBe(held)
  // Only the rest crossed the connection.
  expect(second.sent).toBeLessThan(1_500_000 - held + 1000)
  expect(readFileSync(part).equals(readFileSync(source))).toBe(true)
})

test('a file that changed since the first attempt starts over', async () => {
  const source = join(dir, 'c.bin')
  const part = join(dir, 'c.part')
  writeFileSync(source, randomBytes(900_000))
  await expect(transfer(source, part, 400_000)).rejects.toThrow()
  writeFileSync(source, randomBytes(900_000))
  utimesSync(source, new Date(), new Date(Date.now() + 5000))
  const second = await transfer(source, part)
  expect(second.header.offset).toBe(0)
  expect(readFileSync(part).equals(readFileSync(source))).toBe(true)
})

test('a damaged file is thrown away, and a missing one is reported', async () => {
  const source = join(dir, 'd.bin')
  const part = join(dir, 'd.part')
  writeFileSync(source, randomBytes(300_000))
  await expect(transfer(source, part, undefined, true)).rejects.toThrow(/damaged/)
  expect(existsSync(part)).toBe(false)
  expect(resumePoint(part)).toBeNull()
  await expect(transfer(join(dir, 'nothing-here'), part)).rejects.toThrow(/not there/)
  await expect(transfer(dir, part)).rejects.toThrow(/not there/)
})
