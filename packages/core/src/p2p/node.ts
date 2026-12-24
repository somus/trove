// Device-to-device transport on iroh: QUIC connections dialled by public key, direct when a path exists and
// through a relay otherwise. One bidirectional stream per request, JSON in both directions:
//   -> {"method": string, "params": unknown}     <- {"result": unknown} | {"error": string}
// The method `file` is answered with the file itself (transfer.ts).
// Only members of this device's group (group.ts) are answered. A device outside it may call only `join`, with the
// token of a live invite, or `group`, with the records that show it is a member.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { existsSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { dirname, join } from 'node:path'
import type { Connection, Endpoint } from '@number0/iroh'
import type { P2pStatus, Peer } from '../types.ts'
import { newerThan } from '../update.ts'
import { VERSION } from '../version.ts'
import { type FileHeader, receiveFile, resumePoint, sendError, sendFile } from './transfer.ts'
import { type SecretStore, deviceKey } from './key.ts'
import { type Group, type Signer, addedBy, adderOf, checkInfo, cleanName, createGroup, isRemoved, members, merge, signAdd, signInfo, signRecovery, signRemoval } from './group.ts'

const ALPN = [...Buffer.from('trove/1')]
const MAX_REQUEST_BYTES = 64 * 1024
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const INVITE_TTL_MS = 10 * 60 * 1000
const REDIAL_MS = 30_000
const DIAL_TIMEOUT_MS = 15_000
const LOOKUP_TIMEOUT_MS = 3000
// Two forms of invite. With relays on, the inviter is found by its id, so the invite is its id, a token and the
// group's id (about 75 characters, 115 from a device that did not found the group). With relays off it carries
// the inviter's addresses as a ticket, which is several times as long.
const INVITE_PREFIX = 'trove1.'
const SHORT_INVITE_PREFIX = 'trove2.'
const GROUP_TIMEOUT_MS = 10_000
/** How long removing a device waits to tell the others before going ahead. */
const TELL_TIMEOUT_MS = 3000
/** Requests one device may have in progress here at a time. */
const MAX_PEER_REQUESTS = 4
/** Connections from outside the group held at once, and how long each has to join or show it is a member. */
const MAX_STRANGERS = 4
const PAIR_WINDOW_MS = 15_000
/** How often a device waiting to be let in asks again. */
const JOIN_POLL_MS = 1000

/**
 * The six digits both devices show while one waits to be let in. They come from the invite and the two devices'
 * keys, so a device that got hold of the invite shows other digits than the one the user is holding.
 */
export function joinCode(token: string, inviter: string, joiner: string): string {
  const n = createHash('sha256').update(`trove-join/1\n${token.toLowerCase()}\n${inviter}\n${joiner}`).digest().readUInt32BE() % 1_000_000
  return String(n).padStart(6, '0').replace(/(...)(...)/, '$1 $2')
}

export interface P2pOptions {
  dataDir: string
  /** Name other devices show for this one. */
  name: string
  /** The system's store of secrets, for the device's key; null keeps the key in a file. */
  secrets: SecretStore | null
  /** false stays off the public relays and discovery servers. */
  relay: boolean
  /** A fixed `ip:port` this device can always be reached on (a tailnet address), if it has one. */
  address(): string | undefined
  /** The UDP port to listen on. Any free one if absent. */
  port?: number
  group(): Group | null
  /** Stores the group. null: this device left it or was removed from it. */
  setGroup(group: Group | null): void
  /** Answers a request from a member of the group. */
  handle(method: string, params: unknown, peer: Peer): Promise<unknown>
  /** A member has just connected. */
  connected(peer: Peer): void
  /** Called when a connected member says it can take other things than was known of it, as the first time after a start. */
  told(peer: Peer): void
  /** Something the user should hear of though they are not looking: a device asks to join, one joined, one is gone. */
  notice(text: string): void
  /** The file a member asked for, if it may have it. */
  file(params: unknown, peer: Peer): Promise<{ path: string; name: string; sent(): void }>
  /** The version this device tells the others. null tells none, as releases up to 0.3.10 do. */
  version: string | null
  /** Whether a join says that this device waits to be allowed. False is what releases up to 0.3.17 do. */
  asks: boolean
  /** How often a device waiting to be let in asks again. Default 1 s. */
  joinPollMs?: number
  /** The longest closing waits for the endpoint, which takes 3 s while it dials a device that is gone. Default: until it is closed. */
  closeWaitMs?: number
  /** What each member said its version is, by id, kept for the life of the daemon. null: it said none. */
  versions: Map<string, string | null>
  /** What this device can take from the others beyond what every release could, told beside its version. */
  capabilities: string[]
  /** What each member said it can take, by id, kept as its version is. A member that said nothing can take none of it. */
  can: Map<string, Set<string>>
  log(line: string): void
}

