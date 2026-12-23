import { resolve } from 'node:path'
import { readSettings, updateSettings } from '@trove/core/settings'
import { DISABLED_MESSAGE, runMcp } from '../mcp.ts'
import { args, engine, id, runningEngine, UsageError, withEngine } from './shared.ts'

export async function mcp(rest: string[]): Promise<void> {
  const [sub, ...more] = rest
  if (sub === undefined) {
    const settings = () => readSettings()
    // Refuse before starting anything; the server also re-checks on every call.
    if (!settings().mcp.enabled) throw new Error(DISABLED_MESSAGE)
    return runMcp(await engine({ reconnect: true }), settings)
  }
  if (sub === 'enable' || sub === 'disable') {
    updateSettings((s) => {
      s.mcp.enabled = sub === 'enable'
    })
    return console.log(`MCP access ${sub}d`)
  }
  if (sub === 'allow-context' || sub === 'allow-source' || sub === 'allow-account') {
    const { values, positionals } = args(more, { clear: { type: 'boolean' } })
    const field = sub === 'allow-context' ? 'allowedContextIds' : sub === 'allow-source' ? 'allowedSourceIds' : 'allowedAccountIds'
    if (!values.clear && positionals.length === 0) throw new UsageError(`usage: trove mcp ${sub} <id...> | --clear`)
    const ids = positionals.map((p) => id(p))
    if (sub !== 'allow-context' && ids.length) {
      // Each list opens one kind of source, so an id of the other kind would silently open nothing.
      // Checked against a daemon that is running. One is not started for it: the list is a setting, read later.
      const running = await runningEngine()
      const sources = running ? await running.status().then((st) => st.sources).finally(() => running.close()) : []
      for (const sid of ids) {
        const source = sources.find((s) => s.source.id === sid)?.source
        if (!source) continue
        if (sub === 'allow-source' && source.kind === 'account') throw new Error(`${source.name} is an account: allow it with \`trove mcp allow-account ${sid}\``)
        if (sub === 'allow-account' && source.kind !== 'account') throw new Error(`${source.name} is a folder: allow it with \`trove mcp allow-source ${sid}\``)
      }
    }
    updateSettings((s) => {
      if (values.clear) delete s.mcp[field]
      else s.mcp[field] = ids
    })
    return mcpStatus()
  }
  if (sub === 'allow-device') {
    const { values, positionals } = args(more, { clear: { type: 'boolean' } })
    if (!values.clear && positionals.length === 0) throw new UsageError('usage: trove mcp allow-device <id[:sourceId,...]>... | --clear')
    // Ids as `trove peer list` prints them: a prefix is enough. After a colon, the device's sources to keep MCP to.
    const peers = values.clear ? [] : await withEngine(async (e) => (await e.p2pStatus()).peers)
    const allowed = positionals.map((arg) => {
      const [prefix, sources] = arg.split(':')
      const matches = peers.filter((p) => p.id.startsWith(prefix!))
      if (matches.length !== 1) throw new Error(matches.length ? `${prefix} matches more than one device` : `no device in the group with id ${prefix}`)
      return { id: matches[0]!.id, ...(sources ? { sourceIds: sources.split(',').map((v) => id(v, 'source id')) } : {}) }
    })
    updateSettings((s) => {
      if (values.clear) delete s.mcp.allowedDevices
      else s.mcp.allowedDevices = allowed
    })
    return mcpStatus()
  }
  if (sub === 'save-to') {
    const { values, positionals } = args(more, { clear: { type: 'boolean' } })
    if (values.clear ? positionals.length : positionals.length !== 1) throw new UsageError('usage: trove mcp save-to <folder> | --clear')
    updateSettings((s) => {
      if (values.clear) delete s.mcp.saveTo
      else s.mcp.saveTo = resolve(positionals[0]!)
    })
    return mcpStatus()
  }
  if (sub === 'status') return mcpStatus()
  throw new UsageError('usage: trove mcp [enable | disable | status | allow-context <id...> | allow-source <id...> | allow-account <id...> | allow-device <id...> | save-to <folder>]')
}

export function mcpStatus(): void {
  const { mcp } = readSettings()
  console.log(`MCP access: ${mcp.enabled ? 'enabled' : 'disabled'}`)
  if (!mcp.allowedContextIds && !mcp.allowedSourceIds) console.log('Scope: all folders')
  if (mcp.allowedContextIds) console.log(`Allowed contexts: ${mcp.allowedContextIds.join(', ') || 'none'}`)
  if (mcp.allowedSourceIds) console.log(`Allowed sources: ${mcp.allowedSourceIds.join(', ') || 'none'}`)
  if (mcp.allowedAccountIds) console.log(`Allowed accounts: ${mcp.allowedAccountIds.join(', ') || 'none'}`)
  if (mcp.allowedDevices) console.log(`Other devices: ${mcp.allowedDevices.map((d) => `${d.id.slice(0, 10)}${d.sourceIds ? ` (sources ${d.sourceIds.join(', ')})` : ''}`).join(', ') || 'none'}`)
  if (mcp.saveTo) console.log(`Copies are saved to: ${mcp.saveTo}`)
}
