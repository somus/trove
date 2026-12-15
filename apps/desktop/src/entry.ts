/**
 * Entry for `bun build --compile`.
 *
 * @gpuix/native 0.11.0 loads its platform addon with createRequire(import.meta.url),
 * which the compiler cannot follow, so a compiled binary fails with
 * "Cannot find native binding". Embed the addon as a file asset and point
 * NAPI-RS's override at it before the app (and @gpuix/native) is evaluated.
 */
import addon from '@gpuix/native-darwin-arm64/gpuix-native.darwin-arm64.node' with { type: 'file' }

// Always set, not ??=: a panel that an update opens inherits the daemon's value, which names another addon.
process.env.NAPI_RS_NATIVE_LIBRARY_PATH = addon
// Settings are a second run of this program: a process has one window.
if (process.argv.includes('--settings')) await import('./main-settings')
else await import('./main')
