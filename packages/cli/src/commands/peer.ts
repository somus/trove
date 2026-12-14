import { clean } from '../format.ts'
import { id, UsageError, withEngine } from './shared.ts'

export async function peer(rest: string[]): Promise<void> {
  const [sub, arg] = rest
  if (sub === 'invite') {
    return withEngine(async (e) => {
      const { invite, expiresAt } = await e.peerInvite()
      console.log(`On the other device, run:\n\n  trove peer join ${invite}\n\nValid once, until ${new Date(expiresAt * 1000).toLocaleTimeString()}.`)
    })
  }
  if (sub === 'join' && arg) {
    return withEngine(async (e) => {
      const p = await e.peerJoin({ invite: arg })
      console.log(`Joined the group of ${clean(p.name)}`)
    })
  }
  if (sub === 'list' || sub === undefined) {
    return withEngine(async (e) => {
      const s = await e.p2pStatus()
      if (!s.enabled) return console.log('Device sharing is off. Run `trove peer invite` to add a device.')
      console.log(`This device: ${clean(s.name)}  ${s.id?.slice(0, 10) ?? 'starting'}  ${s.relay ? 'relays on' : 'same network only'}${s.address ? `  at ${clean(s.address)}${s.addressFound ? ' (found on Tailscale)' : ''}` : ''}`)
      const names = new Map((await e.status()).sources.map((x) => [x.source.id, x.source.name]))
      console.log(`Shared with the group: ${s.sharedSourceIds.map((i) => clean(names.get(i) ?? `source ${i}`)).join(', ') || 'nothing (trove peer share <sourceId...>)'}`)
      if (!s.peers.length) console.log('No other devices in the group')
      const nameOf = (device: string) => clean(s.peers.find((p) => p.id === device)?.name ?? device.slice(0, 10))
      if (s.keepText) console.log('Keeps the text of what the others share')
      if (s.recovery) console.log('Removing a device needs the recovery code')
      for (const t of s.transfers) console.log(`Copying ${clean(t.name)} from ${nameOf(t.device)}: ${t.size ? Math.floor((100 * t.received) / t.size) : 0}%`)
      for (const w of s.waiting) console.log(`Waiting to copy ${clean(w.name)} from ${nameOf(w.device)}  (trove get ${w.device.slice(0, 10)}:${w.itemId} --cancel)`)
      for (const p of s.peers) console.log(`  ${p.id.slice(0, 10)}  ${clean(p.name)}  ${p.connected ? `connected (${p.path ?? 'path unknown'}${p.at ? ` at ${clean(p.at)}` : ''})` : 'not connected'}  shares ${p.sources.map((x) => `${clean(x.name)} [${x.id}] ${x.files} file${x.files === 1 ? '' : 's'}${x.kept ? `, text of ${x.kept} kept` : ''}`).join('; ') || 'nothing'}${p.older ? `  runs an older trove${p.version ? ` (${clean(p.version)})` : ''}` : ''}`)
    })
  }
  if (sub === 'remove' && arg) {
    return withEngine(async (e) => {
      const matches = (await e.p2pStatus()).peers.filter((p) => p.id.startsWith(arg))
      if (matches.length !== 1) throw new Error(matches.length ? `${arg} matches more than one device` : `no device in the group with id ${arg}`)
      // The code is asked for here, not taken as an argument: it would stay in the shell's history.
      const code = (await e.p2pStatus()).recovery ? (prompt('Recovery code:') ?? '') : undefined
      await e.removePeer({ id: matches[0]!.id, ...(code !== undefined ? { code } : {}) })
      console.log(`Removed ${clean(matches[0]!.name)} from the group`)
    })
  }
  if (sub === 'share' && arg) {
    return withEngine(async (e) => {
      const sourceIds = arg === 'none' ? [] : rest.slice(1).map((v) => id(v, 'source id'))
      await e.setShared({ sourceIds })
      console.log(sourceIds.length ? `The group can search and fetch from ${sourceIds.length} source${sourceIds.length === 1 ? '' : 's'}` : 'Nothing is shared with the group')
    })
  }
  if (sub === 'keep-text' && (arg === 'on' || arg === 'off')) {
    return withEngine(async (e) => {
      await e.setKeepText({ enabled: arg === 'on' })
      console.log(arg === 'on' ? "Keeping the text of what the other devices share. It is fetched as they connect." : 'The text kept for other devices was discarded')
    })
  }
  if (sub === 'recovery' && arg === 'on') {
    return withEngine(async (e) => {
      const { code } = await e.peerRecovery()
      console.log(`Recovery code for this group:\n\n  ${code}\n\nWrite it down: it is shown once and kept on no device. From now on, removing a device from the\ngroup asks for it, so a stolen device cannot remove the others. A device can still leave by itself.`)
    })
  }
  if (sub === 'leave') {
    return withEngine(async (e) => {
      await e.leaveGroup()
      console.log('Left the group. Device sharing is off.')
    })
  }
  if (sub === 'address' && arg) {
    return withEngine(async (e) => {
      await e.setPeerAddress({ address: arg === 'off' ? null : arg })
      const s = await e.p2pStatus()
      if (arg === 'off') return console.log('No fixed address')
      if (arg === 'auto') return console.log(s.address ? `The group reaches this device on ${clean(s.address)}, found on Tailscale` : 'No address was found on Tailscale. One is announced when this device is on a tailnet.')
      console.log(`The group reaches this device on ${clean(s.address ?? arg)}`)
    })
  }
  throw new UsageError('usage: trove peer invite | join <invite> | list | remove <id> | recovery on | leave | address <ip|name[:port]|auto|off> | share <sourceId...|none> | keep-text on|off')
}
