// Search of the devices that did not answer, in what this device holds of them.
import type { TroveStore } from '../db/store.ts'
import { inTerms, type Part } from '../search/arms.ts'
import { ftsTerms, nameWords, phraseMatch, quote, readQuery, STOPWORDS } from '../search/query-text.ts'
import { COMMON_TERM_DOCS, MAX_QUERY_TOKENS } from '../search/scoring.ts'
import { SCORING } from '../search/searcher.ts'
import type { Embedder, ParsedQuery, SearchHit } from '../types.ts'
import type { CatalogItem } from './catalog.ts'
import { keptVectors } from './vectors.ts'

/** Kept passages looked up for one query, before the query's filters and the choice of devices are applied. */
const KEPT_CANDIDATES = 200

type Device = { id: string; name: string; connected: boolean }
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export interface AwayHitsOptions {
  store: TroveStore
  /** Whether this device keeps the text of what the others share. */
  keepText: () => boolean
  /** The model that embeds the query. */
  queryModel: () => Embedder
}

export function createAwayHits({ store, keepText, queryModel }: AwayHitsOptions) {
  const kept = keptVectors(store)
  /**
   * Files of `devices`, which did not answer, found in what this device holds of them: by name and folder in the
   * copies of their catalogs, and, on a device that keeps their text, by its words and, unless `keywordOnly`, by
   * meaning. They are scored as a file on this device is (search/searcher.ts), from what is known of them here, so
   * they take their place among its results. `named: false` leaves out the files found by name alone: the device
   * asking has their names itself. `meaning` says whether the model could be asked.
   */
  return async function awayHits(devices: Device[], parsed: ParsedQuery, limit: number, keywordOnly: boolean, named = true): Promise<{ hits: SearchHit[]; meaning: boolean }> {
    // A copy holds a message's sender and not who it was sent to: asked for a recipient, it has nothing to show.
    if (parsed.filters.to) return { hits: [], meaning: false }
    const ids = devices.map((d) => d.id)
    const typed = readQuery(parsed.text).slice(0, MAX_QUERY_TOKENS)
    const tokens = typed.map((t) => t.text)
    // What is in quotes is in every result, as in the local search. A file whose text is not kept here has it in its
    // name, or is not known to have it.
    const phrases = typed.filter((t) => t.quoted).map(phraseMatch)
    const only = phrases.length ? store.remoteHolding(ids, phrases) : undefined
    if (only && !only.length) return { hits: [], meaning: false }
    // Words like "the" say nothing of a file, as in the local scoring, unless the query has no others.
    const words = tokens.filter((t) => !STOPWORDS.has(t.toLowerCase()))
    const terms = (words.length ? words : tokens).flatMap(ftsTerms)
    /** Which of the scored words the kept text has; null for a file not found by its text. */
    type Found = { item: CatalogItem & { device: string }; inText: boolean[] | null; z: number; snippet: string }
    const found = new Map<string, Found>()
    const at = (item: CatalogItem & { device: string }): Found => {
      const key = `${item.device} ${item.itemId}`
      if (!found.has(key)) found.set(key, { item, inText: null, z: 0, snippet: '' })
      return found.get(key)!
    }
    if (named) for (const item of store.searchRemote(ids, terms, parsed.filters, limit, only)) at(item)
    let meaning = false
    let parts: Part[] = []
    let weights: number[] = []
    if (keepText() && ids.length) {
      // The query's words as the local searcher weighs them (search/searcher.ts): a quoted phrase word by word, and
      // neither a word like "the" nor one in most kept texts. A word few files have counts for more.
      const all = tokens.flatMap((t) => t.split(' ')).filter((w) => ftsTerms(w).length)
      const counted = store.remoteTextFrequency(all, COMMON_TERM_DOCS + 1)
      const scored = all.map((w, i) => ({ w, df: counted.df[i]! })).filter(({ w, df }) => !STOPWORDS.has(w.toLowerCase()) && df <= COMMON_TERM_DOCS)
      parts = scored.map(({ w, df }) => ({ q: quote(w), df, stopword: false, forms: [ftsTerms(w)], prefix: false }))
      const idf = (df: number) => Math.log(1 + counted.files / (1 + df))
      // A word no kept text has weighs what the query's other words do on average.
      const known = parts.filter((p) => p.df > 0)
      const average = known.length ? known.reduce((sum, p) => sum + idf(p.df), 0) / known.length : 1
      weights = parts.map((p) => (p.df > 0 ? idf(p.df) : average))
      // A file with any of the words; of a query of only common words, the files with every one, as the local
      // keyword search finds them.
      const rows = scored.length
        ? store.searchRemoteText(ids, scored.map(({ w }) => w), false, parsed.filters, Math.max(limit, KEPT_CANDIDATES), only)
        : store.searchRemoteText(ids, tokens, true, parsed.filters, limit, only)
      for (const item of rows) Object.assign(at(item), { inText: item.has, snippet: item.snippet })
      const qvec = keywordOnly || !parsed.text.trim() ? null : await queryModel().embedQuery(parsed.text).catch(() => null)
      if (qvec) {
        meaning = true
        const near = new Map(kept.search(qvec, KEPT_CANDIDATES).map((n) => [n.id, n.score]))
        const f = parsed.filters
        const passages = store
          .remotePassages([...near.keys()], ids, only)
          .filter((i) => (!f.kinds || f.kinds.includes(i.kind)) && (!f.exts || f.exts.includes(i.ext)) && i.mtime >= (f.modified?.from ?? -Infinity) && i.mtime < (f.modified?.to ?? Infinity))
          .sort((a, b) => near.get(b.id)! - near.get(a.id)!)
        for (const i of passages.slice(0, limit)) {
          const file = at(i)
          file.z = near.get(i.id)!
          file.snippet ||= i.snippet
        }
      }
    }
    const total = weights.reduce((sum, w) => sum + w, 0)
    const hits = [...found.values()].flatMap(({ item, inText, z, snippet }): SearchHit[] => {
      const share = (name: string) => {
        const has = new Set(ftsTerms(name))
        return terms.length ? terms.filter((t) => has.has(t)).length / terms.length : 0
      }
      const title = share(`${item.title} ${nameWords(item.title)}`)
      const name = share(`${item.path} ${item.authorName} ${item.authorAddress} ${nameWords(item.title)}`)
      // The weight of the words in the text or the name, of all the query's; a file found by its name alone has the
      // share of the words its name and folders have.
      const path = ftsTerms(`${item.path} ${item.authorName} ${item.authorAddress} ${nameWords(item.title)}`)
      const text = inText !== null
      const coverage = !inText ? name : total ? parts.reduce((sum, p, i) => sum + (inText[i] || inTerms(path, p) ? weights[i]! : 0), 0) / total : 1
      // The words are in the kept text, not the name, and the model compared the query with it: as locally, half the
      // words are not enough.
      const unrelated = meaning && text && name < SCORING.coverageGate
      if (z < SCORING.zGate && coverage < (unrelated ? SCORING.coverageGateUnrelated : SCORING.coverageGate)) return []
      const device = devices.find((d) => d.id === item.device)!
      const matched: SearchHit['matched'] = [...(text ? ['keyword' as const] : []), ...(z ? ['semantic' as const] : []), ...(!text && !z ? ['name' as const] : [])]
      return [
        {
          itemId: item.itemId,
          kind: item.kind,
          title: item.title,
          ext: item.ext,
          size: item.size,
          mtime: item.mtime,
          ...(item.authorName || item.authorAddress ? { author: { ...(item.authorName ? { name: item.authorName } : {}), ...(item.authorAddress ? { address: item.authorAddress } : {}) } } : {}),
          ...(item.link ? { link: item.link } : {}),
          score: z + SCORING.wordWeight * coverage ** SCORING.wordPower + SCORING.nameWeight * name + SCORING.nameAll * title ** SCORING.namePower,
          snippet,
          loc: null,
          matched,
          provenance: { sourceId: item.sourceId, sourceName: item.sourceName, volumeUuid: '', volumeName: '', online: device.connected, folder: folderOf(item.path), absolutePath: null, device: { id: device.id, name: device.name }, ...(item.account ? { account: true as const } : {}) },
        },
      ]
    })
    return { hits: hits.sort((a, b) => b.score - a.score).slice(0, limit), meaning }
  }
}

export type AwayHits = ReturnType<typeof createAwayHits>
