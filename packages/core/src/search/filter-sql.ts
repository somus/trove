// A search's hard filters as SQL over `items i`.
import { type SearchFilters } from '../types.ts'
import { OWN_DATE } from '../db/schema.ts'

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
    conds.push(`i.path like ? escape '\\'`)
    params.push(`%${f.pathContains.replace(/[\\%_]/g, '\\$&')}%`)
  }
  if (f.includeOffline === false) {
    // A folder on a mounted volume, or an account whose last sync worked.
    conds.push(`i.source_id in (select s.id from sources s left join volumes v on v.uuid = s.volume_uuid
      where case when s.kind = 'folder' then v.online = 1 else not exists (select 1 from source_sync y where y.source_id = s.id and y.error is not null) end)`)
  }
  return { where: conds.length ? conds.join(' and ') : '1', params, active: conds.length > 0 }
}