export interface P2pNode {
  id: string
  /** The UDP port it listens on. */
  port: number
  /** Tells the group this device's name and addresses, if they have changed. */
  announce(): Promise<void>
  /** A one-time invite into this device's group, which is created if there is none. */
  invite(): Promise<{ invite: string; expiresAt: number }>
  /**
   * Asks to join the group of the device that issued `invite`. Returns once that device has the request: its
   * name, the digits both show, and `joined`, which settles when the user there has let this device in or not.
   */
  join(invite: string): Promise<{ name: string; code: string; joined: Promise<Peer> }>
  /** The device this one is waiting to be allowed by. */
  joining(): { name: string; code: string } | null
  /** Stops waiting to be let in. */
  cancelJoin(): void
  /** The device that asks to join with the open invite, until it is answered. */
  asking(): { id: string; name: string; code: string; expiresAt: number } | null
  /** Lets the asking device in, or turns it away, which ends the invite. */
  answer(id: string, approve: boolean): void
  /**
   * Sends one request to every connected member, or to those in `only`. Those that are offline, slow or failing
   * are left out. `params` may be a function, for a request that differs by member.
   */
  ask(method: string, params: unknown | ((peer: Peer) => unknown), timeoutMs: number, only?: string[]): Promise<Array<{ peer: Peer; result: unknown }>>
  /** Sends one request to one member. */
  call(peerId: string, method: string, params: unknown, timeoutMs: number): Promise<unknown>
  /** Fetches a member's file into `part`, continuing from what `part` already holds. */
  download(peerId: string, params: object, part: string, progress?: (received: number, size: number) => void, maxSize?: number): Promise<FileHeader>
  peers(): Array<Omit<P2pStatus['peers'][number], 'files' | 'sources' | 'accounts' | 'added'>>
  /**
   * Takes a device out of the group for every member. With this device's own id, leaves the group. In a group
   * with a recovery code, taking another device out needs the code. `withAdded` are devices it let in that go too.
   */
  remove(id: string, code?: string, withAdded?: string[]): Promise<void>
  /** The members that are in the group only because `id` let them in. */
  addedBy(id: string): string[]
  /** Turns the recovery code on, on the device that created the group, and returns the code. It is kept nowhere. */
  recovery(): Promise<string>
  close(): Promise<void>
}

const bytes = (text: string) => [...Buffer.from(text)]
const text = (data: number[]) => Buffer.from(data).toString('utf8')

function timeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

async function loadIroh(): Promise<typeof import('@number0/iroh')> {
  // The compiled daemon points NAPI_RS_NATIVE_LIBRARY_PATH at the extractor's addon; iroh must load its own. That
  // is the one built into the binary, or, in a build for another platform, native/iroh.node beside it.
  const saved = process.env.NAPI_RS_NATIVE_LIBRARY_PATH
  const beside = join(dirname(process.execPath), 'native', 'iroh.node')
  if (existsSync(beside)) process.env.NAPI_RS_NATIVE_LIBRARY_PATH = beside
  else delete process.env.NAPI_RS_NATIVE_LIBRARY_PATH
  try {
    return await import('@number0/iroh')
  } finally {
    if (saved !== undefined) process.env.NAPI_RS_NATIVE_LIBRARY_PATH = saved
    else delete process.env.NAPI_RS_NATIVE_LIBRARY_PATH
  }
}

/** The capabilities another device sent: a few short names, and none when it sent anything else. */
export const sentCapabilities = (sent: unknown): Set<string> =>
  new Set(Array.isArray(sent) ? sent.slice(0, 50).filter((c): c is string => typeof c === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(c)) : [])

/** A version another device sent: three numbers, or null when it sent none or anything else. */
export const sentVersion = (sent: unknown): string | null => (typeof sent === 'string' && sent.length <= 20 && /^\d+\.\d+\.\d+$/.test(sent) ? sent : null)

/**
 * A member's version as the status shows it, from what it sent (undefined: no exchange with it yet). One that sent
 * none runs a release from before devices said theirs, so it counts as older. One on a newer release is newer: it
 * is this device that is behind then.
 */
export function peerVersion(sent: string | null | undefined, own: string): { version: string | null; older: boolean; newer: boolean } {
  if (sent === undefined) return { version: null, older: false, newer: false }
  return { version: sent, older: sent === null || newerThan(own, sent), newer: sent !== null && newerThan(sent, own) }
}

/** The device's identity in its group. A device that leaves or is removed deletes it and joins again under a new one. */
/** A name in place of an IP in a fixed address, such as a MagicDNS one: labels of letters, digits and hyphens. */
export const isHostName = (host: string) => host.length <= 253 && /[a-z]/i.test(host) && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(host)

/**
 * A fixed `host:port` as the `ip:port` to dial. A name is asked of the system's resolver, which on a tailnet
 * answers for MagicDNS names; null when it has no answer. Anything else is passed as it is.
 */
