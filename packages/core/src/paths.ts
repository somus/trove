import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import type { TrovePaths } from './types.ts'

/** On Linux the XDG data folder, on Windows the user's local application data. */
const defaultDataDir = (env: Record<string, string | undefined>): string =>
  process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support', 'Trove')
    : process.platform === 'win32'
      ? join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Trove')
      : join(env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'trove')

/** Data locations. TROVE_DATA_DIR overrides the default, which tests rely on. */
export function trovePaths(dataDir = process.env.TROVE_DATA_DIR): TrovePaths {
  const dir = dataDir ?? defaultDataDir(process.env)
  return {
    dataDir: dir,
    dbFile: join(dir, 'index.db'),
    socketFile: join(dir, 'core.sock'),
    modelsDir: join(dir, 'models'),
    logFile: join(dir, 'trove.log'),
  }
}

/** Whether this is a binary made by `bun build --compile`: its entry is in Bun's own filesystem, `B:\\~BUN` on Windows. */
export const COMPILED = Bun.main.startsWith('/$bunfs/') || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(Bun.main)

/** argv that runs one of the CLI's commands with the same runtime and entry point as this process. */
export const troveCommand = (command: string): string[] => (COMPILED ? [process.execPath, command] : [process.execPath, Bun.main, command])

/**
 * What a trove started by another program needs in its environment to use this data folder: nothing for the default one.
 * The default is the one without XDG_DATA_HOME, which MCP clients do not pass on to the servers they start.
 */
export function dataDirEnv(dataDir: string): Record<string, string> {
  const dir = resolve(dataDir)
  return dir === defaultDataDir({}) ? {} : { TROVE_DATA_DIR: dir }
}

/** Where the Debian package puts the programs. */
export const PACKAGE_DIR = '/usr/lib/trove'

/**
 * Whether this trove came as the system's package: apt put it there and apt replaces it, so it does not install
 * releases itself.
 */
export const PACKAGED = COMPILED && process.platform === 'linux' && dirname(process.execPath) === PACKAGE_DIR

const repoRoot = resolve(import.meta.dir, '..', '..', '..')

/**
 * Directory holding built native artifacts (dylibs and helper executables).
 * Order: TROVE_NATIVE_DIR, `native/` next to the compiled executable, then `<repo>/native/bin`.
 */
export function nativeDir(): string {
  if (process.env.TROVE_NATIVE_DIR) return process.env.TROVE_NATIVE_DIR
  const beside = join(dirname(process.execPath), 'native')
  if (existsSync(beside)) return beside
  return join(repoRoot, 'native', 'bin')
}

/**
 * For a child that loads Xberg's addon from a build. Its ONNX Runtime for musl needs a newer C++ library than Alpine
 * has, and its package brings one, shipped in native/: the child finds it there.
 */
export function addonEnv(): Record<string, string> {
  if (!COMPILED || process.platform !== 'linux') return {}
  return { LD_LIBRARY_PATH: [nativeDir(), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') }
}

/** Absolute path of one native artifact, e.g. nativePath('libsqlite3-trove.dylib'). Throws if missing. */
export function nativePath(name: string): string {
  const p = join(nativeDir(), name)
  if (!existsSync(p)) throw new Error(`native artifact missing: ${p} (run \`bun run build:native\`)`)
  return p
}

/**
 * Development-only vendored downloads (llama.cpp builds, model files). A compiled binary (the packaged app) uses
 * them only when TROVE_VENDOR_DIR is set, and otherwise downloads into the data directory.
 */
export function vendorDir(): string | null {
  if (process.env.TROVE_VENDOR_DIR) return process.env.TROVE_VENDOR_DIR
  if (COMPILED) return null
  return join(repoRoot, '.vendor')
}
