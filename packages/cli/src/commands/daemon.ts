import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findTailnetAddress } from '@trove/core/p2p/tailscale'
import { COMPILED, PACKAGED, trovePaths } from '@trove/core/paths'
import { rotateLog, serveEngine } from '@trove/core/rpc/index'
import type { Engine } from '@trove/core/types'
import { VERSION } from '@trove/core/version'
import { loadCreateEngine, loadPlugins } from '../engine-loader.ts'
import { clean } from '../format.ts'
import { runningEngine } from './shared.ts'

export async function runDaemon(): Promise<void> {
  const paths = trovePaths()
  // Lines for trove.log that say when and why a daemon ended. A daemon that is killed outright (SIGKILL, out of
  // memory) cannot write one, so it leaves a state file behind, refreshed every minute, for the next start to report.
  const note = (message: string) => console.error(`[trove] ${new Date().toISOString()} daemon ${message}`)
  /**
   * `trove update --background` from the build this daemon is, which stops the daemon when it installs: it is
   * started on its own, and what it says goes to update.log. As a systemd service the daemon is stopped with
   * everything it started, so there the command runs in a scope of its own.
   */
  const installUpdate = async () => {
    const log = join(paths.dataDir, 'update.log')
    // Bun writes over a file from its start and leaves the rest: what an earlier update said would stay.
    writeFileSync(log, '', { mode: 0o600 })
    const scope = process.platform === 'linux' && process.env.INVOCATION_ID && Bun.which('systemd-run') ? ['systemd-run', '--user', '--scope', '--quiet', '--collect'] : []
    const proc = Bun.spawn([...scope, process.execPath, 'update', '--background'], { stdin: 'ignore', stdout: 'ignore', stderr: Bun.file(log), windowsHide: true, detached: true })
    proc.unref()
    const code = await proc.exited
    if (code !== 0) throw new Error((await Bun.file(log).text().catch(() => '')).trim().split('\n').at(-1)?.replace(/^trove: /, '') || `trove update exited with ${code}`)
  }
  // One that cannot start says so in the same way: the error would otherwise be in the log without its time.
  const stateFile = join(paths.dataDir, 'daemon.state')
  const didNotStart = (err: unknown): never => {
    note(`did not start: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
  // The socket first: it is this daemon's claim to the data directory. One started at the same moment is refused
  // there, before it opens the database. Requests that arrive meanwhile wait for the engine.
  const made = Promise.withResolvers<Engine>()
  let stopping = false
  const stop = async (reason: string, callShutdown: boolean) => {
    if (stopping) return
    stopping = true
    note(`stopping: ${reason}`)
    try {
      if (callShutdown) await (await made.promise).shutdown()
    } finally {
      await server.close()
      rmSync(stateFile, { force: true })
      process.exit(0)
    }
  }
  const existing = await runningEngine().catch(didNotStart)
  if (existing) {
    existing.close()
    didNotStart(new Error(`a trove daemon is already running (${paths.socketFile})`))
  }
  const server = await serveEngine(made.promise, paths.socketFile, {
    // A `shutdown` request has already shut the engine down; only close and exit.
    onShutdown: () => void stop('shutdown request', false),
    // What was asked for stays out: a search's words are not the log's to keep.
    onFailure: (method, message) => note(`request ${method} failed: ${clean(message)}`),
  }).catch(didNotStart)
  const core = await (async () => {
    const createEngine = await loadCreateEngine()
    // A build can put a release in its own place; a checkout is updated with git.
    return createEngine({ dataDir: paths.dataDir, plugins: await loadPlugins(), tailnet: findTailnetAddress, ...(PACKAGED ? { packaged: true } : COMPILED ? { installUpdate } : {}) })
  })().catch(async (err) => {
    made.reject(err)
    // Those that asked while it was starting are told before it goes.
    await server.close()
    return didNotStart(err)
  })
  made.resolve(core)
  const startedAt = new Date().toISOString()
  const beat = () => {
    const state = { pid: process.pid, startedAt, seenAt: new Date().toISOString(), memoryMb: Math.round(process.memoryUsage.rss() / 1e6) }
    try {
      writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 })
    } catch {}
    // A daemon runs for weeks, and the log is otherwise only looked at when one starts.
    try {
      const logFile = process.env.TROVE_LOG_FILE
      if (logFile && rotateLog(logFile)) note(`the log had passed 10 MB: what was in it is now in ${logFile}.1`)
    } catch {}
  }
  try {
    const prev = JSON.parse(readFileSync(stateFile, 'utf8')) as { pid: number; startedAt: string; seenAt: string; memoryMb: number }
    note(`the previous daemon (pid ${prev.pid}, started ${prev.startedAt}) ended without shutting down: killed or crashed after ${prev.seenAt}, when it used ${prev.memoryMb} MB`)
  } catch {}
  beat()
  setInterval(beat, 60_000).unref()
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stop(signal, true))
  process.on('uncaughtException', (err) => {
    note(`crashed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
    process.exit(1)
  })
  // One failed promise is not worth the whole daemon; it is recorded and the daemon carries on.
  process.on('unhandledRejection', (err) => note(`unhandled error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`))
  note(`started: trove ${VERSION} (pid ${process.pid})`)
  note(`listening on ${paths.socketFile}`)
}
