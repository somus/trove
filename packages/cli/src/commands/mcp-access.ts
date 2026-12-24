import { resolve } from 'node:path'
import { ErrorCode, RpcError } from '@trove/core/rpc/protocol'
import { changeMcp, type McpChange, readSettings } from '@trove/core/settings'
import { args, engine, id, runningEngine, UsageError, withEngine } from './shared.ts'

/** Through the daemon when one runs, which knows a folder from an account. One is not started for a setting. */
async function change(input: McpChange): Promise<void> {
  const running = await runningEngine().catch(() => null)
  if (!running) return changeMcp(input)
  try {
    await running.setMcp(input)
  } catch (err) {
    // What the engine refused stays refused. A daemon that is older or does not answer must not keep access from being turned off.
    if (err instanceof RpcError && err.code === ErrorCode.engine) throw err
    changeMcp(input)
  } finally {
    running.close()
  }
}

export async function mcp(rest: string[]): Promise<void> {
  const [sub, ...more] = rest
  if (sub === undefined) {
    // Loaded for the server only: the MCP SDK and zod are most of what any other command would wait for to start.
    const { DISABLED_MESSAGE, runMcp } = await import('../mcp.ts')
    const settings = () => readSettings()
    // Refuse before starting anything; the server also re-checks on every call.
    if (!settings().mcp.enabled) throw new Error(DISABLED_MESSAGE)
    return runMcp(await engine({ reconnect: true }), settings)
  }
  if (sub === 'enable' || sub === 'disable') {
    await change({ enabled: sub === 'enable' })
    return console.log(`MCP access ${sub}d`)
  }
  if (sub === 'allow-context' || sub === 'allow-source' || sub === 'allow-account') {
    const { values, positionals } = args(more, { clear: { type: 'boolean' } })
    const field = sub === 'allow-context' ? 'allowedContextIds' : sub === 'allow-source' ? 'allowedSourceIds' : 'allowedAccountIds'
    if (!values.clear && positionals.length === 0) throw new UsageError(`usage: trove mcp ${sub} <id...> | --clear`)
    await change({ [field]: values.clear ? null : positionals.map((p) => id(p)) })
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
    await change({ allowedDevices: values.clear ? null : allowed })
    return mcpStatus()
  }
  if (sub === 'save-to') {
    const { values, positionals } = args(more, { clear: { type: 'boolean' } })
    if (values.clear ? positionals.length : positionals.length !== 1) throw new UsageError('usage: trove mcp save-to <folder> | --clear')
    await change({ saveTo: values.clear ? null : resolve(positionals[0]!) })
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
