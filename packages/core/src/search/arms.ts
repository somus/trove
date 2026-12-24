// The arms of a search: what the keyword index, the name index and the vectors each find for a query, before the
// searcher weighs them against each other.
import { type SearchHit, VECTOR_KIND } from '../types.ts'
import { BinaryIndex } from './binary-index.ts'
import { dotInt8, toBinary } from './quantize.ts'
import { STOPWORDS, ftsTerms, inflections, oneEditApart, quote } from './query-text.ts'
import { type Filter, senderMatches } from './filter-sql.ts'
import { ALLOW_CACHE_SIZE, BOOST_MAX_CHUNKS, CAPPED_ITEMS, CAPPED_ROWS, K_CHUNKS, K_NAMES, MAX_WORD_LENGTH, MIN_AND_HITS, MIN_MEANING_WORDS, MIN_PICTURE_TEXT_WORDS, SEMANTIC_PER_ITEM, SHORT_TEXT_CHARS, STATS_MIN, STATS_SAMPLE, STD_FLOOR, TYPO_COMMONER, TYPO_MAX, TYPO_MIN_LENGTH, TYPO_RARE } from './scoring.ts'

import type { Database } from 'bun:sqlite'

export type Signal = 'keyword' | 'semantic' | 'name'
export type Acc = {
  rank: Partial<Record<Signal, number>>
  boost: number
  keywordChunk?: number
  /** The best passage of text by meaning. */
  semanticChunk?: number
  /** The best picture, frame or window of sound by what it shows or how it sounds. */
  mediaChunk?: number
  matched: Set<Signal>
}
export type MatchedIn = NonNullable<SearchHit['matchedIn']>
/**
 * One query token as FTS5 syntax. A quoted phrase also carries its words, which a file is scored by: every file that
 * is searched has the phrase (see `holding`), and the words say how well a passage of it matches the rest.
 */
export type Part = {
  q: string
  df: number
  stopword: boolean
  words?: Part[]
  /** The same token as index terms: the word (or phrase) itself first, then its other spellings. */
  forms: string[][]
  /** The token is a word still being typed: its last term matches the start of a word. */
  prefix: boolean
}

/** Whether a name, as index terms, has one of a part's forms: its terms in a row, as an FTS phrase matches. */
export function inTerms(terms: string[], p: Part): boolean {
  return p.forms.some((form, f) => {
    for (let start = 0; start + form.length <= terms.length; start++) {
      const ok = form.every((t, j) => (f === 0 && p.prefix && j === form.length - 1 ? terms[start + j]!.startsWith(t) : terms[start + j] === t))
      if (ok) return true
    }
    return false
  })
}

export interface ArmsOptions {
  db: Database
  index: BinaryIndex
  /** Terms in more passages than this are common: see `keywordArm`. */
  commonTermDocs: number
  /** Semantic matches at or under this similarity are dropped. */
  minSimilarity: number
}

