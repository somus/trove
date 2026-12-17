/**
 * The one place the desktop app gets its Engine.
 *
 * TROVE_FAKE=1 selects the in-memory fake (dev, screenshots). TROVE_FAKE=empty
 * starts the fake with no sources, to see the first-run state.
 *
 * Otherwise it connects to the core daemon over its Unix socket, starting the
 * daemon when none is running: in Trove.app the `trove` binary next to this
 * executable, in development `bun packages/cli/src/main.ts daemon`.
 *
 * getEngine() may reject (daemon failed to start, socket refused); the UI retries
 * with backoff and shows a one-line notice meanwhile.
 */
import { dirname, join } from 'node:path'
import { COMPILED } from '@trove/core/paths'
import { ensureDaemon } from '@trove/core/rpc/index'
import type { Engine } from '@trove/core/types'
import { newerThan } from '@trove/core/update'
import { VERSION } from '@trove/core/version'

function daemonCommand(): string[] {
  if (COMPILED) return [join(dirname(process.execPath), process.platform === 'win32' ? 'trove.exe' : 'trove'), 'daemon']
  return [process.execPath, join(import.meta.dir, '..', '..', '..', 'packages', 'cli', 'src', 'main.ts'), 'daemon']
}

export async function getEngine(): Promise<Engine> {
  const fake = process.env.TROVE_FAKE
  if (fake === '1' || fake === 'empty') {
    const { FakeEngine } = await import('./dev/fake-engine')
    return new FakeEngine({ empty: fake === 'empty', simulate: true, embedderReadyAfterMs: 4000 })
  }
  const connect = () => ensureDaemon({ command: daemonCommand(), client: { reconnect: true } })
  const engine = await connect()
  // A daemon left running from before an update does not know what this panel asks of it. It is stopped, once, and
  // the one beside this panel takes its place. Not from source, where the daemon may be an installed one.
  if (!COMPILED || restarted || !newerThan(VERSION, (await engine.status()).version)) return engine
  restarted = true
  await engine.shutdown().catch(() => {})
  engine.close()
  return connect()
}

let restarted = false
