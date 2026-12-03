import { type ParseArgsOptionsConfig, parseArgs } from 'node:util'
import { COMPILED, trovePaths } from '@trove/core/paths'
import { type ConnectOptions, type EngineClient, connectEngine, ensureDaemon } from '@trove/core/rpc/index'

export class UsageError extends Error {}

export function args<O extends ParseArgsOptionsConfig>(argv: string[], options: O) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true })
  } catch (err) {
    throw new UsageError((err as Error).message)
  }
}

export function id(text: string | undefined, what = 'id'): number {
  const n = Number(text)
  if (text === undefined || !Number.isInteger(n) || n < 0) throw new UsageError(`expected a numeric ${what}, got ${text ?? 'nothing'}`)
  return n
}

/** argv that runs `trove daemon` with the same runtime and entry point as this process. */
function daemonCommand(): string[] {
  // A compiled binary's entry point lives in Bun's embedded file system.
  return COMPILED ? [process.execPath, 'daemon'] : [process.execPath, Bun.main, 'daemon']
}

/** Connects to the daemon, starting it when it is not running. */
export function engine(client?: ConnectOptions): Promise<EngineClient> {
  return ensureDaemon({ command: daemonCommand(), client })
}

/** Connects only if a daemon is already running; null otherwise. */
export async function runningEngine(client?: ConnectOptions): Promise<EngineClient | null> {
  try {
    return await connectEngine(trovePaths().socketFile, client)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ECONNREFUSED') return null
    throw err
  }
}

export async function withEngine<T>(fn: (e: EngineClient) => Promise<T>): Promise<T> {
  const e = await engine()
  try {
    return await fn(e)
  } finally {
    e.close()
  }
}
