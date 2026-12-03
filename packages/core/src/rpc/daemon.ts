import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, renameSync, statSync } from 'node:fs'
import { trovePaths } from '../paths.ts'
import { type ConnectOptions, type EngineClient, connectEngine } from './client.ts'

export interface EnsureDaemonOptions {
  /**
   * argv that starts the daemon in the foreground, e.g.
   * [process.execPath, '/path/to/cli/src/main.ts', 'daemon'] in development or
   * [trovePath, 'daemon'] for a compiled binary. Only the caller knows which.
   */
  command: string[]
  /** Data directory; passed to the daemon as TROVE_DATA_DIR. Default trovePaths().dataDir. */
  dataDir?: string
  /** How long to wait for a spawned daemon to answer. Default: START_TIMEOUT_MS. */
  startTimeoutMs?: number
  client?: ConnectOptions
}

function noDaemon(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'ECONNREFUSED'
}

const MAX_LOG_BYTES = 10 * 1024 * 1024
/**
 * A daemon that has just been installed on Windows takes 12 to 20 s to answer on a machine that scans a new program
 * before it runs. One that fails to start has exited, which is seen at once, so the wait is only for a slow start.
 */
const START_TIMEOUT_MS = 60_000

/** Starts the daemon detached, its output appended to trove.log. `exit` is set once it has exited. */
function spawnDaemon(opts: EnsureDaemonOptions): { exit: string | null } {
  const paths = trovePaths(opts.dataDir)
  const [cmd, ...args] = opts.command
  if (!cmd) throw new Error('ensureDaemon: empty command')
  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 })
  // The log only grows while a daemon runs: one that has got large is put aside when the next daemon starts.
  try {
    if (statSync(paths.logFile).size > MAX_LOG_BYTES) renameSync(paths.logFile, `${paths.logFile}.1`)
  } catch {}
  const log = openSync(paths.logFile, 'a', 0o600)
  const state: { exit: string | null } = { exit: null }
  try {
    const child = spawn(cmd, args, {
      detached: true,
      // The daemon has no console on Windows, and neither it nor what it starts should open one.
      windowsHide: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, TROVE_DATA_DIR: paths.dataDir },
    })
    child.once('error', (err) => (state.exit = err.message))
    child.once('exit', (code, signal) => (state.exit = signal ? `signal ${signal}` : `code ${code}`))
    child.unref()
  } finally {
    closeSync(log)
  }
  return state
}

/**
 * Connects to the running daemon, or spawns one detached (output appended to
 * trove.log) and waits until its socket answers.
 */
export async function ensureDaemon(opts: EnsureDaemonOptions): Promise<EngineClient> {
  const paths = trovePaths(opts.dataDir)
  // A long-lived client starts the daemon again when it dies, at most once every 10 s.
  let lastSpawn = 0
  const client: ConnectOptions = {
    ...opts.client,
    onDown: () => {
      if (Date.now() - lastSpawn < 10_000) return
      lastSpawn = Date.now()
      try {
        spawnDaemon(opts)
      } catch {}
    },
  }
  try {
    return await connectEngine(paths.socketFile, client)
  } catch (err) {
    if (!noDaemon(err)) throw err
  }

  const child = spawnDaemon(opts)

  const startTimeoutMs = opts.startTimeoutMs ?? START_TIMEOUT_MS
  const deadline = Date.now() + startTimeoutMs
  while (Date.now() < deadline) {
    await Bun.sleep(100)
    // Connect first: if another process won a start race, our child exits but its daemon answers.
    try {
      return await connectEngine(paths.socketFile, client)
    } catch (err) {
      if (!noDaemon(err)) throw err
    }
    if (child.exit !== null) throw new Error(`trove daemon exited (${child.exit}) before it was ready; see ${paths.logFile}`)
  }
  throw new Error(`trove daemon did not start within ${startTimeoutMs} ms; see ${paths.logFile}`)
}
