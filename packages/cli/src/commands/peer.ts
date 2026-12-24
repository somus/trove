import { clean } from '../format.ts'
import type { Engine, P2pStatus } from '@trove/core/types'
import { id, UsageError, withEngine } from './shared.ts'

/**
 * What is no longer shared, or no longer listed, and still has copies on other devices: a line for the devices that
 * are away, and one for those on an older Trove, which drop their copy and cannot say so. A connected device that
 * can say is dropping its copy now.
 */
function copiesLines(s: P2pStatus, names: Map<number, string>): string[] {
  const line = (sure: boolean, lead: string) => {
    const on = new Map<number, string[]>()
    for (const p of s.peers) for (const c of p.copies ?? []) if (c.sure === sure && !(sure && p.connected)) on.set(c.id, [...(on.get(c.id) ?? []), clean(p.name)])
    return on.size ? [`${lead}: ${[...on].map(([i, devices]) => `${clean(names.get(i) ?? `source ${i}`)} [${i}] on ${devices.join(', ')}`).join('; ')}`] : []
  }
  return [
    ...line(true, 'No longer shared or listed, with a copy left until the device next connects'),
    ...line(false, 'No longer shared or listed, with a copy that may be left on a device whose Trove is too old to say'),
  ]
}
const sourceNames = async (e: Engine) => new Map((await e.status()).sources.map((x) => [x.source.id, x.source.name]))

const digits = (code: string) => code.replace(/\D/g, '')

/** Asks the person at the terminal whether to let the asking device in, and tells the daemon. */
async function answer(e: Engine, ask: NonNullable<P2pStatus['asking']>, approve?: boolean): Promise<void> {
  const yes = approve ?? /^y/i.test(prompt(`${clean(ask.name)} asks to join and should show ${ask.code}. If it shows other digits or none, someone else has your invite. Allow it? [y/N]`) ?? '')
  await e.peerAnswer({ id: ask.id, approve: yes })
  console.log(yes ? `Allowed ${clean(ask.name)}` : `Didn't allow ${clean(ask.name)}. The invite is over.`)
}

