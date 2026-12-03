/**
 * Entry for the compiled `trove` binary (`bun build --compile`), which ships with a `native/` folder beside it.
 *
 * - @parcel/watcher loads its addon with require(`@parcel/watcher-${platform}-${arch}`) (and the libc, on Linux), which the compiler cannot
 *   follow: resolve that name to native/watcher.node.
 * - Xberg's addon needs its sibling dylibs, so it is built with --external and loaded from native/ through
 *   NAPI-RS's NAPI_RS_NATIVE_LIBRARY_PATH override.
 * - The extractor runs this same binary again with TROVE_EXTRACTOR_CHILD=1 (see core extract/extractor.ts), and OCR
 *   with TROVE_OCR_CHILD=1 (extract/ocr-xberg.ts),
 *   because a compiled binary cannot run xberg-child.ts from disk.
 */
import { readdirSync } from 'node:fs'
import Module from 'node:module'
import { join } from 'node:path'
import { nativeDir } from '@trove/core/paths'

const native = nativeDir()
const loader = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string }
const resolve = loader._resolveFilename
loader._resolveFilename = function (request, ...rest) {
  if (request.startsWith('@parcel/watcher-')) return join(native, 'watcher.node')
  return resolve.call(this, request, ...rest)
}
// Always set, not ??=: a daemon started by the desktop app inherits the app's value, which points at the GPUIX addon.
// One Xberg addon is shipped, named for its platform and C library.
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = join(native, readdirSync(native).find((f) => f.startsWith('xberg-node.') && f.endsWith('.node')) ?? 'xberg-node.node')

if (process.env.TROVE_EXTRACTOR_CHILD === '1') await import('@trove/core/extract/xberg-child')
else if (process.env.TROVE_OCR_CHILD === '1') await import('@trove/core/extract/ocr-child')
else await import('./main.ts')