export async function resolveAddress(address: string): Promise<string | null> {
  const at = address.lastIndexOf(':')
  const host = address.slice(0, at)
  if (isIPv4(host) || !isHostName(host)) return address
  try {
    return `${(await lookup(host, { family: 4 })).address}${address.slice(at)}`
  } catch {
    return null
  }
}
const resolved = async (addrs: string[]) => (await Promise.all(addrs.map((a) => timeout(resolveAddress(a), LOOKUP_TIMEOUT_MS, 'lookup').catch(() => null)))).filter((a) => a !== null)

export async function startP2p(opts: P2pOptions): Promise<P2pNode> {
  const iroh = await loadIroh()
  const secret = iroh.SecretKey.fromBytes([...(await deviceKey(opts.dataDir, () => Uint8Array.from(iroh.SecretKey.generate().toBytes()), opts.secrets, opts.log))])
  const builder = iroh.Endpoint.builder()
  if (opts.relay) builder.applyN0()
  else builder.applyN0DisableRelay()
  builder.secretKey(secret.toBytes())
  builder.alpns([ALPN])
  if (opts.port) builder.bindAddr(`0.0.0.0:${opts.port}`)
  const endpoint: Endpoint = await builder.bind()
  const id = endpoint.id().toString()
  const signer: Signer = {
    id,
    sign: (message) => Buffer.from(secret.sign(bytes(message)).toBytes()).toString('hex'),
    verify(who, message, sig) {
      try {
        iroh.EndpointId.fromString(who).verify(bytes(message), iroh.Signature.fromBytes([...Buffer.from(sig, 'hex')]))
        return true
      } catch {
        return false
      }
    },
  }

  /** The key a recovery code stands for. Only its letters and digits count, in either case. */
  function recoverySigner(code: string): Signer {
    const key = iroh.SecretKey.fromBytes([...createHash('sha256').update(`trove-recovery/1\n${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`).digest()])
    return { id: key.public().toString(), sign: (message) => Buffer.from(key.sign(bytes(message)).toBytes()).toString('hex'), verify: signer.verify }
  }

  const conns = new Map<string, Connection>()
  const lastDial = new Map<string, number>()
  const busy = new Map<string, number>()
  let pending: { token: Buffer; expiresAt: number; asker?: { id: string; name: string; approved: boolean } } | null = null
  /** The device last turned away, so that it is told so and not that its invite ran out. */
  let declined: string | null = null
  let joining: { name: string; code: string; cancelled: boolean } | null = null
  /** Set while this device's own user takes a device out, which they need not be told of. */
  let removing = false
  let closed = false
  let strangers = 0
  /** The connection the device that asks to join waits on. */
  let askerConn: Connection | null = null

  /** The watch on the paths of each connection held. */
  const watches = new Map<Connection, { stop(): Promise<void> }>()
  /** Keeps `conn` as the connection to a device, and says so once the device is known as a member. */
  function hold(remote: string, conn: Connection): void {
    conns.set(remote, conn)
    queueMicrotask(() => {
      const peer = findPeer(remote)
      if (!peer || conns.get(remote) !== conn) return
      opts.log(`p2p: ${peer.name} connected`)
      opts.connected(peer)
    })
    // The way to a device changes while it is connected: a relay first, then a direct path. Only that change is
    // said. A device with several addresses moves between them many times an hour, and the address in use is
    // shown by `peers`.
    let last: boolean | null = null
    // Whatever the event, the path now selected is read from the connection.
    const reached = () => {
      if (conns.get(remote) !== conn) return
      const path = conn.paths().find((p) => p.isSelected)
      const peer = findPeer(remote)
      if (!path || !peer || path.isRelay === last) return
      last = path.isRelay
      opts.log(`p2p: ${peer.name} is reached ${path.isRelay ? 'by relay' : 'directly'} at ${path.remoteAddr}`)
    }
    // The watch is kept for as long as the connection: one let go of may be stopped when memory is tidied, and
    // the changes after that would go unsaid.
    watches.set(conn, conn.watchPathEvents(reached))
    // A path chosen before the watch began brings no event.
    queueMicrotask(reached)
  }
  const inviteOpen = () => pending !== null && pending.expiresAt > Date.now()
  /** The other members, from the stored group. */
  let peers: Peer[] = []
  function readPeers(): void {
    const group = opts.group()
    peers = !group
      ? []
      : members(group)
          .filter((m) => m !== id)
          .map((m) => {
            const info = group.infos.find((i) => i.id === m)
            return { id: m, name: cleanName(info?.name ?? ''), ticket: info?.ticket ?? '', addrs: info?.addrs ?? [] }
          })
  }
  readPeers()
  const findPeer = (peerId: string) => peers.find((p) => p.id === peerId)
  // Devices on releases up to 0.3.10 take only the fields they know, so the version is one they pass over.
  const ownVersion = () => (opts.version === null ? {} : { version: opts.version, can: opts.capabilities })
  const heard = (remote: string, said: { version?: unknown; can?: unknown } | null | undefined) => {
    opts.versions.set(remote, sentVersion(said?.version))
    const [before, can] = [opts.can.get(remote), sentCapabilities(said?.can)]
    opts.can.set(remote, can)
    const peer = findPeer(remote)
    if (peer && conns.has(remote) && (can.size !== (before?.size ?? 0) || [...can].some((c) => !before?.has(c)))) opts.told(peer)
  }
  const records = (part: Partial<Group>, group: Group): Group => ({ id: group.id, adds: [], removals: [], infos: [], ...part })

  /** Takes `next` as the group. False if it is what this device already has. */
  function apply(next: Group): boolean {
    const current = opts.group()
    if (current && JSON.stringify(current) === JSON.stringify(next)) return false
    const out = !members(next).includes(id)
    if (out) opts.log('p2p: this device is no longer in its group')
    else if (current) {
      const nameIn = (group: Group, member: string) => (member === id ? opts.name : cleanName(group.infos.find((i) => i.id === member)?.name ?? member.slice(0, 10)))
      // Every device says who came and went, except the one whose user did it.
      for (const m of members(next)) {
        if (members(current).includes(m)) continue
        const by = adderOf(next, m)
        opts.log(`p2p: ${nameIn(next, m)} joined the group${by ? `, allowed by ${nameIn(next, by)}` : ''}`)
        if (by !== id) opts.notice(`${nameIn(next, m)} joined your devices${by ? `, allowed by ${nameIn(next, by)}` : ''}.`)
      }
      for (const m of members(current)) {
        if (members(next).includes(m)) continue
        const by = next.removals.find((r) => r.id === m && !current.removals.some((c) => c.id === r.id && c.by === r.by))?.by
        opts.log(`p2p: ${nameIn(current, m)} is no longer in the group`)
        if (by !== id && !removing) opts.notice(by === m ? `${nameIn(current, m)} left your devices.` : `${nameIn(current, m)} was removed from your devices.`)
      }
      if (!current.recovery && next.recovery) opts.log('p2p: the group has a recovery code now')
    } else opts.log(members(next).length === 1 ? 'p2p: this device started a group' : `p2p: this device joined a group of ${members(next).length}`)
    opts.setGroup(out ? null : next)
    readPeers()
    for (const [peerId, conn] of conns) {
      if (findPeer(peerId)) continue
      conn.close(0n, [])
      conns.delete(peerId)
    }
    for (const peer of peers) dial(peer.id)
    return true
  }

  /** Exchanges the group with one member: each side ends up with the records of both. */
  async function sync(conn: Connection): Promise<void> {
    const mine = opts.group()
    if (!mine) return
    const res = (await timeout(request(conn, 'group', { group: mine, ...ownVersion() }), GROUP_TIMEOUT_MS, 'group')) as { group?: unknown; version?: unknown } | null
    heard(conn.remoteId().toString(), res)
    const now = opts.group()
    if (now && apply(merge(now, res?.group, signer))) share()
  }
  /** Passes the group on to every connected member. A member that already has it answers and stops there. */
  function share(except?: string): void {
    for (const [peerId, conn] of conns) if (peerId !== except) void sync(conn).catch(() => {})
  }

  // The group takes the newer record of a device, so one made in the same millisecond as the last is dated after it.
  async function ownInfo() {
    const last = opts.group()?.infos.find((i) => i.id === id)?.at ?? 0
    return signInfo(signer, { name: opts.name, ticket: await ownTicket(), addrs: [opts.address()].filter((a) => a !== undefined) }, Math.max(Date.now(), last + 1))
  }
  async function announce(): Promise<void> {
    if (!opts.group()) return
    const info = await ownInfo()
    const group = opts.group()
    const old = group?.infos.find((i) => i.id === id)
    if (!group || (old && old.name === info.name && old.ticket === info.ticket && old.addrs.join() === info.addrs.join())) return
    if (apply(merge(group, records({ infos: [info] }, group), signer))) share()
  }

  async function ownTicket(): Promise<string> {
    // With relays on, wait for the home relay so the ticket works from other networks.
    if (opts.relay) await timeout(endpoint.online(), 8000, 'reaching a relay').catch((err) => opts.log(`p2p: ${(err as Error).message}`))
    return iroh.EndpointTicket.fromAddr(endpoint.addr()).toString()
  }

  async function request(conn: Connection, method: string, params: unknown): Promise<unknown> {
    const stream = await conn.openBi()
    await stream.send.writeAll(bytes(JSON.stringify({ method, params })))
    await stream.send.finish()
    const res = JSON.parse(text(await stream.recv.readToEnd(MAX_RESPONSE_BYTES))) as { result?: unknown; error?: string }
    if (res.error !== undefined) throw new Error(String(res.error).slice(0, 200))
    return res.result
  }

  async function dispatch(conn: Connection, method: string, params: unknown): Promise<unknown> {
    const remote = conn.remoteId().toString()
    if (method === 'join') {
      const p = params as { token?: unknown; info?: unknown; version?: unknown; asks?: unknown }
      const token = typeof p?.token === 'string' ? Buffer.from(p.token, 'hex') : null
      const group = opts.group()
      if (declined === remote) throw new Error('the other device did not allow this one')
      if (!group || !inviteOpen() || !token || token.length !== pending!.token.length || !timingSafeEqual(token, pending!.token)) {
        opts.log('p2p: a device asked to join with an invite that is not valid or has expired')
        throw new Error('invite is not valid or has expired')
      }
      // A release from before the question would take "waiting" for a refusal and say something else went wrong.
      // It is told what to do, and the invite stays good for when it has been updated.
      if (p.asks !== true) {
        opts.log('p2p: a device with an older trove asked to join, and was told to update first')
        throw new Error(`that device has an older Trove${sentVersion(p.version) ? ` (${sentVersion(p.version)})` : ''}. Update Trove on it, then paste the invite again`)
      }
      // The info is dialled later: it must be this device's own, and its ticket must parse and name it.
      const info = checkInfo(p.info, signer)
      if (!info || info.id !== remote || iroh.EndpointTicket.fromString(info.ticket).endpointAddr().id().toString() !== remote) {
        throw new Error('join: the device did not say who it is')
      }
      // The invite is the first device's that shows it: whoever else has it is told so, and the user sees on the
      // device they hold that something is wrong. Nothing is signed until the user here says yes.
      const asked = pending!.asker !== undefined
      const ask = (pending!.asker ??= { id: remote, name: cleanName(info.name), approved: false })
      if (ask.id !== remote) {
        opts.log('p2p: a second device asked to join with an invite that another had used')
        throw new Error("that invite was used by another device. If the device that made it shows one asking to join, don't allow it")
      }
      if (!asked) {
        const code = joinCode(pending!.token.toString('hex'), id, remote)
        opts.log(`p2p: ${ask.name} asks to join, showing ${code}`)
        opts.notice(`${ask.name} asks to join your devices. Allow it in Trove's settings if it shows ${code}.`)
      }
      if (!ask.approved) return { waiting: true, name: opts.name }
      const next = merge(group, records({ adds: [signAdd(signer, group, remote)], infos: [info] }, group), signer)
      if (!members(next).includes(remote)) throw new Error('that device was removed from this group')
      pending = null
      const previous = conns.get(remote)
      hold(remote, conn)
      if (previous && previous !== conn) previous.close(0n, [])
      apply(next)
      share(remote)
      heard(remote, p)
      return { group: next, ...ownVersion() }
    }
    if (method === 'group') {
      // Records are signed, so it does not matter who carries them: a device this one has not heard of yet may
      // bring the ones that make it a member. That is how a new device reaches members its inviter never told.
      const group = opts.group()
      const p = params as { group?: unknown; version?: unknown } | null
      const merged = group && merge(group, p?.group, signer)
      // A member is heard out even when what it brings is its own leaving.
      if (!merged || (!findPeer(remote) && !members(merged).includes(remote))) throw new Error('not in a group with this device')
      if (apply(merged)) share(remote)
      if (!conns.has(remote) && findPeer(remote)) hold(remote, conn)
      if (findPeer(remote)) heard(remote, p)
      return { group: merged, ...ownVersion() }
    }
    return limited(remote, (peer) => opts.handle(method, params, peer))
  }

  /** Runs a member's request, unless the device is not a member or has too many running. */
  async function limited<T>(remote: string, run: (peer: Peer) => Promise<T>): Promise<T> {
    const peer = findPeer(remote)
    if (!peer) throw new Error('not in a group with this device')
    // Typing sends a search per keystroke; a device that sends more than this at once is told to back off.
    const running = busy.get(remote) ?? 0
    if (running >= MAX_PEER_REQUESTS) throw new Error('busy')
    busy.set(remote, running + 1)
    try {
      return await run(peer)
    } finally {
      busy.set(remote, (busy.get(remote) ?? 1) - 1)
    }
  }

  /** Answers requests on a connection until it closes. Both sides run this, so either may ask. */
  async function serve(conn: Connection): Promise<void> {
    const remote = conn.remoteId().toString()
    for (;;) {
      let stream
      try {
        stream = await conn.acceptBi()
      } catch {
        break
      }
      void (async () => {
        let out: { result: unknown } | { error: string }
        try {
          const { method, params } = JSON.parse(text(await stream.recv.readToEnd(MAX_REQUEST_BYTES))) as { method: string; params: unknown }
          if (method === 'file') {
            let sending = false
            try {
              await limited(remote, async (peer) => {
                const file = await opts.file(params, peer)
                sending = true
                if (await sendFile(stream.send, file.path, file.name, params as object | null)) file.sent()
              })
            } catch (err) {
              // Once the file is on its way there is no telling why it stopped: the stream is cut and the asker,
              // who keeps what arrived, asks again.
              if (sending) return void (await stream.send.reset(1n).catch(() => {}))
              await sendError(stream.send, err instanceof Error ? err.message : String(err))
            }
            return await stream.send.finish()
          }
          out = { result: (await dispatch(conn, method, params)) ?? null }
        } catch (err) {
          out = { error: err instanceof Error ? err.message : String(err) }
        }
        await stream.send.writeAll(bytes(JSON.stringify(out)))
        await stream.send.finish()
      })().catch(() => {})
    }
    void watches.get(conn)?.stop().catch(() => {})
    watches.delete(conn)
    if (conns.get(remote) === conn) {
      conns.delete(remote)
      const peer = findPeer(remote)
      if (peer && !closed) opts.log(`p2p: ${peer.name} disconnected`)
    }
    // Idle connections time out; keep members connected so a search never waits on a dial.
    if (!closed && findPeer(remote)) {
      // The device was just reachable, so this is not the retry the throttle is for.
      lastDial.delete(remote)
      setTimeout(() => dial(remote), 2000)
      // The first attempt is skipped when the last dial was recent; this one is past the throttle.
      setTimeout(() => dial(remote), REDIAL_MS + 2000).unref?.()
    }
  }

  /** Connects to a member in the background. At most one attempt per member per REDIAL_MS. */
  function dial(peerId: string): void {
    const peer = findPeer(peerId)
    if (closed || !peer || conns.has(peerId) || Date.now() - (lastDial.get(peerId) ?? 0) < REDIAL_MS) return
    lastDial.set(peerId, Date.now())
    void (async () => {
      // Discovery by id finds the device's current address. With relays off, the addresses it last announced do:
      // those of its ticket, and the fixed ones it named.
      const addrs = []
      const fixed = await resolved(peer.addrs)
      try {
        const eid = iroh.EndpointId.fromString(peerId)
        if (opts.relay) addrs.push(new iroh.EndpointAddr(eid))
        const last = peer.ticket ? iroh.EndpointTicket.fromString(peer.ticket).endpointAddr() : null
        addrs.push(new iroh.EndpointAddr(eid, last?.relayUrl(), [...(last?.directAddresses() ?? []), ...fixed]))
      } catch (err) {
        // A stored id or address that does not parse (hand-edited settings) must not take the daemon down.
        opts.log(`p2p: cannot dial ${peer.name}: ${(err as Error).message}`)
      }
      for (const addr of addrs) {
        try {
          const conn = await timeout(endpoint.connect(addr, ALPN), DIAL_TIMEOUT_MS, 'dial')
          if (closed || conns.has(peerId)) return conn.close(0n, [])
          hold(peerId, conn)
          void serve(conn)
          void sync(conn).catch(() => {})
          return
        } catch {
          // try the next address
        }
      }
    })().catch((err) => opts.log(`p2p: dial failed: ${(err as Error).message}`))
  }

  void (async () => {
    for (;;) {
      const incoming = await endpoint.acceptNext().catch(() => null)
      if (!incoming) return
      void (async () => {
        const conn = await (await incoming.accept()).connect()
        const remote = conn.remoteId().toString()
        // Only members may send requests. A few others at a time get a moment to show they are one (`group`) or
        // to become one (`join`).
        if (!findPeer(remote)) {
          // A removed device that was away when it happened is told, so it stops calling.
          const group = opts.group()
          if (group && isRemoved(group, remote)) {
            await timeout(request(conn, 'group', { group }), TELL_TIMEOUT_MS, 'group').catch(() => {})
            return conn.close(0n, [])
          }
          if (!group || strangers >= MAX_STRANGERS) return conn.close(0n, [])
          strangers++
          let counted = true
          let waited = false
          const release = () => {
            if (counted) strangers--
            counted = false
          }
          // A device that waits to be let in stays connected for as long as its invite is good.
          const window = () => {
            release()
            if (findPeer(remote)) return
            // Only its newest connection: it cannot hold many open by asking again and again.
            if (pending?.asker?.id === remote && inviteOpen() && (askerConn === conn || !waited)) {
              if (askerConn !== conn) askerConn?.close(0n, [])
              askerConn = conn
              waited = true
              return void setTimeout(window, PAIR_WINDOW_MS).unref?.()
            }
            conn.close(0n, [])
          }
          setTimeout(window, PAIR_WINDOW_MS).unref?.()
          try {
            return await serve(conn)
          } finally {
            release()
          }
        }
        if (!conns.has(remote)) hold(remote, conn)
        await serve(conn)
      })().catch(() => {})
    }
  })()

  for (const peer of peers) dial(peer.id)
  void announce().catch((err) => opts.log(`p2p: ${(err as Error).message}`))
  opts.log(`p2p: listening as ${endpoint.id().fmtShort()} (${opts.relay ? 'relays on' : 'same network only'})`)

  return {
    id,
    port: Number(endpoint.boundSockets()[0]!.split(':').pop()),
    announce,
    async invite() {
      if (!opts.group()) {
        const group = createGroup(signer)
        apply(merge(group, records({ infos: [await ownInfo()] }, group), signer))
      }
      pending = { token: randomBytes(16), expiresAt: Date.now() + INVITE_TTL_MS }
      declined = null
      const expiresAt = Math.floor(pending.expiresAt / 1000)
      opts.log(`p2p: an invite was made, good for ${INVITE_TTL_MS / 60_000} minutes`)
      const ticket = await ownTicket()
      const group = opts.group()!.id
      if (opts.relay) {
        const founder = group === id ? [] : iroh.EndpointId.fromString(group).toBytes()
        return { invite: SHORT_INVITE_PREFIX + Buffer.from([...endpoint.id().toBytes(), ...pending.token, ...founder]).toString('base64url'), expiresAt }
      }
      // The fixed address goes in whether or not the endpoint lists it among its own, so a device on the same
      // tailnet joins with the invite alone.
      const own = endpoint.addr()
      const [fixed] = await resolved([opts.address()].filter((a) => a !== undefined))
      const reach = fixed && !own.directAddresses().includes(fixed) ? iroh.EndpointTicket.fromAddr(new iroh.EndpointAddr(endpoint.id(), own.relayUrl(), [fixed, ...own.directAddresses()])).toString() : ticket
      const body = JSON.stringify({ t: reach, s: pending.token.toString('hex'), g: group })
      return { invite: INVITE_PREFIX + Buffer.from(body).toString('base64url'), expiresAt }
    },
    async join(invite) {
      if (opts.group()) throw new Error('this device is already in a group; leave it first')
      let parsed: { s: string; g: string }
      let addr
      try {
        if (invite.startsWith(SHORT_INVITE_PREFIX)) {
          const raw = [...Buffer.from(invite.slice(SHORT_INVITE_PREFIX.length), 'base64url')]
          if (raw.length !== 48 && raw.length !== 80) throw new Error('length')
          const inviter = iroh.EndpointId.fromBytes(raw.slice(0, 32))
          parsed = { s: Buffer.from(raw.slice(32, 48)).toString('hex'), g: raw.length === 80 ? iroh.EndpointId.fromBytes(raw.slice(48)).toString() : inviter.toString() }
          addr = new iroh.EndpointAddr(inviter)
        } else {
          if (!invite.startsWith(INVITE_PREFIX)) throw new Error('prefix')
          const long = JSON.parse(Buffer.from(invite.slice(INVITE_PREFIX.length), 'base64url').toString('utf8')) as { t: string; s: string; g: string }
          if (typeof long.t !== 'string' || typeof long.s !== 'string' || typeof long.g !== 'string') throw new Error('fields')
          parsed = long
          addr = iroh.EndpointTicket.fromString(long.t).endpointAddr()
        }
      } catch {
        throw new Error('that is not a trove invite')
      }
      if (invite.startsWith(SHORT_INVITE_PREFIX) && !opts.relay) throw new Error('that invite finds the other device through the relays, which are off on this one')
      const conn = await timeout(endpoint.connect(addr, ALPN), DIAL_TIMEOUT_MS, 'connecting to the other device')
      const remote = conn.remoteId().toString()
      type Answer = { group?: unknown; version?: unknown; waiting?: unknown; name?: unknown } | null
      const failed = (err: unknown) => {
        conn.close(0n, [])
        // A device with no invite open hangs up on strangers.
        return /Closed/.test((err as Error).message) ? new Error('invite is not valid or has expired') : (err as Error)
      }
      const info = await ownInfo()
      const send = async () => (await timeout(request(conn, 'join', { token: parsed.s, info, ...(opts.asks ? { asks: true } : {}), ...ownVersion() }), GROUP_TIMEOUT_MS, 'joining')) as Answer
      let res: Answer
      try {
        if (remote === id) throw new Error('that invite is from this device')
        void serve(conn)
        res = await send()
      } catch (err) {
        throw failed(err)
      }
      const state = { name: typeof res?.name === 'string' ? cleanName(res.name) : 'the other device', code: joinCode(parsed.s, remote, id), cancelled: false }
      joining = state
      const joined = (async () => {
        try {
          // The other device answers at once that it has the request, and with its group once its user said yes.
          while (res?.waiting === true) {
            await new Promise((done) => setTimeout(done, opts.joinPollMs ?? JOIN_POLL_MS))
            if (state.cancelled || closed) throw new Error('stopped waiting to join')
            res = await send()
          }
          // The invite names the group; what the other device sends must lead from its founder to both of us.
          const group = merge({ id: parsed.g, adds: [], removals: [], infos: [] }, res?.group, signer)
          const now = members(group)
          if (!now.includes(id) || !now.includes(remote)) throw new Error('the other device did not add this one to its group')
          const old = conns.get(remote)
          hold(remote, conn)
          if (old && old !== conn) old.close(0n, [])
          heard(remote, res)
          apply(group)
          return findPeer(remote)!
        } catch (err) {
          throw failed(err)
        } finally {
          if (joining === state) joining = null
        }
      })()
      // Whoever called may not be listening yet when it fails.
      joined.catch(() => {})
      return { name: state.name, code: state.code, joined }
    },
    joining: () => (joining ? { name: joining.name, code: joining.code } : null),
    cancelJoin() {
      if (joining) joining.cancelled = true
    },
    asking() {
      const ask = pending?.asker
      return ask && !ask.approved && inviteOpen() ? { id: ask.id, name: ask.name, code: joinCode(pending!.token.toString('hex'), id, ask.id), expiresAt: Math.floor(pending!.expiresAt / 1000) } : null
    },
    answer(askId, approve) {
      const ask = pending?.asker
      if (!ask || ask.id !== askId || !inviteOpen()) throw new Error('no device is asking to join')
      if (approve) {
        opts.log(`p2p: ${ask.name} was allowed to join`)
        ask.approved = true
        return
      }
      opts.log(`p2p: ${ask.name} was not allowed to join`)
      declined = ask.id
      pending = null
    },
    async ask(method, params, timeoutMs, only) {
      const answers = await Promise.all(
        peers.filter((peer) => !only || only.includes(peer.id)).map(async (peer) => {
          const conn = conns.get(peer.id)
          if (!conn) {
            dial(peer.id)
            return null
          }
          try {
            return { peer, result: await timeout(request(conn, method, typeof params === 'function' ? (params as (peer: Peer) => unknown)(peer) : params), timeoutMs, method) }
          } catch (err) {
            opts.log(`p2p: ${peer.name}: ${(err as Error).message}`)
            return null
          }
        }),
      )
      return answers.filter((a) => a !== null)
    },
    async call(peerId, method, params, timeoutMs) {
      const conn = conns.get(peerId)
      if (!conn) {
        dial(peerId)
        throw new Error('that device is not connected')
      }
      return timeout(request(conn, method, params), timeoutMs, method)
    },
    async download(peerId, params, part, progress, maxSize) {
      const conn = conns.get(peerId)
      if (!conn) {
        dial(peerId)
        throw new Error('that device is not connected')
      }
      const stream = await conn.openBi()
      await stream.send.writeAll(bytes(JSON.stringify({ method: 'file', params: { ...params, ...resumePoint(part) } })))
      await stream.send.finish()
      return receiveFile(stream.recv, part, progress, maxSize)
    },
    peers() {
      return peers.map((peer) => {
        const path = conns.get(peer.id)?.paths().find((p) => p.isSelected)
        return { id: peer.id, name: peer.name, connected: conns.has(peer.id), path: path ? (path.isRelay ? 'relay' : 'direct') : null, ...(path ? { at: path.remoteAddr } : {}), ...peerVersion(opts.versions.get(peer.id), VERSION) }
      })
    },
    addedBy: (peerId) => (opts.group() ? addedBy(opts.group()!, peerId, id) : []),
    async remove(peerId, code, withAdded = []) {
      const group = opts.group()
      if (!group) return
      let by = signer
      if (group.recovery && peerId !== id) {
        if (!code) throw new Error('this group has a recovery code, which is needed to remove a device: trove peer remove <id>')
        by = recoverySigner(code)
        if (by.id !== group.recovery.key) throw new Error('that is not the recovery code of this group')
      }
      // The devices a stolen one let in go with it when the user says so: each is removed, and none is vouched for.
      // Only those the user was shown: one let in since is not taken out unseen.
      const out = [peerId, ...(peerId !== id ? addedBy(group, peerId, id).filter((m) => withAdded.includes(m)) : [])]
      const next = merge(group, records({ removals: out.map((m) => signRemoval(by, group, m, out)) }, group), signer)
      // Everyone connected hears it first, the removed device included: afterwards it is hung up on.
      await Promise.all([...conns.values()].map((conn) => timeout(request(conn, 'group', { group: next }), TELL_TIMEOUT_MS, 'group').catch(() => {})))
      removing = true
      try {
        apply(next)
      } finally {
        removing = false
      }
    },
    async recovery() {
      const group = opts.group()
      if (!group) throw new Error('this device is not in a group')
      if (group.recovery) throw new Error('this group already has a recovery code')
      if (group.id !== id) throw new Error('only the device that created the group can turn the recovery code on')
      // 125 bits, in letters and digits that are not mistaken for one another.
      const code = [...randomBytes(25)].map((b, i) => (i && i % 5 === 0 ? '-' : '') + '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[b & 31]).join('')
      if (apply(merge(group, records({ recovery: signRecovery(signer, group, recoverySigner(code).id) }, group), signer))) share()
      return code
    },
    async close() {
      closed = true
      for (const conn of conns.values()) conn.close(0n, [])
      conns.clear()
      const ended = endpoint.close()
      await (opts.closeWaitMs ? Promise.race([ended, Bun.sleep(opts.closeWaitMs)]) : ended)
    },
  }
}