export async function peer(rest: string[]): Promise<void> {
  const [sub, arg] = rest
  if (sub === 'invite') {
    return withEngine(async (e) => {
      const { invite, expiresAt } = await e.peerInvite()
      console.log(`On the other device, run:\n\n  trove peer join ${invite}\n\nValid once, until ${new Date(expiresAt * 1000).toLocaleTimeString()}. The other device then shows six digits, and this one asks whether to allow it.`)
      if (!process.stdin.isTTY) return console.log('When it asks, run: trove peer approve <the six digits it shows>')
      console.log('Waiting for it to ask. Ctrl-C stops the waiting, not the invite: `trove peer approve` answers later.')
      while (Date.now() / 1000 < expiresAt) {
        const ask = (await e.p2pStatus()).asking
        if (ask) return answer(e, ask)
        await Bun.sleep(1000)
      }
      console.log('The invite ran out.')
    })
  }
  if (sub === 'approve' || sub === 'decline') {
    return withEngine(async (e) => {
      const ask = (await e.p2pStatus()).asking
      if (!ask) throw new Error('no device is asking to join')
      if (sub === 'decline') return answer(e, ask, false)
      // The digits are what ties the request to the device in front of the user: given here, they must be its.
      if (arg !== undefined && digits(arg + (rest[2] ?? '')) !== digits(ask.code)) throw new Error(`${clean(ask.name)} asks to join, and it shows other digits than those. Check the device, or run: trove peer decline`)
      if (arg === undefined && !process.stdin.isTTY) throw new Error(`${clean(ask.name)} asks to join. Run: trove peer approve <the six digits it shows>`)
      return answer(e, ask, arg !== undefined ? true : undefined)
    })
  }
  if (sub === 'join' && arg) {
    return withEngine(async (e) => {
      const joined = e.peerJoin({ invite: arg })
      let done = false
      joined.then(
        () => (done = true),
        () => (done = true),
      )
      process.once('SIGINT', () => void e.peerJoinCancel().finally(() => process.exit(130)))
      for (let said = false; !done; await Bun.sleep(300)) {
        const waiting = said ? null : (await e.p2pStatus()).joining
        if (!waiting) continue
        console.log(`${clean(waiting.name)} has to allow this device. Allow it there if it shows ${waiting.code}.`)
        said = true
      }
      console.log(`Joined the group of ${clean((await joined).name)}`)
    })
  }
  if (sub === 'list' || sub === undefined) {
    return withEngine(async (e) => {
      const s = await e.p2pStatus()
      if (!s.enabled) return console.log('Device sharing is off. Run `trove peer invite` to add a device.')
      console.log(`This device: ${clean(s.name)}  ${s.id?.slice(0, 10) ?? (s.error ? `could not start: ${clean(s.error)}` : 'starting')}  ${s.relay ? 'relays on' : 'same network only'}${s.address ? `  at ${clean(s.address)}${s.addressFound ? ' (found on Tailscale)' : ''}` : ''}`)
      const names = await sourceNames(e)
      console.log(`Shared with the group: ${s.sharedSourceIds.map((i) => clean(names.get(i) ?? `source ${i}`)).join(', ') || 'nothing (trove peer share <sourceId...>)'}`)
      if (!s.peers.length) console.log('No other devices in the group')
      const nameOf = (device: string) => clean(s.peers.find((p) => p.id === device)?.name ?? device.slice(0, 10))
      if (s.catalogAccountIds.length) console.log(`Found while this device is away, by subject and sender: ${s.catalogAccountIds.map((i) => clean(names.get(i) ?? `source ${i}`)).join(', ')}`)
      for (const copies of copiesLines(s, names)) console.log(copies)
      if (s.keepText) console.log('Keeps the text of what the others share')
      if (s.recovery) console.log('Removing a device needs the recovery code')
      if (s.joining) console.log(`Waiting for ${clean(s.joining.name)} to allow this device. It shows ${s.joining.code}.`)
      if (s.asking) console.log(`${clean(s.asking.name)} asks to join and should show ${s.asking.code}  (trove peer approve | decline)`)
      for (const t of s.transfers) console.log(`Copying ${clean(t.name)} from ${nameOf(t.device)}: ${t.size ? Math.floor((100 * t.received) / t.size) : 0}%`)
      for (const w of s.waiting) console.log(`Waiting to copy ${clean(w.name)} from ${nameOf(w.device)}  (trove get ${w.device.slice(0, 10)}:${w.itemId} --cancel)`)
      for (const p of s.peers) console.log(`  ${p.id.slice(0, 10)}  ${clean(p.name)}  ${p.connected ? `connected (${p.path ?? 'path unknown'}${p.at ? ` at ${clean(p.at)}` : ''})` : 'not connected'}  shares ${[...p.sources.map((x) => `${clean(x.name)} [${x.id}] ${x.files} file${x.files === 1 ? '' : 's'}${x.kept ? `, text of ${x.kept} kept` : ''}`), ...p.accounts.map((x) => `${clean(x.name)} [${x.id}] account${x.files ? `, ${x.files} listed here` : ''}`)].join('; ') || 'nothing'}${p.added.length ? `  let in ${p.added.map((d) => clean(d.name)).join(', ')}` : ''}${p.older ? `  runs an older trove${p.version ? ` (${clean(p.version)})` : ''}` : p.newer ? `  runs a newer trove (${clean(p.version ?? '')}): update this device` : ''}`)
    })
  }
  if (sub === 'remove' && arg) {
    return withEngine(async (e) => {
      const matches = (await e.p2pStatus()).peers.filter((p) => p.id.startsWith(arg))
      if (matches.length !== 1) throw new Error(matches.length ? `${arg} matches more than one device` : `no device in the group with id ${arg}`)
      // The code is asked for here, not taken as an argument: it would stay in the shell's history.
      const code = (await e.p2pStatus()).recovery ? (prompt('Recovery code:') ?? '') : undefined
      // A stolen device may have let others in. They stay unless the user says they go too.
      const added = matches[0]!.added.map((d) => clean(d.name))
      const withAdded = added.length > 0 && (rest.includes('--with-added') || (process.stdin.isTTY && /^y/i.test(prompt(`${clean(matches[0]!.name)} let in ${added.join(', ')}. Remove ${added.length === 1 ? 'it' : 'them'} too? [y/N]`) ?? '')))
      await e.removePeer({ id: matches[0]!.id, ...(code !== undefined ? { code } : {}), ...(withAdded ? { withAdded: matches[0]!.added.map((d) => d.id) } : {}) })
      console.log(`Removed ${[clean(matches[0]!.name), ...(withAdded ? added : [])].join(', ')} from the group`)
      if (added.length && !withAdded) console.log(`${added.join(', ')} stay${added.length === 1 ? 's' : ''} in the group (--with-added removes ${added.length === 1 ? 'it' : 'them'} too)`)
    })
  }
  if (sub === 'share' && arg) {
    return withEngine(async (e) => {
      // --while-away names the shared accounts whose subjects and senders the other devices keep.
      const at = rest.indexOf('--while-away')
      const given = at < 0 ? rest.slice(1) : rest.slice(1, at)
      const sourceIds = arg === 'none' ? [] : given.map((v) => id(v, 'source id'))
      const catalogAccountIds = at < 0 ? [] : rest.slice(at + 1).map((v) => id(v, 'account id'))
      await e.setShared({ sourceIds, catalogAccountIds })
      console.log(sourceIds.length ? `The group can search and fetch from ${sourceIds.length} source${sourceIds.length === 1 ? '' : 's'}` : 'Nothing is shared with the group')
      if (catalogAccountIds.length) console.log(`The other devices keep the subjects and senders of ${catalogAccountIds.length} account${catalogAccountIds.length === 1 ? '' : 's'}, to find messages while this one is away`)
      for (const copies of copiesLines(await e.p2pStatus(), await sourceNames(e))) console.log(copies)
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
  throw new UsageError('usage: trove peer invite | join <invite> | approve [digits] | decline | list | remove <id> [--with-added] | recovery on | leave | address <ip|name[:port]|auto|off> | share <sourceId...|none> [--while-away <accountId...>] | keep-text on|off')
}
