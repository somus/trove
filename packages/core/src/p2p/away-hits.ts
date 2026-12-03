// Search of the devices that did not answer, in what this device holds of them.
import type { TroveStore } from '../db/store.ts'
import { ftsTerms, nameWords, queryTokens, STOPWORDS } from '../search/query-text.ts'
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
    const ids = devices.map((d) => d.id)
    const tokens = queryTokens(parsed.text)
    // Words like "the" say nothing of a file, as in the local scoring, unless the query has no others.
    const words = tokens.filter((t) => !STOPWORDS.has(t.toLowerCase()))
    const terms = (words.length ? words : tokens).flatMap(ftsTerms)
    type Found = { item: CatalogItem & { device: string }; text: boolean; z: number; snippet: string }
    const found = new Map<string, Found>()
    const at = (item: CatalogItem & { device: string }): Found => {
      const key = `${item.device} ${item.itemId}`
      if (!found.has(key)) found.set(key, { item, text: false, z: 0, snippet: '' })
      return found.get(key)!
    }
    if (named) for (const item of store.searchRemote(ids, terms, parsed.filters, limit)) at(item)
    let meaning = false
    if (keepText() && ids.length) {
      for (const item of store.searchRemoteText(ids, tokens.flatMap(ftsTerms), parsed.filters, limit)) Object.assign(at(item), { text: true, snippet: item.snippet })
      const qvec = keywordOnly || !parsed.text.trim() ? null : await queryModel().embedQuery(parsed.text).catch(() => null)
      if (qvec) {
        meaning = true
        const near = new Map(kept.search(qvec, KEPT_CANDIDATES).map((n) => [n.id, n.score]))
        const f = parsed.filters
        const passages = store
          .remotePassages([...near.keys()], ids)
          .filter((i) => (!f.kinds || f.kinds.includes(i.kind)) && (!f.exts || f.exts.includes(i.ext)) && i.mtime >= (f.modified?.from ?? -Infinity) && i.mtime < (f.modified?.to ?? Infinity))
          .sort((a, b) => near.get(b.id)! - near.get(a.id)!)
        for (const i of passages.slice(0, limit)) {
          const file = at(i)
          file.z = near.get(i.id)!
          file.snippet ||= i.snippet
        }
      }
    }
    const hits = [...found.values()].flatMap(({ item, text, z, snippet }): SearchHit[] => {
      const share = (name: string) => {
        const has = new Set(ftsTerms(name))
        return terms.length ? terms.filter((t) => has.has(t)).length / terms.length : 0
      }
      const title = share(`${item.title} ${nameWords(item.title)}`)
      const name = share(`${item.path} ${nameWords(item.title)}`)
      // Every word is in the text, or else as many as the name and folders have.
      const coverage = text ? 1 : name
      if (z < SCORING.zGate && coverage < SCORING.coverageGate) return []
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
          score: z + SCORING.wordWeight * coverage ** SCORING.wordPower + SCORING.nameWeight * name + SCORING.nameAll * title ** SCORING.namePower,
          snippet,
          loc: null,
          matched,
          provenance: { sourceId: item.sourceId, sourceName: item.sourceName, volumeUuid: '', volumeName: '', online: device.connected, folder: folderOf(item.path), absolutePath: null, device: { id: device.id, name: device.name } },
        },
      ]
    })
    return { hits: hits.sort((a, b) => b.score - a.score).slice(0, limit), meaning }
  }
}

export type AwayHits = ReturnType<typeof createAwayHits>
