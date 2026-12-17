import { VERSION } from '@trove/core/version'
import { clean, formatStatus } from '../format.ts'
import { args, engine, runningEngine } from './shared.ts'

async function watchStatus(): Promise<void> {
  const e = await engine({ reconnect: true })
  const tty = process.stdout.isTTY
  const show = (text: string) => process.stdout.write(tty ? `\x1b[2J\x1b[H${text}\n` : `${text}\n\n`)
  show(formatStatus(await e.status()))
  e.subscribe((ev) => {
    if (ev.type === 'status') show(formatStatus(ev.status))
  })
  await new Promise<void>((done) => {
    process.once('SIGINT', done)
    process.once('SIGTERM', done)
  })
  e.close()
}

export async function status(rest: string[]): Promise<void> {
  const { values } = args(rest, { watch: { type: 'boolean' } })
  if (values.watch) return watchStatus()
  const e = await runningEngine()
  if (!e) return console.log('trove daemon is not running. Start it with: trove daemon')
  try {
    const s = await e.status()
    console.log(formatStatus(s))
    if (s.version !== VERSION) console.log(`The daemon is trove ${clean(s.version)} and this command is trove ${VERSION}. Run trove stop, then any command, to start the daemon as this version.`)
  } finally {
    e.close()
  }
  return
}

export async function stop(): Promise<void> {
  const e = await runningEngine()
  if (!e) return console.log('trove daemon is not running')
  try {
    await e.shutdown()
  } finally {
    e.close()
  }
  return console.log('trove daemon stopped')
}
