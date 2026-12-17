// One file over one stream, from the device that has it to the one that asked:
//   4 bytes   length of the header, big endian
//   header    JSON: {name, size, mtime, offset} or {error}
//   bytes     the file from `offset` to its end
//   32 bytes  SHA-256 of the whole file
// The receiver writes to a `.part` file and notes the file's size and mtime beside it. Asking again with those
// continues from where the part ends; if the file has changed since, the sender starts over from 0.

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'

const CHUNK = 256 * 1024
const MAX_HEADER_BYTES = 64 * 1024

export interface FileHeader {
  name: string
  size: number
  /** Unix milliseconds. */
  mtime: number
  /** Where in the file the bytes that follow start. */
  offset: number
}

/** The other device said no, or sent something wrong. Asking again would get the same answer. */
export class TransferRefused extends Error {}

/** What a receiver already holds of a file. */
export interface ResumePoint {
  offset: number
  size: number
  mtime: number
}

interface Send {
  writeAll(data: number[]): Promise<void>
}
interface Recv {
  read(limit: number): Promise<number[]>
  readExact(size: number): Promise<number[]>
}

function frame(header: FileHeader | { error: string }): number[] {
  const body = Buffer.from(JSON.stringify(header))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  return [...length, ...body]
}

export const sendError = (send: Send, message: string) => send.writeAll(frame({ error: message }))

/**
 * Sends `path`. `have` is what the asking device says it holds, from the request: nothing in it is trusted. Throws
 * only once the file is on its way; a file that cannot be opened is reported to the asker, and the answer is false.
 */
export async function sendFile(send: Send, path: string, name: string, have: Partial<ResumePoint> | null): Promise<boolean> {
  const file = await open(path, 'r').catch(() => null)
  const stat = await file?.stat().catch(() => null)
  if (!file || !stat?.isFile()) {
    await file?.close()
    await sendError(send, 'that file is not there any more')
    return false
  }
  try {
    const [size, mtime] = [stat.size, Math.floor(stat.mtimeMs)]
    const resumes = have?.size === size && have.mtime === mtime && Number.isInteger(have.offset) && have.offset! > 0 && have.offset! <= size
    const offset = resumes ? have.offset! : 0
    await send.writeAll(frame({ name, size, mtime, offset }))
    // The hash covers the whole file, so the part the receiver already has is read here too, and not sent.
    const hash = createHash('sha256')
    const buf = Buffer.alloc(CHUNK)
    for (let pos = 0; pos < size; ) {
      const { bytesRead } = await file.read(buf, 0, Math.min(CHUNK, size - pos), pos)
      if (!bytesRead) throw new Error('the file changed while it was being sent')
      hash.update(buf.subarray(0, bytesRead))
      if (pos + bytesRead > offset) await send.writeAll([...buf.subarray(Math.max(0, offset - pos), bytesRead)])
      pos += bytesRead
    }
    await send.writeAll([...hash.digest()])
    return true
  } finally {
    await file.close()
  }
}

const noteOf = (part: string) => `${part}.json`

/** What `part` holds of a file whose transfer was cut short, to ask for the rest. */
export function resumePoint(part: string): ResumePoint | null {
  try {
    const note = JSON.parse(readFileSync(noteOf(part), 'utf8')) as { size: number; mtime: number }
    return { offset: statSync(part).size, size: note.size, mtime: note.mtime }
  } catch {
    return null
  }
}

/**
 * Receives a file into `part`. If the connection drops, what arrived stays for the next attempt. Returns once the
 * whole file is there and its hash is the sender's. A file that says it is larger than `maxSize` is not started.
 */
export async function receiveFile(recv: Recv, part: string, progress?: (received: number, size: number) => void, maxSize = Number.MAX_SAFE_INTEGER): Promise<FileHeader> {
  const length = Buffer.from(await recv.readExact(4)).readUInt32BE()
  if (length > MAX_HEADER_BYTES) throw new TransferRefused('malformed reply')
  const header = JSON.parse(Buffer.from(await recv.readExact(length)).toString('utf8')) as Partial<FileHeader> & { error?: unknown }
  if (header.error !== undefined) throw new TransferRefused(String(header.error).slice(0, 200))
  const { name, size, mtime, offset } = header
  const held = existsSync(part) ? statSync(part).size : 0
  if (typeof name !== 'string' || !Number.isInteger(size) || !Number.isInteger(offset) || typeof mtime !== 'number' || size! < 0 || offset! < 0 || offset! > Math.min(size!, held)) {
    throw new TransferRefused('malformed reply')
  }
  if (size! > maxSize) throw new TransferRefused('the file is larger than this device will take')
  writeFileSync(noteOf(part), JSON.stringify({ size, mtime }))
  const file = await open(part, offset! > 0 ? 'r+' : 'w')
  try {
    await file.truncate(offset!)
    for (let pos = offset!; pos < size!; ) {
      const data = await recv.read(Math.min(CHUNK, size! - pos))
      if (!data.length) throw new Error('the connection closed before the file was complete')
      await file.write(Buffer.from(data), 0, data.length, pos)
      pos += data.length
      progress?.(pos, size!)
    }
  } finally {
    await file.close()
  }
  const theirs = Buffer.from(await recv.readExact(32))
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(part)) hash.update(chunk as Buffer)
  if (!hash.digest().equals(theirs)) {
    discardPart(part)
    throw new TransferRefused('the file arrived damaged')
  }
  rmSync(noteOf(part), { force: true })
  return { name, size: size!, mtime, offset: offset! }
}

export function discardPart(part: string): void {
  rmSync(part, { force: true })
  rmSync(noteOf(part), { force: true })
}