export function createArms({ db, index, commonTermDocs, minSimilarity }: ArmsOptions) {
  /**
   * Chunks matching an FTS query, counted up to `cap` (-1: no cap). Cheaper than fts5vocab, which decodes
   * the whole doclist to count it.
   */
  const matchCount = (match: string, cap: number): number =>
    (db.query('select count(*) n from (select rowid from chunks_fts where chunks_fts match ? limit ?)').get(match, cap) as { n: number }).n
  const commonCap = Number.isFinite(commonTermDocs) ? commonTermDocs + 1 : -1
  const nameCount = (match: string, cap: number): number =>
    (db.query('select count(*) n from (select rowid from items_fts where items_fts match ? limit ?)').get(match, cap) as { n: number }).n
  /** True when some passage or some name matches. */
  const has = (match: string): boolean => matchCount(match, 1) > 0 || nameCount(match, 1) > 0

  // Every word in a file name or folder name. A temporary table: it reads the name index, and stores nothing.
  db.run('create virtual table if not exists temp.items_vocab using fts5vocab(main, items_fts, row)')

  /**
   * Other spellings of query token `i` that the index has: letters and digits apart ("form16" as "form 16"), and for
   * a plain word its singular or plural, the word joined with a neighbour or split in two ("pitchdeck" and "pitch
   * deck"), and, when it is in no file, the name words one typing slip away. `words` holds null for a token that is
   * not one plain word (a quoted phrase, "a-b"). Not asked for a quoted word or phrase: that asks for exact text.
   */
  function alternatives(token: string, words: Array<string | null>, i: number, correct: boolean): string[] {
    if (token.length > MAX_WORD_LENGTH) return []
    const out = new Set<string>()
    const add = (alt: string) => {
      if (has(quote(alt))) out.add(alt)
    }
    const own = ftsTerms(token).join(' ')
    const apart = own.replace(/(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/gu, ' ')
    if (apart !== own) add(apart)
    const w = words[i]
    if (!w) return [...out]
    for (const v of inflections(w)) add(v)
    for (const [a, b] of [
      [words[i - 1], w],
      [w, words[i + 1]],
    ]) {
      if (a && b && !STOPWORDS.has(a) && !STOPWORDS.has(b)) add(a + b)
    }
    const known = has(quote(w))
    // A word no file has may be two words run together.
    if (!known) for (let k = 3; k <= w.length - 3; k++) add(`${w.slice(0, k)} ${w.slice(k)}`)
    const seen = known ? matchCount(quote(w), TYPO_RARE + 1) + nameCount(quote(w), TYPO_RARE + 1) : 0
    if (correct && seen <= TYPO_RARE && !out.size && w.length >= TYPO_MIN_LENGTH && /^\p{L}+$/u.test(w)) {
      // A slip in the first letter is rare, and keeping it bounds the scan to the words starting with it.
      const first = String.fromCodePoint(w.codePointAt(0)!)
      const rows = db
        .query('select term, doc from temp.items_vocab where term >= ? and term < ?')
        .all(first, String.fromCodePoint(w.codePointAt(0)! + 1)) as Array<{ term: string; doc: number }>
      const near = rows.filter((r) => r.doc >= seen * TYPO_COMMONER && oneEditApart(w, r.term)).sort((a, b) => b.doc - a.doc)
      for (const r of near.slice(0, TYPO_MAX)) out.add(r.term)
    }
    return [...out]
  }

  type ChunkRow = { id: number; item: number; score: number }

  /**
   * Keyword matches collapsed to one row per item (its best chunk), best first, at most `limit` items, with the
   * filter applied inside the query. Collapsing before the limit keeps a long document, whose chunks all match,
   * from taking every slot.
   */
  function ftsItems(match: string, f: Filter, limit: number): ChunkRow[] {
    // SQLite takes the bare column f.rowid from the row that has min(f.rank).
    const sql = `select f.rowid id, c.item_id item, min(f.rank) score from chunks_fts f
      join chunks c on c.id = f.rowid join items i on i.id = c.item_id
      where chunks_fts match ? and ${f.where} group by c.item_id order by score limit ?`
    return db.query(sql).all(match, ...f.params, limit) as ChunkRow[]
  }

  /** Like ftsItems, but ranks only the newest matching chunks (rowid order streams and stops): see keywordArm. */
  function newestItems(match: string, f: Filter, limit: number): ChunkRow[] {
    const sql = `select f.rowid id, c.item_id item, f.rank score from chunks_fts f
      join chunks c on c.id = f.rowid join items i on i.id = c.item_id
      where chunks_fts match ? and ${f.where} order by f.rowid desc`
    const best = new Map<number, ChunkRow>()
    let rows = 0
    for (const r of db.query(sql).iterate(match, ...f.params) as IterableIterator<ChunkRow>) {
      const b = best.get(r.item)
      if (!b) {
        if (best.size === CAPPED_ITEMS) break
        best.set(r.item, { ...r })
      } else if (r.score < b.score) best.set(r.item, { ...r })
      if (++rows === CAPPED_ROWS) break
    }
    return [...best.values()].sort((a, b) => a.score - b.score).slice(0, limit)
  }

  /**
   * BM25 over chunks. FTS5 scores every matching row before taking the top K, so a query made only of
   * very common terms is slow (hundreds of ms at 1M chunks). Mitigation:
   * - AND semantics: any selective term bounds the work.
   * - When every term is common, rank only the newest matches, up to CAPPED_ITEMS items or CAPPED_ROWS chunks.
   * - Too few AND hits: add an OR query over the selective terms only, never over stopwords. Quoted phrases
   *   take part as their separate words there; the filter keeps the files to those that have the phrase.
   * Returns one row per item.
   */
  function keywordArm(parts: Part[], f: Filter) {
    const rare = parts.filter((p) => p.df <= commonTermDocs)
    const and = parts.map((p) => p.q).join(' AND ')
    const rows = rare.length ? ftsItems(and, f, K_CHUNKS) : newestItems(and, f, K_CHUNKS)
    const strict = rows.length
    const orTerms = parts.flatMap((p) => p.words ?? [p]).filter((p) => p.df <= commonTermDocs && !p.stopword)
    const relaxed = parts.length > 1 || parts.some((p) => p.words)
    if (rows.length < MIN_AND_HITS && relaxed && orTerms.length) {
      const seen = new Set(rows.map((r) => r.item))
      for (const r of ftsItems(orTerms.map((p) => p.q).join(' OR '), f, K_CHUNKS)) if (!seen.has(r.item)) rows.push(r)
    }
    // The first `all` rows matched every part.
    return { rows: rows.slice(0, K_CHUNKS), all: Math.min(strict, K_CHUNKS) }
  }

  /**
   * Items passing a filter, as a dense array indexed by item id. Building it scans `items`, so results are
   * cached per filter until the next write (this connection's total_changes, other connections' data_version).
   */
  const allowCache = new Map<string, Uint8Array>()
  function allowSet(f: Filter): Uint8Array {
    const gen = db.query('select total_changes() t, (select data_version from pragma_data_version()) v').get() as { t: number; v: number }
    const key = `${gen.t}:${gen.v}:${f.where}:${JSON.stringify(f.params)}`
    let allow = allowCache.get(key)
    if (allow) {
      // Most recently used last.
      allowCache.delete(key)
      allowCache.set(key, allow)
      return allow
    }
    const max = (db.query('select coalesce(max(id), 0) m from items').get() as { m: number }).m
    allow = new Uint8Array(max + 1)
    for (const [id] of db.query(`select i.id from items i where ${f.where}`).values(...f.params) as number[][]) allow[id!] = 1
    if (allowCache.size >= ALLOW_CACHE_SIZE) allowCache.delete(allowCache.keys().next().value!)
    allowCache.set(key, allow)
    return allow
  }

  /**
   * Mean and spread of a query's similarity to the vectors of one kind, from a random sample of them. A similarity
   * only means something relative to these: some queries sit close to everything, some to nothing. Call after
   * `index.refresh()`.
   */
  const samples = new Map<number, { gen: number; vecs: Int8Array[] }>()
  function queryStats(qvec: Float32Array, kind: number): { mean: number; std: number } | null {
    const n = index.count(kind)
    let sample = samples.get(kind)
    // Resample when the corpus has changed size by a tenth.
    if (!sample || Math.abs(n - sample.gen) > sample.gen / 10) {
      const rows = db.query('select v from chunk_vec_i8 where chunk_id in (select value from json_each(?))').all(JSON.stringify(index.sample(kind, STATS_SAMPLE))) as Array<{ v: Uint8Array }>
      sample = { gen: n, vecs: rows.map((r) => new Int8Array(r.v.buffer, r.v.byteOffset, r.v.byteLength).slice()) }
      samples.set(kind, sample)
    }
    if (sample.vecs.length < STATS_MIN) return null
    let sum = 0
    let squares = 0
    for (const v of sample.vecs) {
      const d = dotInt8(qvec, v)
      sum += d
      squares += d * d
    }
    const mean = sum / sample.vecs.length
    return { mean, std: Math.max(STD_FLOOR, Math.sqrt(Math.max(0, squares / sample.vecs.length - mean * mean))) }
  }

  /**
   * Per candidate item, the share of the query's words it has, in its best single passage, in its name with its
   * folders, and in its own name alone, each word
   * weighted by `weights` (rarer words count for more). Words must sit in one passage (or the name) to count
   * together: a long document has most common words somewhere, which says nothing about what it is about.
   * Items in `full` are known to hold every term in one passage, so the text lookup, which reads each term's whole
   * doclist, covers only the others.
   */
  function termMatches(parts: Part[], weights: number[], candidates: number[], full: Set<number>, excused = new Set<string>()) {
    const total = weights.reduce((s, w) => s + w, 0)
    const rest = candidates.filter((c) => !full.has(c))
    const restIds = JSON.stringify(rest)
    const inText = db.query(
      `select c.item_id item, f.rowid chunk from chunks_fts f join chunks c on c.id = f.rowid
       where chunks_fts match ? and c.item_id in (select value from json_each(?))`,
    )
    // Names are read and compared here: an index lookup per word would read the whole list of a common folder word.
    const names = db.query('select id, title, path, words from items where id in (select value from json_each(?))').all(JSON.stringify(candidates)) as Array<{
      id: number
      title: string
      path: string
      words: string
    }>
    const named = new Map<number, number>()
    const titled = new Map<number, number>()
    const nameHas = parts.map(() => new Set<number>())
    for (const n of names) {
      // `words` holds the words inside a name written as one, so "quick terminal" finds QuickTerminalScreen.
      const title = [...ftsTerms(n.title), ...ftsTerms(n.words)]
      const path = [...ftsTerms(n.path), ...ftsTerms(n.words)]
      parts.forEach((p, i) => {
        if (!inTerms(path, p)) return
        nameHas[i]!.add(n.id)
        named.set(n.id, (named.get(n.id) ?? 0) + weights[i]!)
        if (inTerms(title, p)) titled.set(n.id, (titled.get(n.id) ?? 0) + weights[i]!)
      })
    }
    // Per item, per passage: the weight of the words found there that are not already in the name.
    const passages = new Map<number, Map<number, number>>()
    const textHas = parts.map(() => new Set<number>())
    if (rest.length) {
      parts.forEach((p, i) => {
        for (const r of inText.all(p.q, restIds) as Array<{ item: number; chunk: number }>) {
          textHas[i]!.add(r.item)
          if (nameHas[i]!.has(r.item)) continue
          let m = passages.get(r.item)
          if (!m) passages.set(r.item, (m = new Map()))
          m.set(r.chunk, (m.get(r.chunk) ?? 0) + weights[i]!)
        }
      })
    }
    const text = new Map<number, number>()
    const name = new Map<number, number>()
    const title = new Map<number, number>()
    const missing = new Map<number, number>()
    for (const item of candidates) {
      const n = named.get(item) ?? 0
      if (n) name.set(item, n / total)
      const t = titled.get(item) ?? 0
      if (t) title.set(item, t / total)
      const best = full.has(item) ? total : n + Math.max(0, ...(passages.get(item)?.values() ?? []))
      if (best) text.set(item, Math.min(1, best / total))
      // The heaviest of the query's words that the file has nowhere, in its name or its text. A word no file has
      // is not counted: it tells no file from another, and is as likely another word for what this one says
      // ("water shortage" and a notice about the water tanker). Nor is a word in `excused`: see
      // SearchRequest.guessed.
      if (!full.has(item)) {
        let gap = 0
        parts.forEach((p, i) => {
          if (!nameHas[i]!.has(item) && !textHas[i]!.has(item) && !excused.has(p.forms[0]!.join(' ')) && p.df > 0) gap = Math.max(gap, weights[i]! / total)
        })
        if (gap) missing.set(item, gap)
      }
    }
    return { text, name, title, missing }
  }

  function semanticArm(qvec: Float32Array, f: Filter, kind: number) {
    index.refresh()
    const cands = index.search(toBinary(qvec), K_CHUNKS, f.active ? allowSet(f) : null, SEMANTIC_PER_ITEM, kind)
    if (!cands.length) return []
    const itemOf = new Map(cands.map((c) => [c.chunkId, c.itemId]))
    const rows = db
      .query(
        `select v.chunk_id id, v.v, case when length(c.text) < ${SHORT_TEXT_CHARS} then c.text end short, i.kind = 'image' picture, i.kind in ('audio', 'video') heard
         from chunk_vec_i8 v join chunks c on c.id = v.chunk_id join items i on i.id = c.item_id where v.chunk_id in (select value from json_each(?))`,
      )
      .all(JSON.stringify(cands.map((c) => c.chunkId))) as Array<{ id: number; v: Uint8Array; short: string | null; picture: number; heard: number }>
    const meaningful = (r: (typeof rows)[number]) =>
      r.picture ? ftsTerms(r.short!).filter((t) => /\p{L}{3}/u.test(t)).length >= MIN_PICTURE_TEXT_WORDS : ftsTerms(r.short!).length >= MIN_MEANING_WORDS
    // addRanked keeps each item's first (best) chunk.
    return rows
      .filter((r) => kind !== VECTOR_KIND.text || r.short === null || meaningful(r))
      .map((r) => ({ id: r.id, item: itemOf.get(r.id)!, score: dotInt8(qvec, new Int8Array(r.v.buffer, r.v.byteOffset, r.v.byteLength)), heard: r.heard === 1 }))
      .filter((r) => r.score > minSimilarity)
      .sort((a, b) => b.score - a.score)
  }

  function nameArm(match: string, f: Filter) {
    return db
      .query(
        `select i.id item from items_fts n join items i on i.id = n.rowid
         where items_fts match ? and ${f.where} order by n.rank limit ?`,
      )
      .all(match, ...f.params, K_NAMES) as Array<{ item: number }>
  }

  // Every sender once: reading 100,000 messages for one takes 100 ms, too long for each key pressed. A temporary table,
  // so nothing is stored; a sender whose mail is all gone may stay in it, and then no item is found.
  db.run('create temp table if not exists senders (author_name text not null, author_address text not null, primary key (author_name, author_address)) without rowid')
  let sendersUpTo = 0
  function isSender(m: ReturnType<typeof senderMatches>): boolean {
    const { last } = db.query('select coalesce(max(id), 0) last from items').get() as { last: number }
    // The ids of deleted items at the end are given out again.
    if (last < sendersUpTo) sendersUpTo = 0
    if (last > sendersUpTo) {
      db.query(`insert or ignore into temp.senders select coalesce(author_name, ''), coalesce(author_address, '') from items
        where id > ? and (author_name is not null or author_address is not null)`).run(sendersUpTo)
      sendersUpTo = last
    }
    return db.query(`select 1 from temp.senders i where ${m.where} limit 1`).get(...m.params) !== null
  }

  /** What a sender sent, newest first, when the whole query is the sender's name, address or domain. The name index has no senders. */
  function senderArm(text: string, f: Filter) {
    const m = senderMatches(text, true)
    if (!isSender(m)) return []
    return db
      .query(`select i.id item from items i where i.source_id in (select id from sources where kind = 'account') and ${m.where} and ${f.where} order by i.mtime desc, i.id desc limit ?`)
      .all(...m.params, ...f.params, K_NAMES) as Array<{ item: number }>
  }

  /** Items whose chunk text or name contains `phrase` exactly; null when it is too frequent to mean anything. */
  function exactMatches(phrase: string, f: Filter) {
    const chunks = db
      .query(
        `select f.rowid id, c.item_id item from chunks_fts f join chunks c on c.id = f.rowid join items i on i.id = c.item_id
         where chunks_fts match ? and ${f.where} limit ?`,
      )
      .all(phrase, ...f.params, BOOST_MAX_CHUNKS + 1) as Array<{ id: number; item: number }>
    if (chunks.length > BOOST_MAX_CHUNKS) return null
    const names = db
      .query(`select i.id item from items_fts n join items i on i.id = n.rowid where items_fts match ? and ${f.where} limit ?`)
      .all(phrase, ...f.params, BOOST_MAX_CHUNKS + 1) as Array<{ item: number }>
    if (names.length > BOOST_MAX_CHUNKS) return null
    return { chunks, names }
  }

  return { matchCount, commonCap, has, alternatives, keywordArm, queryStats, termMatches, semanticArm, nameArm, senderArm, exactMatches }
}
