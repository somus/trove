// Device sharing: the group this device is in, what it answers the others, the copies it keeps of their catalogs
// and text, and the files it fetches from them. The endpoint exists only while this device is in a group, so a
// daemon that never invited or joined a device makes no network contact for it.
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, join } from 'node:path'
import type { TroveStore } from '../db/store.ts'
import { DEFAULT_LIMIT, PEER_MAX_LIMIT } from '../engine-search.ts'
import { provenanceOf } from '../search/provenance.ts'
import { type P2pSettings, readSettings, updateSettings } from '../settings.ts'
import { dropRemotePictures, isSmallJpeg, MAX_KEPT_BYTES } from '../thumbs.ts'
import type { Embedder, Engine, Item, Peer, SearchHit, Wanted } from '../types.ts'
import { createAwayHits } from './away-hits.ts'
import { cleanPeerAccounts, cleanPeerMessage } from './hits.ts'
import { BUCKET, cleanFingerprints, cleanItems, fingerprints } from './catalog.ts'
import { members } from './group.ts'
import { createHoldings } from './holdings.ts'
import { type SecretStore, forgetKey } from './key.ts'
import { type P2pNode, isHostName, startP2p } from './node.ts'
import { markFromElsewhere, safeName, sizeLimit } from './received.ts'
import { TransferRefused, discardPart } from './transfer.ts'
import { cleanPassages, PASSAGE_SNIPPET_CHARS } from './vectors.ts'

/** Most text one device in the group may fetch at once: its reply must fit the transport's limit. */
const PEER_MAX_TEXT_CHARS = 300_000
const PEER_FETCH_TIMEOUT_MS = 15_000
/** Text read by one device within this many seconds of its last is one entry in the record of what was given out. */
const GIVEN_JOIN_S = 60
/** Passages of one file sent per reply, and the most kept for one file. */
const VECTOR_PAGE = 400
const MAX_ITEM_PASSAGES = 5000
/** What this release can take from another device, told to each as they connect. `holdings`: it says what it holds copies of, and is told so. */
export const PEER_CAPABILITIES = ['accounts', 'holdings']
/** The most files of one device that are listed here. A device that says it has more is one that was taken over, or a mistake. */
export const MAX_DEVICE_FILES = 2_000_000
/** How often the copy of each connected device's catalog is brought up to date. */
const CATALOG_INTERVAL_MS = 10 * 60 * 1000
/** How often this device checks whether what it shares has changed, to tell the others. */
const CATALOG_ANNOUNCE_MS = 30_000
/** A part of a copy nobody is waiting for is deleted after this long. */
const STALE_PART_MS = 7 * 24 * 3600 * 1000
/** The port the endpoint binds when the user gives a fixed address without one. */
const P2P_PORT = 47610
/** How often the Tailscale client is asked whether this device's address on the tailnet has changed. */
const TAILNET_INTERVAL_MS = 60_000
const PEER_MAX_QUERY_CHARS = 1000

export interface SharingOptions {
  store: TroveStore
  dataDir: string
  log: (line: string) => void
  notify: (text: string) => void
  /** The system's store of secrets, for the device's key; null keeps the key in a file. */
  secrets: SecretStore | null
  now: () => number
  /** The model of this device's own vectors, which it names to a device that asks for them. */
  embedder: Embedder
  /** The model that embeds a query for what is kept of the other devices. */
  queryModel: () => Embedder
  /** The model the kept vectors must come from. */
  keptModel: string
  /** Whether the engine is shutting down. */
  closing: () => boolean
  /** The engine's own search and text, which answer the other devices. */
  search: Engine['search']
  getItemText: Engine['getItemText']
  /** A message of an account here, whole, and a file that came with one, fetched to this machine. */
  getMessage: Engine['getMessage']
  accountFile: (item: Item) => Promise<{ path: string }>
  /** The small picture of one of this device's files as a JPEG, which another device is sent; null when it has none. */
  picture: (item: Item) => Promise<Uint8Array | null>
  /** This device's address on its tailnet, or null. Absent: it is never looked for. */
  tailnet?: () => Promise<string | null>
  /** The version this device tells the others; null tells none. */
  version: string | null
  /** False joins as a release from before a device was asked about did. */
  asks: boolean
  /** How often this device asks again while it waits to be let in. Default 1 s. */
  joinPollMs?: number
  /** The longest closing waits for the endpoint. Default: until it is closed. */
  closeWaitMs?: number
  /** Starts the models a search here needs. */
  warm: () => void
}

type SharingMethods = Pick<Engine, 'p2pStatus' | 'peerInvite' | 'peerJoin' | 'peerJoinCancel' | 'peerAnswer' | 'removePeer' | 'peerRecovery' | 'leaveGroup' | 'setShared' | 'getRemoteText' | 'getRemoteMessage' | 'getRemoteFile' | 'cancelRemoteFile' | 'setKeepText' | 'setPeerAddress'>

