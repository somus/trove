/**
 * Entry for `bun build --compile` on macOS.
 *
 * @gpuix/native 0.11.0 loads its platform addon with createRequire(import.meta.url),
 * which the compiler cannot follow, so a compiled binary fails with
 * "Cannot find native binding". The addon ships in native/ beside the executable, signed with the app:
 * built into the binary it would be written to the folder for temporary files before it is loaded, and a
 * notarised app may only load libraries that carry its own signature. NAPI-RS's override points at it
 * before the app (and @gpuix/native) is evaluated.
 */
import { dirname, join } from 'node:path'

// Always set, not ??=: a panel that an update opens inherits the daemon's value, which names another addon.
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = join(dirname(process.execPath), 'native', 'gpuix-native.node')
// Settings are a second run of this program: a process has one window.
if (process.argv.includes('--settings')) await import('./main-settings')
else await import('./main')
