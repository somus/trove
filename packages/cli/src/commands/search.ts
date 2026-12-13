import { resolve } from 'node:path'
import { clean, formatGiven, formatSearch, safeJson } from '../format.ts'
import { args, id, UsageError, withEngine } from './shared.ts'

export async function search(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { limit: { type: 'string' }, keyword: { type: 'boolean' }, json: { type: 'boolean' }, local: { type: 'boolean' }, all: { type: 'boolean' } })
  const query = positionals.join(' ').trim()
  if (!query) throw new UsageError('usage: trove search <query...> [--limit N] [--keyword] [--json]')
  const limit = values.limit === undefined ? 10 : id(values.limit, 'limit')
  return withEngine(async (e) => {
    const res = await e.search({ query, limit, mode: values.keyword ? 'keyword' : 'hybrid', personal: true, ...(values.local ? { local: true } : {}) })
    console.log(values.json ? safeJson(res) : formatSearch(res, process.stdout.isTTY === true, values.all === true))
  })
}

export async function get(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { to: { type: 'string' }, text: { type: 'boolean' }, cancel: { type: 'boolean' } })
  const query = positionals.join(' ').trim()
  if (!query) throw new UsageError('usage: trove get <ref | query...> [--to <folder>] [--text] [--cancel]')
  // A reference ends a line of search results; anything else is searched for.
  const ref = positionals.length === 1 ? /^([0-9a-f]+):(\d+)$/i.exec(query) : null
  return withEngine(async (e) => {
    let prefix = ref?.[1] ?? ''
    let itemId = ref ? id(ref[2]!, 'ref') : 0
    if (!ref) {
      const hit = (await e.search({ query, limit: 10, mode: 'hybrid', personal: true })).hits.find((h) => h.provenance.device)
      if (!hit) throw new Error(`nothing on another device matches: ${query}`)
      prefix = hit.provenance.device!.id
      itemId = hit.itemId
      console.error(`${clean(hit.title)} on ${clean(hit.provenance.device!.name)}`)
    }
    const matches = (await e.p2pStatus()).peers.filter((p) => p.id.startsWith(prefix))
    if (matches.length !== 1) throw new Error(matches.length ? `${prefix} matches more than one device` : `no device in the group with id ${prefix}`)
    const device = matches[0]!.id
    if (values.text) return console.log(clean((await e.getRemoteText({ device, itemId })).text, '\n\t'))
    if (values.cancel) {
      await e.cancelRemoteFile({ device, itemId })
      return console.log('Cancelled')
    }
    // On a terminal, show how far the copy is.
    const progress = !process.stderr.isTTY
      ? null
      : setInterval(async () => {
          const t = (await e.p2pStatus().catch(() => null))?.transfers.find((x) => x.device === device && x.itemId === itemId)
          if (t?.size) process.stderr.write(`\r${Math.floor((100 * t.received) / t.size)}% of ${(t.size / 1e6).toFixed(1)} MB`)
        }, 500)
    // The copy is the daemon's: Ctrl-C stops it there, as --cancel does. A second one ends this command as usual.
    let stopped = false
    const stop = () => {
      stopped = true
      void e.cancelRemoteFile({ device, itemId }).catch(() => {})
    }
    process.once('SIGINT', stop)
    const got = await e
      .getRemoteFile({ device, itemId, ...(values.to ? { dir: resolve(values.to) } : {}) })
      .catch((err) => {
        if (!stopped) throw err
        return null
      })
      .finally(() => {
        process.removeListener('SIGINT', stop)
        if (progress) clearInterval(progress)
        if (progress) process.stderr.write('\r\x1b[K')
      })
    if (!got) {
      console.error('Cancelled')
      process.exitCode = 130
      return
    }
    console.log(got.queued ? `${clean(matches[0]!.name)} is not connected, or the copy was cut short. It will be made when the device is next connected.` : got.path)
  })
}

export async function log(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { limit: { type: 'string' }, json: { type: 'boolean' } })
  const clear = positionals[0] === 'clear'
  if (positionals.length > (clear ? 1 : 0)) throw new UsageError('usage: trove log [--limit N] [--json] | clear')
  return withEngine(async (e) => {
    if (clear) return void (await e.given({ clear: true }), console.log('Forgot what was given out'))
    const given = await e.given({ limit: values.limit === undefined ? 50 : id(values.limit, 'limit') })
    console.log(values.json ? safeJson(given) : formatGiven(given))
  })
}

export async function history(rest: string[]): Promise<void> {
  const [action] = rest
  if (action !== undefined && !['on', 'off', 'clear'].includes(action)) throw new Error('usage: trove history [on | off | clear]')
  return withEngine(async (e) => {
    const h = await e.history(action === 'clear' ? { clear: true } : action ? { enabled: action === 'on' } : {})
    console.log(`History is ${h.enabled ? 'on' : 'off'}: ${h.opens} opened result${h.opens === 1 ? '' : 's'} recorded, kept on this Mac only`)
  })
}
