// A search's hard filters as SQL over `items i`.
import { type SearchFilters } from '../types.ts'
import { OWN_DATE } from '../db/schema.ts'
import type { Database } from 'bun:sqlite'

type Param = string | number | null
export type Filter = { where: string; params: Param[]; active: boolean }
/**
 * A condition on `items i`: one of the file's dates is in the range. A file belongs to a period when it was
 * modified or created in it, is named for a day in it, or is a photo taken in it; a scan named 2024-03-15 and
 * touched a year later is still a March 2024 file, and so is a photo of that day copied from a camera since.
 */
export function datedIn(range: { from?: number; to?: number }): { where: string; params: number[] } | null {
  const bounds = [...(range.from === undefined ? [] : [['>=', range.from] as const]), ...(range.to === undefined ? [] : [['<', range.to] as const])]
  if (!bounds.length) return null
  const columns = ['i.mtime', 'i.birthtime', 'i.name_date']
  const within = (c: string) => `(${bounds.map(([op]) => `${c} ${op} ?`).join(' and ')})`
  return {
    where: `(${columns.map(within).join(' or ')} or exists (select 1 from item_dates d where d.item_id = i.id and d.lead = ${OWN_DATE} and ${within('d.day')}))`,
    params: [...columns, 'd.day'].flatMap(() => bounds.map(([, v]) => v)),
  }
}

/**
 * A condition on a person's name and address in `name` and `address`: the person is the one `words` name. A name matches by whole words of it ("priya",
 * "nair", "priya nair"), an address by its part before the @, by its domain or its domain's first part, or whole.
 * Never by the start of a word: "from work" would otherwise be whoever's name begins with it.
 * `bare`: the words were typed without "from", and a part of an address is then no sender: "orders" and "gmail" are.
 */
function personMatches(words: string, name: string, address: string, bare = false): { where: string; params: string[] } {
  const typed = words.trim().replace(/\s+/g, ' ')
  // LIKE folds the case of ASCII letters only: "élodie" is tried as Élodie and ÉLODIE too.
  const cased = [...new Set([typed, typed.toLowerCase(), typed.toUpperCase(), typed.toLowerCase().replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase())])]
  const like = (column: string) => `${column} like ? escape '\\'`
  const one = `${like(`(' ' || replace(replace(${name}, ',', ' '), '"', ' ') || ' ')`)} or ${Array(bare ? 2 : 4).fill(like(address)).join(' or ')}`
  return {
    where: `(${cased.map(() => one).join(' or ')})`,
    params: cased.flatMap((c) => {
      const w = c.replace(/[\\%_]/g, '\\$&')
      return [`% ${w} %`, w, `%@${w}`, ...(bare ? [] : [`${w}@%`, `%@${w}.%`])]
    }),
  }
}

/** A condition on `items i`: its author is the one `words` name. */
export const senderMatches = (words: string, bare = false) => personMatches(words, 'i.author_name', 'i.author_address', bare)

/** A condition on `recipients r`: the recipient is the one `words` name. */
export const recipientMatches = (words: string) => personMatches(words, 'r.name', 'r.address')

/**
 * The filter narrowed to the items that have every one of `phrases` (FTS5 queries) in a passage or in their name and
 * folders. The items are read here once: each arm of a search applies the filter again.
 */
export function holding(db: Database, f: Filter, phrases: string[]): Filter & { items: number } {
  const has = 'i.id in (select c.item_id from chunks_fts f join chunks c on c.id = f.rowid where chunks_fts match ? union select rowid from items_fts where items_fts match ?)'
  const ids = db.query(`select i.id from items i where ${[f.where, ...phrases.map(() => has)].join(' and ')}`).values(...f.params, ...phrases.flatMap((p) => [p, p])) as number[][]
  return { where: 'i.id in (select value from json_each(?))', params: [JSON.stringify(ids.map(([id]) => id))], active: true, items: ids.length }
}

/** Hard filters as a condition on `items i`. Every filter is exact and they combine with AND. */
export function buildFilter(f: SearchFilters): Filter {
  const conds: string[] = []
  const params: Param[] = []
  const ids = (xs: unknown[]) => JSON.stringify(xs)
  if (f.sourceIds) {
    conds.push('i.source_id in (select value from json_each(?))')
    params.push(ids(f.sourceIds))
  }
  if (f.contextIds) {
    conds.push('i.source_id in (select source_id from context_sources where context_id in (select value from json_each(?)))')
    params.push(ids(f.contextIds))
  }
  if (f.kinds) {
    conds.push('i.kind in (select value from json_each(?))')
    params.push(ids(f.kinds))
  }
  if (f.exts) {
    conds.push('i.ext in (select value from json_each(?))')
    params.push(ids(f.exts.map((e) => e.replace(/^\./, '').toLowerCase())))
  }
  const dated = datedIn(f.modified ?? {})
  if (dated) {
    conds.push(dated.where)
    params.push(...dated.params)
  }
  if (f.pathContains) {
    // LIKE is case-insensitive for ASCII only.
    const like = `%${f.pathContains.replace(/[\\%_]/g, '\\$&')}%`
    // Or the path it would have in another of its places, as a message with several labels has.
    conds.push(`(i.path like ? escape '\\' or exists (select 1 from item_places p where p.item_id = i.id and p.path like ? escape '\\'))`)
    params.push(like, like)
  }
  if (f.from) {
    const each = f.from.map((words) => senderMatches(words))
    // No sender named allows nothing, as an empty list of sources does.
    conds.push(each.length ? `(${each.map((e) => e.where).join(' or ')})` : '0')
    params.push(...each.flatMap((e) => e.params))
  }
  if (f.to) {
    const each = f.to.map(recipientMatches)
    conds.push(each.length ? `exists (select 1 from recipients r where r.item_id = i.id and (${each.map((e) => e.where).join(' or ')}))` : '0')
    params.push(...each.flatMap((e) => e.params))
  }
  if (f.includeOffline === false) {
    // A folder on a mounted volume, or an account whose last sync worked.
    conds.push(`i.source_id in (select s.id from sources s left join volumes v on v.uuid = s.volume_uuid
      where case when s.kind = 'folder' then v.online = 1 else not exists (select 1 from source_sync y where y.source_id = s.id and y.error is not null) end)`)
  }
  return { where: conds.length ? conds.join(' and ') : '1', params, active: conds.length > 0 }
}
