// The engine's search: the query read into text and filters, this device's index searched, the other devices of the
// group asked, and their results put in their place among its own.
import type { TroveStore } from './db/store.ts'
import type { AwayHits } from './p2p/away-hits.ts'
import { cleanPeerHits } from './p2p/hits.ts'
import type { P2pNode } from './p2p/node.ts'
import { parseQuery } from './query/index.ts'
import { narrowFilters, scopedVocabulary } from './search/filters.ts'
import { type createSearcher, WEAK_RATIO } from './search/searcher.ts'
import type { Chip, Engine, ParsedQuery, Peer, SearchHit, SearchResponse } from './types.ts'

export const DEFAULT_LIMIT = 20
const MAX_LIMIT = 1000
/** How long a search waits for the other devices in the group before answering without them. */
const PEER_TIMEOUT_MS = { keyword: 400, hybrid: 1500 }
/** Most hits one device in the group may ask for. */
export const PEER_MAX_LIMIT = 100

export interface EngineSearchOptions {
  store: TroveStore
  searcher: ReturnType<typeof createSearcher>
  /** Clock and zone for date phrases. */
  now: () => number
  timeZone: string
  /** A device with no index of its own. */
  client: boolean
  /** Notes that the engine did work, for its idle collection. */
  worked: () => void
  /** Whether opened results are recorded, and so count in ranking. */
  historyOn: () => boolean
  /** The group's endpoint while it runs. */
  node: () => P2pNode | null
  awayHits: AwayHits
  /** Adds to a hit of this machine what is known only when it is shown: the web page of an account's item. */
  shown: (hit: SearchHit) => SearchHit
}

