// BSD file flags (st_flags), which Node's fs.Stats does not expose. Read with lstat(2) through bun:ffi on macOS.
import { dlopen, FFIType } from 'bun:ffi'

/** Set on iCloud "Optimize Storage" placeholders: the bytes live in the cloud and reading them downloads the file. */
export const SF_DATALESS = 0x40000000

// struct stat on Darwin with 64-bit inodes (the only layout on arm64): st_flags is the uint32 at byte 116 of 144.
const STAT_SIZE = 144
const ST_FLAGS_OFFSET = 116

const libc =
  process.platform === 'darwin'
    ? dlopen('/usr/lib/libSystem.B.dylib', { lstat: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } }).symbols
    : null
const buf = new Uint8Array(STAT_SIZE)
const view = new DataView(buf.buffer)
const encoder = new TextEncoder()

/** st_flags of `path` without following a final symlink; 0 when unknown (other platforms, or lstat failed). */
export function fileFlags(path: string): number {
  if (!libc) return 0
  const cpath = encoder.encode(`${path}\0`)
  if (libc.lstat(cpath, buf) !== 0) return 0
  return view.getUint32(ST_FLAGS_OFFSET, true)
}

export interface FastStat {
  size: number
  mtimeMs: number
  birthtimeMs: number
  inode: number
  flags: number
}

// Offsets in the same struct: st_ino 8, st_mtimespec 48, st_birthtimespec 80 (seconds then nanoseconds, 8 bytes each), st_size 96.
const ms = (at: number) => Number(view.getBigInt64(at, true)) * 1000 + Number(view.getBigInt64(at + 8, true)) / 1e6

/**
 * Size, times, inode and flags from one lstat(2) call, for the walk, which would otherwise stat every file twice.
 * Null where the struct layout is not known (other platforms); throws like lstatSync when the file cannot be read.
 */
export function lstatFast(path: string): FastStat | null {
  if (!libc) return null
  if (libc.lstat(encoder.encode(`${path}\0`), buf) !== 0) throw Object.assign(new Error(`lstat failed: ${path}`), { code: 'ENOENT' })
  return {
    size: Number(view.getBigInt64(96, true)),
    mtimeMs: ms(48),
    birthtimeMs: ms(80),
    inode: Number(view.getBigUint64(8, true)),
    flags: view.getUint32(ST_FLAGS_OFFSET, true),
  }
}
