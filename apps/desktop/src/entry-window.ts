/**
 * Entry for `bun build --compile` on Linux and Windows. As on macOS (entry.ts) the compiler cannot follow how
 * @gpuix/native loads its addon. Here the addon is not embedded: the build is made on another machine, which does not
 * have the addon of the target among its packages, so it is shipped in native/ beside the executable.
 */
import { dirname, join } from 'node:path'

// Always set, not ??=: a panel that an update opens inherits the daemon's value, which names another addon.
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = join(dirname(process.execPath), 'native', 'gpuix-native.node')
// Settings are a second run of this program: a process has one window.
if (process.argv.includes('--settings')) await import('./main-settings')
else await import('./main-window')