export function createEngineSearch({ store, searcher, now, timeZone, client, worked, historyOn, node: runningNode, awayHits, shown }: EngineSearchOptions): Engine['search'] {
  return async function search(input) {
    const node = runningNode()
    worked()
    const all = store.listSources()
    const sources = all.map((s) => ({ id: s.id, name: s.name }))
    const contexts = store.listContexts()
    // A scoped caller (the MCP server) may only resolve and see names inside its own filters.
    const vocab = scopedVocabulary(input.scopeVocabulary ? input.filters : undefined, sources, contexts)
    // The same for senders: a caller kept to some sources learns of no sender outside them.
    const scope = input.scopeVocabulary && input.filters ? vocab.sources.map((s) => s.id) : undefined
    const accounts = all.filter((s) => s.volumeUuid === null && (!scope || scope.includes(s.id)))
    const vocabulary = { ...vocab, now: now(), timeZone, ...(accounts.length ? { mail: true, sender: (words: string) => store.senderNamed(words, scope), recipient: (words: string) => store.recipientNamed(words, scope) } : {}) }
    let parsed = parseQuery(input.query, vocabulary)
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_LIMIT)))
    const started = performance.now()
    // A caller that narrows the search (the MCP allow-list) stays on this machine unless it names devices: the
    // others cannot apply its filters, only their own sharing.
    const devices = input.local ? [] : (input.devices ?? (input.filters ? [] : undefined))
    const within = (id: string) => devices?.find((d) => d.id === id)?.sourceIds
    const folders = (id: string) => devices?.find((d) => d.id === id)?.folders
    const live = input.live !== false
    const asked =
      devices?.length === 0 || !node || !live
        ? null
        : node.ask(
            'search',
            (peer: Peer) => ({ query: input.query, limit: Math.min(PEER_MAX_LIMIT, limit), mode: input.mode, ...(within(peer.id) ? { sourceIds: within(peer.id) } : {}), ...(folders(peer.id) ? { folders: true } : {}) }),
            PEER_TIMEOUT_MS[input.mode ?? 'hybrid'],
            devices?.map((d) => d.id),
          )
    type Mode = 'keyword' | 'hybrid' | undefined
    const run = async (p: ParsedQuery, mode: Mode) => {
      // "picture of …": the videos a frame of which shows it are found too, and no other videos (ParsedQuery.frames).
      const framed = p.frames ? { ...p.filters, kinds: [...new Set([...(p.filters.kinds ?? []), 'video' as const])] } : p.filters
      const r = await searcher.search({
        text: p.text,
        filters: narrowFilters(framed, input.filters, contexts),
        limit,
        ...(mode ? { mode } : {}),
        ...(p.prefer ? { prefer: p.prefer } : {}),
        ...(p.shown ? { shown: p.shown } : {}),
        ...(input.personal && historyOn() ? { history: { now: now(), query: input.query } } : {}),
      })
      return p.frames && !p.filters.kinds?.includes('video') ? { ...r, hits: r.hits.filter((h) => h.kind !== 'video' || h.matchedIn === 'picture') } : r
    }
    let res = await run(parsed, input.mode)
    // A word read as a kind, date or sender ("photos", "2025", "from pune") that leaves nothing was probably meant as
    // a word: search again with it as text. Explicit scopes ("in Backup", "@NGO", "type:email") are never dropped. The
    // chips are dropped from the answer so the client shows what was searched.
    // The decision is the same in both modes, so the keyword and hybrid answers to one query always agree on its
    // chips (a client that saw them disagree would search again, and again).
    const filtering = parsed.chips.filter((c) => !c.soft && c.kind !== 'sort')
    // Not one the user has settled on: a tab chosen, a token left standing. Those are meant as filters.
    const settled = filtering.some((c) => c.start < (input.settled ?? 0))
    const person = (c: Chip) => c.kind === 'from' || c.kind === 'to'
    const guess = (c: Chip) => c.kind === 'date' || ((c.kind === 'kind' || person(c)) && !/^(type|kind|from|to):/i.test(c.raw))
    const guessed = filtering.length > 0 && !settled && filtering.every(guess)
    const byMeaningAlone = (h: SearchHit) => h.matchedIn === 'text' && !h.matched.includes('keyword') && !h.matched.includes('name')
    const inMode = async (p: ParsedQuery, r: SearchResponse, mode: 'keyword' | 'hybrid') => ((input.mode ?? 'hybrid') === mode ? r : run(p, mode))
    const leavesNothing = async (p: ParsedQuery, r: SearchResponse) => {
      const kinds = p.filters.kinds ?? []
      // Pictures, recordings and videos have little text or none: for them, what they show or sound like counts as
      // much as words do ("giraffe photos"), and is judged by a full search in both modes alike. Matches by the
      // meaning of text alone do not count, as they do not in keyword mode.
      if (kinds.some((k) => k === 'image' || k === 'audio' || k === 'video')) return (await inMode(p, r, 'hybrid')).hits.every(byMeaningAlone)
      if ((await inMode(p, r, 'keyword')).hits.length) return false
      // Mail seldom has the words it is remembered by, so a message found by its meaning keeps "email" and "from priya".
      return !(kinds.includes('message') || p.filters.from || p.filters.to) || !(await inMode(p, r, 'hybrid')).hits.length
    }
    if (guessed && (await leavesNothing(parsed, res))) {
      // With a sender beside other filters, one of the two may still be meant: "code review from farhan" is mail from
      // Farhan, and "photos from pune" is photos.
      const [senders, others] = [filtering.filter(person), filtering.filter((c) => !person(c))]
      let kept: { parsed: ParsedQuery; res: SearchResponse } | undefined
      for (const drop of senders.length && others.length ? [others, senders] : []) {
        const p = parseQuery(input.query, vocabulary, drop)
        const r = await run(p, input.mode)
        if (await leavesNothing(p, r)) continue
        kept = { parsed: { ...p, dropped: drop }, res: r }
        break
      }
      // `dropped` tells the client, so "nothing from last week" does not pass for "here is last week".
      parsed = kept?.parsed ?? { text: input.query, filters: {}, chips: [], dropped: filtering }
      res = kept?.res ?? (await searcher.search({ text: parsed.text, filters: narrowFilters({}, input.filters, contexts), limit, guessed: filtering.map((c) => c.raw).join(' '), ...(input.mode ? { mode: input.mode } : {}) }))
    }
    // "latest minutes": the matches worth showing, in date order. Weaker ones stay below them.
    const inOrder = (hits: SearchHit[]) =>
      parsed.sort ? [...hits.filter((h) => !h.weak).sort((a, b) => (parsed.sort === 'newest' ? b.mtime - a.mtime : a.mtime - b.mtime)), ...hits.filter((h) => h.weak)] : hits
    res = { ...res, hits: inOrder(res.hits).map(shown) }
    const answers = (await asked) ?? []
    // Read again: the endpoint may have stopped while the search ran.
    const nodeNow = runningNode()
    const peers = (asked || !live) && nodeNow ? nodeNow.peers().filter((p) => !devices || devices.some((d) => d.id === p.id)) : []
    const members = peers.map((p) => ({ id: p.id, name: p.name, ticket: '', addrs: [] }))
    // A device that keeps the others' text may answer for one of them. That is second-hand, and left out when
    // the device answered for itself.
    const answered = new Set(answers.map((a) => a.peer.id))
    const remote = answers.flatMap(({ peer, result }) =>
      cleanPeerHits(result, peer, PEER_MAX_LIMIT, members).filter((h) => h.provenance.device!.id === peer.id || !answered.has(h.provenance.device!.id)),
    )
    // A device that did not answer (asleep, away, slow) is searched in the copy of its catalog: by name, and by
    // text if this device keeps it. Another device that keeps its text may have answered for it too.
    const silent = peers.filter((p) => !answers.some((a) => a.peer.id === p.id))
    const keptFound = await awayHits(silent, parsed, Math.min(PEER_MAX_LIMIT, limit), input.mode === 'keyword')
    // An agent is kept to folders in the copies too.
    remote.push(...keptFound.hits.filter((h) => !(h.provenance.account && folders(h.provenance.device!.id))))
    // One result per file: the best of what was found for it. A caller limited to some of a device's sources gets
    // no others, whatever the device sent.
    const best = new Map<string, SearchHit>()
    for (const h of remote) {
      const from = h.provenance.device!.id
      const key = `${from} ${h.itemId}`
      if (within(from) && !within(from)!.includes(h.provenance.sourceId)) continue
      if (!best.has(key) || best.get(key)!.score < h.score) best.set(key, h)
    }
    const unasked = !live && peers.some((p) => p.connected) ? { unasked: true as const } : {}
    if (!best.size) return { ...res, query: input.query, parsed, ...unasked }
    const found = [...best.values()]
    // A peer's hits are judged against the best result overall. Local hits keep the verdict of the local search,
    // so no peer can push this machine's own results under the fold by claiming a high score.
    const top = Math.max(res.hits[0]?.score ?? 0, ...found.map((h) => h.score))
    for (const h of found) if (h.score < WEAK_RATIO * top) h.weak = true
    // The other devices' files take their place by score, and then by date if the query asked for that.
    const hits = inOrder([...res.hits, ...found].sort((a, b) => b.score - a.score))
    // A device with no index of its own reports how the others searched.
    const keywordOnly = client && answers.length ? answers.every((a) => (a.result as { keywordOnly?: unknown } | null)?.keywordOnly === true) : res.keywordOnly && !keptFound.meaning
    return { hits: hits.slice(0, limit), tookMs: Math.round(performance.now() - started), keywordOnly, query: input.query, parsed, ...unasked }
  }
}