export function createSharing(deps: SharingOptions) {
  const { store, dataDir, log, notify, now, embedder, queryModel, keptModel } = deps
  const readP2p = (): P2pSettings => {
    try {
      return readSettings(dataDir).p2p ?? { enabled: false }
    } catch {
      return { enabled: false }
    }
  }
  let p2p = readP2p()
  const changeP2p = (change: (p: P2pSettings) => void) => {
    p2p = updateSettings((s) => {
      s.p2p ??= { enabled: false }
      change(s.p2p)
    }, dataDir).p2p!
  }
  const portOf = (address: string) => Number(address.slice(address.lastIndexOf(':') + 1))
  const deviceName = () => p2p.name ?? hostname().replace(/\.local$/, '')
  let node: P2pNode | null = null
  // What each device said its version is outlives the endpoint, which starts again when the settings change.
  const versions = new Map<string, string | null>()
  // So does what each said it can take. A device that has not said it knows accounts is given folders alone:
  // a release from before them would keep a message as a file it cannot read.
  const can = new Map<string, Set<string>>()
  const plain = (peer: { id: string }) => !can.get(peer.id)?.has('accounts')
  const holdings = createHoldings(store, () => ({ devices: p2p.group ? members(p2p.group) : [], sourceIds: listedSources() }))
  // The address found on a tailnet stands in for one typed in, on the port the endpoint has.
  let tailnet: string | null = null
  const looksForTailnet = () => deps.tailnet !== undefined && !p2p.address && p2p.tailscale !== false
  const findTailnet = async () => {
    const found = looksForTailnet() ? await deps.tailnet!().catch(() => null) : null
    if (found !== tailnet) log(found ? `p2p: this device is at ${found} on its tailnet` : 'p2p: this device has no address on a tailnet any more')
    return (tailnet = found)
  }
  const address = () => p2p.address ?? (tailnet && node ? `${tailnet}:${node.port}` : undefined)
  let starting: Promise<P2pNode> | null = null
  /** Why the last start failed, until one works: a status would otherwise say "not yet" for good. */
  let startError: string | undefined
  // Closing an endpoint takes seconds, and the key of a device that left is deleted only after it. A start waits
  // for that: a device joining again straight away would otherwise come back under the key that was removed.
  let stopping: Promise<void> = Promise.resolve()
  const startNode = () =>
    (starting ??= (async () => {
      await stopping
      if (!p2p.enabled) changeP2p((p) => (p.enabled = true))
      await findTailnet()
      const start = (port?: number) => startP2p({
        dataDir: dataDir,
        secrets: deps.secrets,
        name: deviceName(),
        relay: p2p.relay !== false,
        address,
        ...(port ? { port } : {}),
        version: deps.version,
        asks: deps.asks,
        ...(deps.joinPollMs ? { joinPollMs: deps.joinPollMs } : {}),
        ...(deps.closeWaitMs ? { closeWaitMs: deps.closeWaitMs } : {}),
        versions,
        capabilities: PEER_CAPABILITIES,
        can,
        group: () => p2p.group ?? null,
        setGroup(group) {
          if (group) return changeP2p((p) => (p.group = group))
          // Out of the group: nothing is left to listen for, and the key that was a member is done with.
          changeP2p((p) => {
            p.enabled = false
            delete p.group
          })
          store.keepRemoteDevices([])
          holdings.keep([])
          void stopNode()
        },
        log,
        notice: notify,
        connected(peer) {
          void syncCatalog(peer.id).catch((err) => log(`p2p: catalog of ${peer.name}: ${(err as Error).message}`))
          void fetchWanted(peer.id)
        },
        // A catalog given or taken before the two had said what they can take is a guess: both are done again.
        told(peer) {
          void connected().then((n) => n.call(peer.id, 'catalogChanged', {}, PEER_FETCH_TIMEOUT_MS)).catch(() => {})
          void syncCatalog(peer.id).catch(() => {})
        },
        async file(params, peer) {
          const item = sharedItem(params, plain(peer))
          const { absolutePath, sourceName, account } = provenanceOf(store, item)
          // A file that came with a message is fetched from its account first, as when it is opened here.
          const path = account ? (await deps.accountFile(item)).path : absolutePath
          if (!path) throw new Error('that file is on a drive that is not connected')
          return { path, name: item.title, sent: () => gave(peer, 'file', item.title, sourceName) }
        },
        async handle(method, params, peer) {
          // What the device shares has changed: bring the copy of its catalog up to date now, not at the next round.
          if (method === 'catalogChanged') return void syncCatalog(peer.id).catch(() => {})
          if (method === 'holds') {
            if (can.get(peer.id)?.has('holdings')) holdings.reported(peer.id, (params as { sourceIds?: unknown } | null)?.sourceIds)
            return
          }
          // A search is coming: the query model, stopped after a while without one, takes longer to start than
          // the asking device waits for an answer.
          if (method === 'warm') return deps.warm()
          if (method === 'text') {
            const { maxChars, of } = (params ?? {}) as { maxChars?: unknown; of?: unknown }
            const max = Math.min(PEER_MAX_TEXT_CHARS, typeof maxChars === 'number' && maxChars > 0 ? maxChars : PEER_MAX_TEXT_CHARS)
            if (typeof of === 'string') {
              // The text of a device that is away, from the copy kept here. Its owner shared it with the group.
              const id = (params as { itemId?: unknown }).itemId
              const text = of !== peer.id && typeof id === 'number' ? store.remoteText(of, id) : null
              if (text === null) throw new Error('no such file')
              const kept = store.getRemoteItem(of, id as number)
              gave(peer, 'text', kept?.title ?? '', kept?.sourceName ?? null)
              return { title: kept?.title ?? '', text: text.slice(0, max), truncated: text.length > max }
            }
            const item = sharedItem(params, plain(peer))
            const doc = await deps.getItemText({ itemId: item.id, maxChars: max })
            gave(peer, 'text', item.title, doc.provenance.sourceName)
            return { title: item.title, text: doc.text, truncated: doc.truncated }
          }
          if (method === 'message') {
            const quoted = (params as { quoted?: unknown } | null)?.quoted === true
            const read = await deps.getMessage({ itemId: sharedItem(params, plain(peer)).id, maxChars: PEER_MAX_TEXT_CHARS, ...(quoted ? { quoted } : {}) })
            gave(peer, 'text', read.item.title, read.provenance.sourceName)
            return {
              itemId: read.item.id, title: read.item.title, mtime: read.item.mtime, author: read.item.author, link: read.item.link, webLink: read.webLink,
              text: read.text, truncated: read.truncated, quoted: read.quoted?.slice(0, PEER_MAX_TEXT_CHARS), recipients: read.recipients,
              attachments: read.attachments.map((a) => ({ itemId: a.id, title: a.title, ext: a.ext, kind: a.kind, size: a.size })),
            }
          }
          if (method === 'thumbnail') {
            const item = sharedItem(params, plain(peer))
            const data = await deps.picture(item)
            return { mtime: item.mtime, jpeg: data ? Buffer.from(data).toString('base64') : null }
          }
          if (method === 'vectors') {
            const from = (params as { from?: unknown } | null)?.from
            // A device from before pictures were shared takes every vector for one of text: it gets those only.
            const media = (params as { media?: unknown } | null)?.media === true
            // Vectors are asked for by a device that keeps text, and an account's text is kept nowhere but here.
            const passages = store.itemVectors(sharedItem(params, true).id, typeof from === 'number' && from > 0 ? Math.floor(from) : 0, VECTOR_PAGE + 1, media)
            return {
              model: embedder.modelId,
              more: passages.length > VECTOR_PAGE,
              passages: passages.slice(0, VECTOR_PAGE).map((p) => ({ v: Buffer.from(p.v).toString('base64'), snippet: p.text.slice(0, PASSAGE_SNIPPET_CHARS), ...(media ? { kind: p.kind, second: p.second } : {}) })),
            }
          }
          const shared = p2p.sharedSourceIds ?? []
          // The catalog is copied to every device and stays there while this one is away: folders, and the accounts chosen for it.
          if (method === 'catalog' || method === 'catalogPage') holdings.sent(peer.id, plain(peer) ? sharedFolders() : listedSources())
          if (method === 'catalog') return { buckets: [...fingerprints(store.catalogItems(plain(peer) ? sharedFolders() : listedSources()))], accounts: plain(peer) ? [] : sharedAccounts() }
          if (method === 'catalogPage') {
            const bucket = (params as { bucket?: unknown } | null)?.bucket
            if (typeof bucket !== 'number' || !Number.isInteger(bucket) || bucket < 0) throw new Error('catalogPage: bucket must be a number')
            return { items: [...store.catalogItems(plain(peer) ? sharedFolders() : listedSources(), bucket)] }
          }
          if (method !== 'search') throw new Error(`unknown method: ${method.slice(0, 100)}`)
          const q = params as { query?: unknown; limit?: unknown; mode?: unknown; sourceIds?: unknown; folders?: unknown }
          if (typeof q?.query !== 'string') throw new Error('search: query must be a string')
          if (q.query.length > PEER_MAX_QUERY_CHARS) throw new Error('search: query is too long')
          const limit = Math.min(PEER_MAX_LIMIT, typeof q.limit === 'number' ? q.limit : DEFAULT_LIMIT)
          // The asker may narrow the search to some of the shared sources, never widen it.
          // An agent on the asking device is kept to folders: an account is opened to agents only where it is signed in.
          const open = q.folders === true || plain(peer) ? sharedFolders() : shared
          const within = Array.isArray(q.sourceIds) ? open.filter((id) => (q.sourceIds as unknown[]).includes(id)) : open
          const res = await deps.search({
            query: q.query,
            limit,
            ...(q.mode === 'keyword' ? { mode: 'keyword' as const } : {}),
            // Only the shared folders, and a query cannot name the others.
            filters: { sourceIds: within },
            scopeVocabulary: true,
            local: true,
          })
          // Paths on this machine mean nothing to the asking device.
          const hits: Array<SearchHit & { onBehalf?: string }> = res.hits.map((h) => ({ ...h, provenance: { ...h.provenance, absolutePath: null } }))
          // A device that keeps the others' text answers for the ones that are away. The asker drops what it got
          // from those devices themselves.
          if (p2p.keepText && node && !Array.isArray(q.sourceIds)) {
            const away = node.peers().filter((d) => d.id !== peer.id && !d.connected)
            for (const hit of (await awayHits(away, res.parsed, limit, q.mode === 'keyword', false)).hits) hits.push({ ...hit, onBehalf: hit.provenance.device!.id })
          }
          return { hits, keywordOnly: res.keywordOnly }
        },
      })
      // A typed address names its port. One found on a tailnet takes the usual port, so the others find the device
      // there after it starts again, or any port when another program has that one.
      node = p2p.address ? await start(portOf(p2p.address)) : tailnet ? await start(P2P_PORT).catch(() => start()) : await start()
      if (tailnet) void node.announce().catch(() => {})
      startError = undefined
      return node
    })().catch((err) => {
      starting = null
      startError = (err as Error).message
      throw err
    }))
  /** The item another device asks for, if it is in a folder this device shares. Otherwise it does not exist. */
  /** Records what a device of the group was given. A device that keeps text takes that of every file in one go. */
  function gave(peer: Peer, act: 'text' | 'file', what: string, place: string | null): void {
    store.addGiven({ at: now(), via: 'device', who: peer.name, act, what, place, n: 1 }, act === 'text' ? GIVEN_JOIN_S : undefined)
  }
  function sharedItem(params: unknown, folders = false): Item {
    const id = (params as { itemId?: unknown } | null)?.itemId
    const item = typeof id === 'number' && Number.isInteger(id) ? store.getItem(id) : null
    if (!item || !(folders ? sharedFolders() : (p2p.sharedSourceIds ?? [])).includes(item.sourceId)) throw new Error('no such file')
    return item
  }
  /** The shared accounts by name: all another device knows of them until it searches. */
  function sharedAccounts(): Array<{ id: number; name: string }> {
    const shared = new Set(p2p.sharedSourceIds ?? [])
    return store.listSources().filter((s) => s.volumeUuid === null && shared.has(s.id)).map((s) => ({ id: s.id, name: s.name }))
  }
  /** What the catalog lists: the shared folders, and the shared accounts chosen to be found while this device is away. */
  function listedSources(): number[] {
    const shared = new Set(p2p.sharedSourceIds ?? [])
    return [...sharedFolders(), ...(p2p.catalogAccountIds ?? []).filter((id) => shared.has(id))]
  }
  /** The shared sources that are folders. An account that is shared is searched and read, and copied nowhere. */
  function sharedFolders(): number[] {
    const folders = new Set(store.listSources().filter((s) => s.volumeUuid !== null).map((s) => s.id))
    return (p2p.sharedSourceIds ?? []).filter((id) => folders.has(id))
  }
  /** The running endpoint, for a request to another device. */
  async function connected(): Promise<P2pNode> {
    const running = await starting?.catch(() => null)
    if (!running) throw new Error('device sharing is off')
    return running
  }

  // Each device keeps a copy of what the others share, by name (p2p/catalog.ts), to search while they are away.
  // Per device being synced: whether it was asked for again meanwhile. What it shares may have changed after the
  // round read it, so that round is followed by another.
  const syncing = new Map<string, boolean>()
  /** The number of files each device was last said to share. */
  const counted = new Map<string, number>()
  /** The devices whose list was cut short, so that it is said once. */
  const capped = new Set<string>()
  // The accounts each device said it shares, held while the daemon runs: they answer only while it is connected.
  const theirAccounts = new Map<string, Array<{ id: number; name: string }>>()
  async function syncCatalog(device: string): Promise<void> {
    if (syncing.has(device)) return void syncing.set(device, true)
    syncing.set(device, false)
    /** What the device shares changed again: the text and vectors still to fetch wait, for some of what is here may have to go. */
    const outdated = () => syncing.get(device) === true
    const theirSources = () => new Set([...store.remoteSources(device), ...(theirAccounts.get(device) ?? [])].map((s) => s.id))
    try {
      const n = await connected()
      const listed = await n.call(device, 'catalog', {}, PEER_FETCH_TIMEOUT_MS)
      const theirs = cleanFingerprints(listed)
      const before = theirSources()
      theirAccounts.set(device, cleanPeerAccounts(listed))
      const mine = fingerprints(store.remoteCatalog(device))
      const name = n.peers().find((p) => p.id === device)?.name ?? device.slice(0, 10)
      let changed = 0
      // What a device lists is its own word, and this device stores it: only so many files, each part of
      // the list counted by how much it grows, and nothing new once the disk is down to its reserve.
      const had = new Map<number, number>()
      for (const i of store.remoteCatalog(device)) had.set(Math.floor(i.itemId / BUCKET), (had.get(Math.floor(i.itemId / BUCKET)) ?? 0) + 1)
      let room = MAX_DEVICE_FILES - store.remoteSources(device).reduce((sum, s) => sum + s.files, 0)
      let over = false
      for (const [bucket, hash] of theirs) {
        if (mine.get(bucket) === hash) continue
        const full = sizeLimit(dataDir, null) === 0
        if (!mine.has(bucket) && (full || room < BUCKET)) {
          over = true
          continue
        }
        let items = cleanItems(await n.call(device, 'catalogPage', { bucket }, PEER_FETCH_TIMEOUT_MS), bucket)
        // A part seen before may grow too: it is kept only while the whole stays within the bound.
        // Without the room, nothing new is taken, and what is no longer shared goes all the same.
        if (full || items.length - (had.get(bucket) ?? 0) > room) {
          over = true
          items = items.filter((i) => store.getRemoteItem(device, i.itemId))
        }
        room -= items.length - (had.get(bucket) ?? 0)
        store.setRemoteBucket(device, bucket, items)
        changed++
      }
      for (const bucket of mine.keys()) if (!theirs.has(bucket)) (store.setRemoteBucket(device, bucket, []), changed++)
      const now = theirSources()
      if ([...before].some((id) => !now.has(id))) {
        dropRemotePictures(join(dataDir, 'thumbs'), device, (id) => store.getRemoteItem(device, id) !== null)
        store.wipeRemoteRemoved()
      }
      if (can.get(device)?.has('holdings')) await n.call(device, 'holds', { sourceIds: [...new Set(store.remoteSources(device).map((s) => s.id))] }, PEER_FETCH_TIMEOUT_MS).catch(() => {})
      // Said when the number of files moves. One file that is written all day (a log among the shared folders)
      // changes the catalog every half minute, and would fill this device's log with the same line.
      const files = changed ? store.remoteSources(device).reduce((sum, s) => sum + s.files, 0) : counted.get(device)
      if (over && !capped.has(device)) log(`p2p: ${name} lists more files than are kept for one device, or the disk is nearly full: the rest are not listed here`)
      if (over) capped.add(device)
      else capped.delete(device)
      if (files !== undefined && files !== counted.get(device)) log(`p2p: what ${name} shares has changed: ${files} files now`)
      if (files !== undefined) counted.set(device, files)
      let kept = 0
      // A device asked to keep the others' text fetches what is new or changed, one file at a time: the vectors of
      // its passages, to find it by meaning (a device on another model keeps its own), and then the text.
      while (p2p.keepText && !outdated() && !deps.closing() && sizeLimit(dataDir, null) > 0) {
        const due = store.remoteVectorsDue(device, 20)
        if (!due.length) break
        for (const item of due) {
          if (outdated()) break
          const passages: ReturnType<typeof cleanPassages> = []
          try {
            for (let more = true; more && passages.length < MAX_ITEM_PASSAGES; ) {
              const page = (await n.call(device, 'vectors', { itemId: item.itemId, from: passages.length, media: true }, PEER_FETCH_TIMEOUT_MS)) as { model?: unknown; more?: unknown } | null
              if (page?.model !== keptModel) break
              const got = cleanPassages(page, VECTOR_PAGE)
              passages.push(...got)
              more = page.more === true && got.length > 0
            }
          } catch (err) {
            if (!/no such file/.test((err as Error).message)) return
          }
          store.setRemoteVectors(device, item.itemId, item.indexedAt, passages)
        }
      }
      while (p2p.keepText && !outdated() && !deps.closing() && sizeLimit(dataDir, null) > 0) {
        const due = store.remoteTextDue(device, 20)
        if (!due.length) break
        for (const item of due) {
          if (outdated()) break
          let text = ''
          try {
            text = String(((await n.call(device, 'text', { itemId: item.itemId }, PEER_FETCH_TIMEOUT_MS)) as { text?: unknown } | null)?.text ?? '').slice(0, PEER_MAX_TEXT_CHARS)
          } catch (err) {
            // Gone or no longer shared: nothing to keep. Anything else is the connection, and the round ends.
            if (!/no such file/.test((err as Error).message)) return
          }
          store.setRemoteText(device, item.itemId, item.indexedAt, text)
          kept++
        }
      }
      if (kept) log(`p2p: the text of ${kept} files of ${name} is kept here now`)
    } finally {
      const again = syncing.get(device)
      syncing.delete(device)
      if (again && !deps.closing()) void syncCatalog(device).catch((err) => log(`p2p: catalog of ${device.slice(0, 10)}: ${(err as Error).message}`))
    }
  }
  /** Removes what belongs to devices no longer in the group, and transfers nobody is waiting for. */
  function tidy(peerIds: string[]): void {
    store.keepRemoteDevices(peerIds)
    holdings.keep(peerIds)
    try {
      const allowed = readSettings(dataDir).mcp.allowedDevices
      if (allowed?.some((d) => !peerIds.includes(d.id))) updateSettings((s) => (s.mcp.allowedDevices = s.mcp.allowedDevices?.filter((d) => peerIds.includes(d.id))), dataDir)
    } catch {}
    const wanted = new Set(store.listWanted().map((w) => partOf(w)))
    try {
      for (const name of readdirSync(transfersDir)) {
        const file = join(transfersDir, name)
        if (!wanted.has(file.replace(/\.json$/, '')) && Date.now() - statSync(file).mtimeMs > STALE_PART_MS) rmSync(file, { force: true })
      }
    } catch {}
  }
  const catalogTimer = setInterval(() => {
    if (!node) return
    const peers = node.peers()
    tidy(peers.map((p) => p.id))
    for (const p of peers) if (p.connected) void syncCatalog(p.id).catch((err) => log(`p2p: catalog of ${p.name}: ${(err as Error).message}`))
  }, CATALOG_INTERVAL_MS)
  catalogTimer.unref?.()
  // The others are told when what this device shares has changed, so their copies follow within the minute.
  let announced = ''
  const announceTimer = setInterval(() => {
    if (!node) return
    const stamp = store.catalogStamp(listedSources())
    if (stamp === announced) return
    announced = stamp
    void node.ask('catalogChanged', {}, PEER_FETCH_TIMEOUT_MS)
  }, CATALOG_ANNOUNCE_MS)
  announceTimer.unref?.()
  // A tailnet address changes rarely, and without a word: the group is told within the minute.
  const tailnetTimer = setInterval(async () => {
    if (!node || !deps.tailnet) return
    const before = tailnet
    if ((await findTailnet()) !== before) void node?.announce().catch(() => {})
  }, TAILNET_INTERVAL_MS)
  tailnetTimer.unref?.()

  const awayHits = createAwayHits({ store, keepText: () => p2p.keepText === true, queryModel })

  // Files asked for from another device stay wanted until they are here: a device that is away, or a copy cut
  // short, is taken up again when the device next connects.
  const transfersDir = join(dataDir, 'transfers')
  const partOf = (want: { device: string; itemId: number }) => join(transfersDir, `${want.device.replace(/[^a-z0-9]/gi, '').slice(0, 32)}-${want.itemId}.part`)
  const fetching = new Map<string, { run: Promise<{ path: string; size: number } | null>; want: Wanted; received: number; size: number; cancelled: boolean }>()
  /** Copies one wanted file. Null if the device cannot be reached now; throws if it will not give the file. */
  function fetchOne(want: Wanted): Promise<{ path: string; size: number } | null> {
    const key = `${want.device} ${want.itemId}`
    let active = fetching.get(key)
    if (!active) {
      const state = { want, received: 0, size: 0, cancelled: false, run: undefined as unknown as Promise<{ path: string; size: number } | null> }
      state.run = (async () => {
        const n = await connected()
        mkdirSync(transfersDir, { recursive: true })
        const part = partOf(want)
        const listed = store.getRemoteItem(want.device, want.itemId)
        state.size = listed?.size ?? 0
        // What the other copies have still to take, by the size each said or was listed with.
        const owed = [...fetching.values()].reduce((sum, other) => sum + (other === state ? 0 : Math.max(0, other.size - other.received)), 0)
        let header
        try {
          header = await n.download(
            want.device,
            { itemId: want.itemId },
            part,
            (received, size) => {
              if (state.cancelled) throw new TransferRefused('cancelled')
              Object.assign(state, { received, size })
            },
            sizeLimit(transfersDir, listed?.size ?? null, owed),
          )
        } catch (err) {
          if (state.cancelled) discardPart(part)
          if (!(err instanceof TransferRefused)) return null
          store.removeWanted(want.device, want.itemId)
          throw err
        }
        // The name is the one this device listed the file under, which is what the user chose. The other device's
        // word for it is used only for a file not listed here yet, and never over a file that is there.
        const name = safeName(listed?.title ?? header.name)
        const dir = want.dir ?? join(homedir(), 'Downloads')
        mkdirSync(dir, { recursive: true })
        const dot = name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length
        let path = join(dir, name)
        for (let i = 1; existsSync(path); i++) path = join(dir, `${name.slice(0, dot)} (${i})${name.slice(dot)}`)
        try {
          renameSync(part, path)
        } catch {
          // Another volume.
          copyFileSync(part, path)
          rmSync(part, { force: true })
        }
        utimesSync(path, new Date(), new Date(header.mtime))
        markFromElsewhere(path)
        store.removeWanted(want.device, want.itemId)
        return { path, size: header.size }
      })().finally(() => fetching.delete(key))
      active = state
      fetching.set(key, active)
    }
    return active.run
  }
  async function fetchWanted(device: string): Promise<void> {
    for (const want of store.listWanted(device)) {
      const got = await fetchOne(want).catch((err) => log(`p2p: could not copy ${want.name}: ${(err as Error).message}`))
      if (!got) continue
      log(`p2p: copied ${want.name} to ${got.path}`)
      // The user asked for this a while ago and is not looking: say that it is here.
      notify(`${basename(got.path)} was copied from ${node?.peers().find((p) => p.id === device)?.name ?? 'another device'} to ${want.dir ?? 'Downloads'}`)
    }
  }
  function stopNode(): Promise<void> {
    stopping = (async () => {
      const running = await starting?.catch(() => null)
      node = null
      starting = null
      await running?.close()
      if (!p2p.group) await forgetKey(dataDir, deps.secrets)
    })()
    return stopping
  }
  if (p2p.keepText) queryModel().warm?.()
  if (p2p.enabled) startNode().catch((err) => log(`p2p: could not start: ${(err as Error).message}`))

  /** Set when the user stops a join, which may be before there is a request to stop. */
  let joinStopped = false
  const methods: SharingMethods = {
    async p2pStatus() {
      // Just after the daemon starts, the endpoint is still coming up.
      const running = (await starting?.catch(() => null)) ?? null
      const listed = new Set(listedSources())
      const unlisted = store.listSources().map((s) => s.id).filter((id) => !listed.has(id))
      return {
        enabled: p2p.enabled,
        id: running?.id ?? null,
        ...(running === null && startError !== undefined ? { error: startError } : {}),
        name: deviceName(),
        relay: p2p.relay !== false,
        address: address() ?? null,
        addressFound: !p2p.address && address() !== undefined,
        addressOff: !p2p.address && p2p.tailscale === false,
        sharedSourceIds: p2p.sharedSourceIds ?? [],
        catalogAccountIds: p2p.catalogAccountIds ?? [],
        keepText: p2p.keepText === true,
        recovery: p2p.group?.recovery !== undefined,
        founder: running !== null && p2p.group?.id === running.id,
        joining: running?.joining() ?? null,
        asking: running?.asking() ?? null,
        waiting: store.listWanted().filter((w) => !fetching.has(`${w.device} ${w.itemId}`)),
        transfers: [...fetching.values()].map((t) => ({ device: t.want.device, itemId: t.want.itemId, name: t.want.name, received: t.received, size: t.size })),
        peers: (running?.peers() ?? []).map((p) => {
          const held = store.remoteSources(p.id)
          const sources = held.filter((s) => !s.account).map(({ account: _, ...s }) => s)
          const listed = held.filter((s) => s.account)
          const accounts = [...listed.map((s) => ({ id: s.id, name: s.name, files: s.files })), ...(p.connected ? (theirAccounts.get(p.id) ?? []) : []).filter((a) => !listed.some((s) => s.id === a.id)).map((a) => ({ ...a, files: 0 }))]
          const names = new Map(running!.peers().map((x) => [x.id, x.name]))
          const copies = holdings.of(p.id, unlisted)
          return { ...p, ...(copies.length ? { copies } : {}), added: running!.addedBy(p.id).flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)! }] : [])), sources, accounts, files: sources.reduce((n, s) => n + s.files, 0) }
        }),
      }
    },
    async peerInvite() {
      return (await startNode()).invite()
    },
    async peerJoin(input) {
      if (p2p.group) throw new Error('this device is already in a group; leave it first')
      try {
        joinStopped = false
        const running = await startNode()
        const asked = await running.join(input.invite)
        // The user may have stopped it while the endpoint was coming up or the other device was being reached.
        if (joinStopped) running.cancelJoin()
        const peer = await asked.joined
        return { id: peer.id, name: peer.name }
      } catch (err) {
        changeP2p((p) => (p.enabled = false))
        await stopNode()
        throw err
      }
    },
    async peerJoinCancel() {
      joinStopped = true
      node?.cancelJoin()
    },
    async peerAnswer(input) {
      ;(await connected()).answer(input.id, input.approve === true)
    },
    async removePeer(input) {
      await node?.remove(input.id, input.code, Array.isArray(input.withAdded) ? input.withAdded.filter((m) => typeof m === 'string') : [])
    },
    async peerRecovery() {
      return { code: await (await connected()).recovery() }
    },
    async leaveGroup() {
      log('p2p: this device leaves its group')
      if (node) await node.remove(node.id)
      await stopNode()
    },
    async setShared(input) {
      const known = new Set(store.listSources().map((s) => s.id))
      const unknown = input.sourceIds.filter((id) => !known.has(id))
      if (unknown.length) throw new Error(`no source with id ${unknown.join(', ')}`)
      const accounts = new Set(store.listSources().filter((s) => s.volumeUuid === null).map((s) => s.id))
      const notAccounts = (input.catalogAccountIds ?? []).filter((id) => !accounts.has(id) || !input.sourceIds.includes(id))
      if (notAccounts.length) throw new Error(`not a shared account: ${notAccounts.join(', ')}`)
      changeP2p((p) => {
        p.sharedSourceIds = [...new Set(input.sourceIds)]
        // An account that is no longer shared is no longer listed either.
        const listed = [...new Set(input.catalogAccountIds ?? p.catalogAccountIds ?? [])].filter((id) => input.sourceIds.includes(id))
        if (listed.length) p.catalogAccountIds = listed
        else delete p.catalogAccountIds
      })
      log(`p2p: shared with the group now: ${store.listSources().filter((s) => input.sourceIds.includes(s.id)).map((s) => s.name).join(', ') || 'nothing'}`)
      void node?.ask('catalogChanged', {}, PEER_FETCH_TIMEOUT_MS)
    },
    async getRemoteText(input) {
      const known = store.getRemoteItem(input.device, input.itemId)
      // An agent is kept to what the copy of a device's catalog lists of its folders.
      if ((input.sourceIds && !input.sourceIds.includes(known?.sourceId ?? -1)) || (input.folders && (!known || known.account))) throw new Error('no such file')
      const n = await connected()
      const ask = { itemId: input.itemId, maxChars: input.maxChars }
      let res: unknown
      try {
        res = await n.call(input.device, 'text', ask, PEER_FETCH_TIMEOUT_MS)
      } catch (err) {
        // The device is away: this device may keep its text, or another one may.
        if (!/not connected|timed out/.test((err as Error).message)) throw err
        const own = store.remoteText(input.device, input.itemId)
        res =
          own !== null
            ? { title: store.getRemoteItem(input.device, input.itemId)?.title, text: own, truncated: own.length > (input.maxChars ?? own.length) }
            : (await n.ask('text', { ...ask, of: input.device }, PEER_FETCH_TIMEOUT_MS)).find((a) => a.peer.id !== input.device)?.result
        if (!res) throw err
      }
      // Another machine's answer: nothing in it is trusted for shape or size.
      const max = Math.min(PEER_MAX_TEXT_CHARS, input.maxChars ?? PEER_MAX_TEXT_CHARS)
      const doc = res as Record<string, unknown> | null
      return { title: String(doc?.title ?? '').slice(0, 500), text: String(doc?.text ?? '').slice(0, max), truncated: doc?.truncated === true }
    },
    async getRemoteMessage(input) {
      const n = await connected()
      const peer = n.peers().find((p) => p.id === input.device)
      if (!peer) throw new Error('no device in the group with that id')
      return cleanPeerMessage(await n.call(input.device, 'message', { itemId: input.itemId, ...(input.quoted ? { quoted: true } : {}) }, PEER_FETCH_TIMEOUT_MS), peer)
    },
    async getRemoteFile(input) {
      if (!(await connected()).peers().some((p) => p.id === input.device)) throw new Error('no device in the group with that id')
      const known = store.getRemoteItem(input.device, input.itemId)
      if ((input.sourceIds && !input.sourceIds.includes(known?.sourceId ?? -1)) || (input.folders && (!known || known.account))) throw new Error('no such file')
      const want = { device: input.device, itemId: input.itemId, name: known?.title ?? (input.name ? safeName(input.name) : `item ${input.itemId}`), dir: input.dir ?? null, at: now() }
      store.addWanted(want)
      const got = await fetchOne(want)
      return got ? { queued: false, ...got } : { queued: true }
    },
    async cancelRemoteFile(input) {
      const active = fetching.get(`${input.device} ${input.itemId}`)
      if (active) active.cancelled = true
      store.removeWanted(input.device, input.itemId)
      discardPart(partOf(input))
    },
    async setKeepText(input) {
      changeP2p((p) => {
        if (input.enabled) p.keepText = true
        else delete p.keepText
      })
      log(`p2p: keeping the text of the other devices was turned ${input.enabled ? 'on' : 'off'}`)
      if (!input.enabled) return store.dropRemoteText()
      queryModel().warm?.()
      for (const p of node?.peers() ?? []) if (p.connected) void syncCatalog(p.id).catch(() => {})
    },
    async setPeerAddress(input) {
      const given = input.address === null || input.address === 'auto' ? null : input.address.toLowerCase()
      const typed = given === null ? null : /:\d+$/.test(given) ? given : `${given}:${P2P_PORT}`
      if (typed !== null && !/^(\d{1,3}\.){3}\d{1,3}:\d{1,5}$/.test(typed) && !(/:\d{1,5}$/.test(typed) && isHostName(typed.slice(0, typed.lastIndexOf(':'))))) {
        throw new Error('the address must be an IPv4 address or a name, with or without a port')
      }
      changeP2p((p) => {
        if (typed) p.address = typed
        else delete p.address
        // Without a typed address the one on a tailnet is looked for, unless that was turned off.
        if (input.address === null) p.tailscale = false
        else delete p.tailscale
      })
      log(`p2p: the address of this device was set to ${typed ?? (input.address === null ? 'none' : 'the one found on a tailnet')}`)
      if (!node) return
      await findTailnet()
      // The endpoint listens on the port of the address. On another port, it starts again.
      if (typed && portOf(typed) !== node.port) {
        await stopNode()
        await startNode()
      } else await node.announce()
    },
  }
  return {
    methods,
    /** Whether this device is in a group. */
    inGroup: () => p2p.group !== undefined,
    /** The running endpoint, or null while this device is in no group or the endpoint is coming up. */
    node: () => node,
    awayHits,
    keepText: () => p2p.keepText === true,
    /** Tells the connected devices a search is coming. One from before this was said answers that it does not know it. */
    warmPeers() {
      for (const p of node?.peers() ?? []) if (p.connected) void node!.call(p.id, 'warm', {}, PEER_FETCH_TIMEOUT_MS).catch(() => {})
    },
    /**
     * The small picture of another device's item, asked of that device: its bytes (none when the device has no
     * picture of it) and the time of the file they were made of. Fails while the device cannot be asked.
     */
    async picture(device: string, itemId: number): Promise<{ mtime: number; data: Uint8Array }> {
      const res = (await (await connected()).call(device, 'thumbnail', { itemId }, PEER_FETCH_TIMEOUT_MS)) as { mtime?: unknown; jpeg?: unknown } | null
      if (typeof res?.mtime !== 'number' || !Number.isFinite(res.mtime)) throw new Error('no picture was sent')
      // Another machine's answer: only a JPEG of the size of a small picture is taken for one.
      const data = typeof res.jpeg === 'string' && res.jpeg.length <= 2 * MAX_KEPT_BYTES ? new Uint8Array(Buffer.from(res.jpeg, 'base64')) : new Uint8Array(0)
      return { mtime: res.mtime, data: isSmallJpeg(data) ? data : new Uint8Array(0) }
    },
    async close() {
      clearInterval(catalogTimer)
      clearInterval(announceTimer)
      clearInterval(tailnetTimer)
      await node?.close()
    },
  }
}
