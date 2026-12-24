import type { Context, ParserVocabulary, SearchFilters } from '../types.ts'

/** Source ids a filter allows through sourceIds and contextIds, or null when it does not restrict sources. */
function sourceScope(f: SearchFilters, contexts: Context[]): Set<number> | null {
  let scope: Set<number> | null = f.sourceIds ? new Set(f.sourceIds) : null
  if (f.contextIds) {
    const inContexts = new Set(contexts.filter((c) => f.contextIds!.includes(c.id)).flatMap((c) => c.sourceIds))
    scope = scope ? new Set([...scope].filter((id) => inContexts.has(id))) : inContexts
  }
  return scope
}

function intersect<T>(a: T[] | undefined, b: T[] | undefined): T[] | undefined {
  if (!a) return b
  if (!b) return a
  return a.filter((x) => b.includes(x))
}

/**
 * The filter an item must pass to satisfy both `parsed` (from the query) and `caller` (from the API caller).
 * The result is never wider than either input. Contexts are resolved to source ids when the caller restricts
 * sources, because two context lists cannot be intersected by id.
 */
export function narrowFilters(parsed: SearchFilters, caller: SearchFilters | undefined, contexts: Context[]): SearchFilters {
  if (!caller) return parsed
  const out: SearchFilters = { ...parsed }
  const callerScope = sourceScope(caller, contexts)
  if (callerScope) {
    const parsedScope = sourceScope(parsed, contexts)
    out.sourceIds = [...callerScope].filter((id) => !parsedScope || parsedScope.has(id))
    delete out.contextIds
  }
  const kinds = intersect(parsed.kinds, caller.kinds)
  if (kinds) out.kinds = kinds
  const exts = intersect(parsed.exts, caller.exts)
  if (exts) out.exts = exts
  if (caller.modified) {
    const from = Math.max(parsed.modified?.from ?? -Infinity, caller.modified.from ?? -Infinity)
    const to = Math.min(parsed.modified?.to ?? Infinity, caller.modified.to ?? Infinity)
    out.modified = {}
    if (Number.isFinite(from)) out.modified.from = from
    if (Number.isFinite(to)) out.modified.to = to
  }
  if (caller.pathContains) {
    const a = parsed.pathContains?.toLowerCase()
    const b = caller.pathContains.toLowerCase()
    if (a === undefined || a.includes(b)) out.pathContains = parsed.pathContains ?? caller.pathContains
    else if (b.includes(a)) out.pathContains = caller.pathContains
    // Two unrelated substrings cannot be expressed as one: match nothing rather than widen.
    else out.sourceIds = []
  }
  const from = intersect(parsed.from, caller.from)
  if (from) out.from = from
  const to = intersect(parsed.to, caller.to)
  if (to) out.to = to
  if (caller.includeOffline === false) out.includeOffline = false
  return out
}

/**
 * The sources and contexts a caller restricted by `caller` may name in a query: sources inside its scope, and
 * contexts whose sources all are (an empty context reveals nothing and narrows nothing, so it is left out).
 * Everything when the caller does not restrict sources. Used for Engine.search({ scopeVocabulary: true }).
 */
export function scopedVocabulary(
  caller: SearchFilters | undefined,
  sources: ParserVocabulary['sources'],
  contexts: Context[],
): Pick<ParserVocabulary, 'sources' | 'contexts'> {
  const all = { sources, contexts: contexts.map((c) => ({ id: c.id, name: c.name })) }
  const scope = caller ? sourceScope(caller, contexts) : null
  if (!scope) return all
  return {
    sources: sources.filter((s) => scope.has(s.id)),
    contexts: contexts.filter((c) => c.sourceIds.length > 0 && c.sourceIds.every((id) => scope.has(id))).map((c) => ({ id: c.id, name: c.name })),
  }
}
