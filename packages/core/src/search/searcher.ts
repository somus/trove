import { type Embedder, type SearchHit, type SearchRequest, type SearchResponse, type Searcher, VECTOR_KIND } from '../types.ts'
import type { TroveStore } from '../db/store.ts'
import { BinaryIndex } from './binary-index.ts'
import { STOPWORDS, ftsTerms, inflects, isIdentifier, phraseMatch, queryTokens, quote, readQuery } from './query-text.ts'
import { buildFilter, datedIn, holding } from './filter-sql.ts'
import { BOOST_IDENTIFIER, BOOST_PHRASE, COMMON_TERM_DOCS, MAX_QUERY_TOKENS, MIN_AND_HITS, MINUTE_WINDOWS, OPEN_HALF_LIFE_DAYS, type Scoring, SCORING, TYPO_WORDS, WRITTEN_DATE_SHARE } from './scoring.ts'
import { type Acc, type Part, type Signal, createArms } from './arms.ts'
import { type Scored, createResults } from './results.ts'

export { clock } from './results.ts'
export { SCORING, STATS_MIN, STD_FLOOR, type Scoring, WEAK_RATIO } from './scoring.ts'

export interface SearcherOptions {
  store: TroveStore
  embedder: Embedder
  /** Document-frequency threshold above which a term counts as common. Tests lower it. */
  commonTermDocs?: number
  /** Semantic candidates need a cosine above this. The default 0 only drops orthogonal or opposite chunks. */
  minSimilarity?: number
  /** Cosine a semantic hit must reach to count on its own. Default MIN_SEMANTIC_SIMILARITY; tests with a fake embedder lower it. */
  semanticFloor?: number
  scoring?: Partial<Scoring>
  /** For the log: when the query model stops answering and when it answers again, and a search that was slow. Never what was searched for. */
  log?: (line: string) => void
}

/** A search that takes longer than this is logged. */
const SLOW_SEARCH_MS = 2000

export function createSearcher({ store, embedder, commonTermDocs = COMMON_TERM_DOCS, minSimilarity = 0, scoring, log, ...rest }: SearcherOptions): Searcher {
  const S = { ...SCORING, ...scoring }
  let byWordsAlone = false
  /** The kinds of vector that are judged by a floor of their own. */
  const MEDIA = [
    { kind: VECTOR_KIND.picture, floor: S.pictureFloor, step: S.pictureStep },
    { kind: VECTOR_KIND.audio, floor: S.audioFloor, step: S.audioStep },
  ]
  const semanticFloor = rest.semanticFloor ?? S.semanticFloor
  const db = store.db
  const index = new BinaryIndex(db)

  const { matchCount, commonCap, has, alternatives, keywordArm, queryStats, termMatches, semanticArm, nameArm, senderArm, exactMatches } = createArms({ db, index, commonTermDocs, minSimilarity })
  const { hits } = createResults({ db })

  return {
    async search(req: SearchRequest): Promise<SearchResponse> {
      const t0 = performance.now()
      const limit = Math.max(1, Math.floor(req.limit))
      let f = buildFilter(req.filters)
      // A query is a few words; a pasted document would run one index lookup per word.
      const typed = readQuery(req.text).slice(0, MAX_QUERY_TOKENS)
      const tokens = typed.map((t) => t.text)
      const done = (hitList: SearchHit[], keywordOnly: boolean): SearchResponse => {
        const tookMs = Math.round((performance.now() - t0) * 10) / 10
        if (tookMs > SLOW_SEARCH_MS) log?.(`a search of ${tokens.length} words took ${Math.round(tookMs)} ms${keywordOnly ? ', by words alone' : ''}: ${hitList.length} results`)
        return { hits: hitList, tookMs, keywordOnly }
      }

      // No text: the filtered items, newest first.
      if (!tokens.length) {
        const ids = db.query(`select i.id from items i where ${f.where} order by i.mtime desc, i.id desc limit ?`).values(...f.params, limit) as number[][]
        return done(hits(ids.map(([id]) => ({ itemId: id!, score: 0, acc: null })), null, []), req.mode === 'keyword')
      }

      // What is in quotes is in every result, whichever arm finds it: the words are not enough, nor is the meaning.
      const phrases = typed.filter((t) => t.quoted).map(phraseMatch)
      if (phrases.length) {
        const held = holding(db, f, phrases)
        if (!held.items) return done([], req.mode === 'keyword')
        f = held
      }

      let qvec: Float32Array | null = null
      /** The query as pictures and recordings are compared with it: see SearchRequest.shown. */
      let svec: Float32Array | null = null
      if (req.mode !== 'keyword') {
        try {
          qvec = await embedder.embedQuery(req.text)
          svec = req.shown ? await embedder.embedQuery(req.shown) : qvec
          if (byWordsAlone) log?.('searches are answered by meaning again')
          byWordsAlone = false
        } catch (err) {
          qvec = svec = null
          // Said once, not for every key pressed while the model is away.
          if (!byWordsAlone) log?.(`searches are answered by words alone, the query model did not answer: ${(err as Error).message}`)
          byWordsAlone = true
        }
      }
      // What pictures show and recordings sound like, best first over the kinds together, by how many steps each
      // vector clears the floor of its kind.
      index.refresh()
      const mediaRows = svec
        ? MEDIA.flatMap((m) => (index.count(m.kind) ? semanticArm(svec, f, m.kind).map((r) => ({ ...r, kind: m.kind, like: (r.score - m.floor) / m.step })) : [])).sort((a, b) => b.like - a.like)
        : []
      // A long recording is asked for more: see LONG_SOUND.
      const windows = index.countsOf(new Set(mediaRows.filter((r) => r.kind === VECTOR_KIND.audio).map((r) => r.item)), VECTOR_KIND.audio)
      for (const r of mediaRows) {
        const n = (r.kind === VECTOR_KIND.audio && windows.get(r.item)) || 0
        if (n > MINUTE_WINDOWS) r.like -= S.longSound * (Math.sqrt(2 * Math.log(n)) - Math.sqrt(2 * Math.log(MINUTE_WINDOWS)))
      }
      mediaRows.sort((a, b) => b.like - a.like)
      const mediaKind = new Map<number, number>()

      const terms = tokens.flatMap(ftsTerms)
      const plain = tokens.map((t) => {
        const ts = ftsTerms(t)
        return !t.includes(' ') && ts.length === 1 ? ts[0]! : null
      })
      // A word no text has, when pictures or recordings match the query well, is what they show or say ("cat",
      // "sheep"): not the start of a longer word nor a slip for a file name ("cataract", "sweep").
      const pictured = (mediaRows[0]?.like ?? -Infinity) >= S.strongLikeness
      const parts: Part[] = tokens.map((t, i) => {
        // Prefix-match a last token that is not a complete indexed word yet (search-as-you-type). Complete words
        // skip it: a prefix query merges the doclists of every term it covers.
        const lastTerm = ftsTerms(t).at(-1)!
        // A word of a script that attaches endings to words, or runs them together, also matches the words it starts.
        const { quoted } = typed[i]!
        const prefix = quoted ? phraseMatch(typed[i]!).endsWith('*') : (i === tokens.length - 1 && !pictured && lastTerm.length >= 2 && matchCount(quote(lastTerm), 1) === 0) || (!t.includes(' ') && inflects(lastTerm))
        let q = quote(t) + (prefix ? '*' : '')
        // A word still being typed keeps its prefix matches; other spellings are for a finished word.
        const alts = quoted || (prefix && has(q)) ? [] : alternatives(t, plain, i, !pictured && (i < TYPO_WORDS || tokens.length <= TYPO_WORDS))
        if (alts.length) {
          q = `(${[q, ...alts.map(quote)].join(' OR ')})`
          terms.unshift(...alts.flatMap(ftsTerms))
        }
        const part: Part = { q, df: matchCount(q, commonCap), stopword: STOPWORDS.has(t.toLowerCase()), forms: [ftsTerms(t), ...alts.map(ftsTerms)], prefix }
        // Only quoted segments contain spaces (see queryTokens).
        if (t.includes(' ')) {
          part.words = t.split(' ').flatMap((w) => {
            if (!ftsTerms(w).length) return []
            const wq = quote(w)
            return [{ q: wq, df: matchCount(wq, commonCap), stopword: STOPWORDS.has(w.toLowerCase()), forms: [ftsTerms(w)], prefix: false }]
          })
        }
        return part
      })
      const andMatch = parts.map((p) => p.q).join(' AND ')
      // FTS builds a snippet by running the match again for that one row. For a prefix or a very common word that
      // means merging or reading a huge doclist per result, so those are cut from the chunk text instead.
      const prefixLast = parts.at(-1)!.q.endsWith('*')
      const snippetMatch = parts.some((p) => p.prefix || p.df > commonTermDocs) ? null : parts.map((p) => p.q).join(' OR ')

      const accs = new Map<number, Acc>()
      const acc = (item: number): Acc => {
        let a = accs.get(item)
        if (!a) accs.set(item, (a = { rank: {}, boost: 0, matched: new Set() }))
        return a
      }
      const addRanked = (signal: Signal, rows: Array<{ item: number; id?: number }>) => {
        let rank = 0
        for (const r of rows) {
          const a = acc(r.item)
          if (a.rank[signal] !== undefined) continue
          a.rank[signal] = ++rank
          a.matched.add(signal)
          if (signal === 'keyword') a.keywordChunk = r.id
          if (signal === 'semantic') a.semanticChunk = r.id
        }
      }

      const keyword = keywordArm(parts, f)
      addRanked('keyword', keyword.rows)
      const similarity = new Map<number, number>()
      /** Files whose closest passage of text is what a recording or a video says. */
      const heard = new Set<number>()
      /** What a picture shows or a recording says: by how many steps its best vector clears the floor of its kind. */
      const likeness = new Map<number, number>()
      if (qvec) {
        const rows = semanticArm(qvec, f, VECTOR_KIND.text)
        for (const r of rows) {
          if (similarity.has(r.item)) continue
          similarity.set(r.item, r.score)
          if (r.heard) heard.add(r.item)
        }
        addRanked('semantic', rows)
        // Best first over the kinds together: a video counts by its best frame or its best window of sound, whichever
        // is further over its floor.
        for (const r of mediaRows) {
          if (likeness.has(r.item)) continue
          likeness.set(r.item, r.like)
          const a = acc(r.item)
          a.matched.add('semantic')
          a.mediaChunk = r.id
          mediaKind.set(r.item, r.kind)
        }
      }
      const names = nameArm(andMatch, f)
      // Too few names with every word: also the names with some of them, as the keyword arm does for text. A file
      // with no text indexed can only be found this way.
      const nameWords = parts.flatMap((p) => p.words ?? [p]).filter((p) => !p.stopword && p.df <= commonTermDocs)
      if (names.length < MIN_AND_HITS && nameWords.length > 1) {
        const seen = new Set(names.map((r) => r.item))
        for (const r of nameArm(nameWords.map((p) => p.q).join(' OR '), f)) if (!seen.has(r.item)) names.push(r)
      }
      const sent = nameWords.length ? senderArm(req.text, f) : []
      const named = new Set(names.map((r) => r.item))
      addRanked('name', [...names, ...sent.filter((r) => !named.has(r.item))])

      // Exact-match lookups stop after BOOST_MAX_CHUNKS rows, but with a selective filter they may scan every
      // match first, so they run only when a selective term bounds the work.
      const selective = (p: Part) => p.df <= commonTermDocs
      const boosts: Array<[string, number]> = []
      tokens.forEach((t, i) => {
        if (isIdentifier(t) && selective(parts[i]!)) boosts.push([quote(t), BOOST_IDENTIFIER])
      })
      if (tokens.length > 1 && parts.some(selective)) boosts.push([quote(tokens.join(' ')), BOOST_PHRASE])
      for (const [phrase, boost] of boosts) {
        const m = exactMatches(phrase, f)
        if (!m) continue
        const boosted = new Set<number>()
        for (const r of m.chunks) {
          const a = acc(r.item)
          a.matched.add('keyword')
          a.keywordChunk ??= r.id
          boosted.add(r.item)
        }
        for (const r of m.names) {
          acc(r.item).matched.add('name')
          boosted.add(r.item)
        }
        for (const item of boosted) acc(item).boost += boost
      }

      // Score = how far the best passage stands out semantically + how many of the query's words the file has.
      // Unlike rank fusion, the result is a measure of relevance, so a file must clear a bar to appear at all and
      // results far below the best one can be told apart.
      const words = parts.flatMap((p) => p.words ?? [p])
      const meaningful = words.filter((p) => !p.stopword && p.df <= commonTermDocs)
      const scoringParts = meaningful.length ? meaningful : words
      // A word few passages have says more about a file than one most of them have.
      // Passages of text: a picture's vector is a passage with no words in it.
      index.refresh()
      const passageCount = (db.query("select n from row_counts where name = 'chunks'").get() as { n: number }).n - (index.size - index.count(VECTOR_KIND.text))
      const idf = (df: number) => Math.log(1 + passageCount / (1 + df))
      // A word no file has (a typo, a word from another language) cannot tell files apart, so it weighs what the
      // query's other words do on average instead of the most.
      const known = scoringParts.filter((p) => p.df > 0)
      const average = known.length ? known.reduce((sum, p) => sum + idf(p.df), 0) / known.length : 1
      const weights = scoringParts.map((p) => (p.df > 0 ? idf(p.df) : average))
      // A query of only very common words ("the report") is not looked up word by word: each lookup would read a
      // doclist the size of the index. The keyword and name arms already found the files that have all of them.
      const found = meaningful.length
        ? termMatches(scoringParts, weights, [...accs.keys()], new Set(keyword.rows.slice(0, keyword.all).map((r) => r.item)), new Set(queryTokens(req.guessed ?? '').flatMap(ftsTerms)))
        : {
            text: new Map([...accs].filter(([, a]) => a.rank.keyword !== undefined || a.rank.name !== undefined).map(([id]) => [id, 1])),
            name: new Map([...accs].filter(([, a]) => a.rank.name !== undefined).map(([id]) => [id, 1])),
            title: new Map<number, number>(),
            missing: new Map<number, number>(),
          }
      // A sender counts as the name of a folder does.
      for (const { item } of sent) {
        found.text.set(item, 1)
        found.name.set(item, 1)
        found.missing.delete(item)
      }
      const stats = qvec ? queryStats(qvec, VECTOR_KIND.text) : null
      // Files of the period the query prefers: by one of their own dates, or by the dates written in their text.
      const preferred = new Set<number>()
      if (req.prefer) {
        const ids = JSON.stringify([...accs.keys()])
        const dated = datedIn(req.prefer)
        if (dated) for (const [id] of db.query(`select i.id from items i where ${dated.where} and i.id in (select value from json_each(?))`).values(...dated.params, ids) as number[][]) preferred.add(id!)
        // Dates written in the text count when the file's own date is one of them (near its top) or a fair share of
        // all it mentions: a diary names every month and is about none.
        const from = req.prefer.from ?? -Infinity
        const to = req.prefer.to ?? Infinity
        const written = db.query(
          `select item_id, sum(case when day >= ?1 and day < ?2 then n else 0 end) hit, sum(n) total,
             max(case when day >= ?1 and day < ?2 then lead else 0 end) lead
           from item_dates where item_id in (select value from json_each(?3)) group by item_id`,
        )
        for (const r of written.all(from, to, ids) as Array<{ item_id: number; hit: number; total: number; lead: number }>) {
          if (r.lead || r.hit >= WRITTEN_DATE_SHARE * r.total) preferred.add(r.item_id)
        }
      }
      // Order numbers, invoice ids and the like: the words decide, the meaning barely matters.
      const lookup = tokens.every((t) => /\d/.test(t) && (/\p{L}/u.test(t) || t.length >= 4))
      // What the user opened before from this search. A search being typed counts as the one it is the start of:
      // "rent" after opening a file from "rental agreement".
      const opened = new Map<number, number>()
      if (req.history) {
        const asked = ftsTerms(req.history.query).join(' ')
        for (const o of store.opensOf([...accs.keys()])) {
          const fade = 0.5 ** (Math.max(0, req.history.now - o.at) / 86_400 / OPEN_HALF_LIFE_DAYS)
          if (asked.length < 3 || !ftsTerms(o.query).join(' ').startsWith(asked)) continue
          opened.set(o.itemId, Math.min(S.openedMax, (opened.get(o.itemId) ?? 0) + fade * S.openedForQuery))
        }
      }
      /** Files that are a weaker match whatever they score: see SCORING.nearMissName. */
      const nearMiss = new Set<number>()
      const scored = [...accs].flatMap(([itemId, a]) => {
        const sim = similarity.get(itemId)
        // Too few vectors to judge by: every semantic candidate passes, best first.
        const zText =
          sim === undefined || (stats && sim < semanticFloor)
            ? 0
            : stats
              ? (sim - stats.mean) / stats.std - (heard.has(itemId) && (found.text.get(itemId) ?? 0) < S.coverageGate ? S.saidMargin : 0)
              : S.zGate + sim
        const like = likeness.get(itemId)
        const zMedia = like === undefined || like < 0 ? 0 : S.zGate + like
        const z = Math.max(zText, zMedia)
        const coverage = found.text.get(itemId) ?? 0
        const nameCoverage = found.name.get(itemId) ?? 0
        // The words are in the file's text, not its name, and the model compared the query with the corpus.
        const unrelated = stats !== null && a.keywordChunk !== undefined && nameCoverage < S.coverageGate
        if (z < S.zGate && coverage < (unrelated ? S.coverageGateUnrelated : S.coverageGate) && a.boost === 0) return []
        const keywordRank = a.rank.keyword
        const score =
          Math.max(z, 0) * (lookup ? 0.5 : 1) +
          S.wordWeight * (lookup ? 2 : 1) * coverage ** S.wordPower +
          S.nameWeight * nameCoverage +
          S.nameAll * (found.title.get(itemId) ?? 0) ** S.namePower +
          (a.rank.name === undefined ? 0 : S.rankWeight / a.rank.name) +
          (preferred.has(itemId) ? S.dateBoost : 0) +
          (opened.get(itemId) ?? 0) +
          // Exact identifier and phrase matches.
          S.boostWeight * a.boost +
          // BM25 order separates files with the same coverage.
          (keywordRank === undefined ? 0 : S.rankWeight / keywordRank)
        // The result shows what decided its place: the words when they carry it, else the closer of what it says
        // and what it shows or sounds like. A frame that matches shows its moment, not the passage said nearby.
        // A near miss: the name has most of the query's words, and the file nowhere the one that says which. A file
        // of the period the query names has that word, however its name writes the date.
        if (nameCoverage >= S.nearMissName && (found.missing.get(itemId) ?? 0) >= S.nearMissGap && !preferred.has(itemId)) nearMiss.add(itemId)
        const byWords = a.keywordChunk !== undefined && coverage >= S.coverageGate
        const said = a.keywordChunk ?? a.semanticChunk
        const shown: Scored['shown'] =
          a.mediaChunk !== undefined && ((zMedia > zText && !byWords) || said === undefined)
            ? { chunk: a.mediaChunk, in: mediaKind.get(itemId) === VECTOR_KIND.audio ? 'sound' : 'picture' }
            : said === undefined
              ? undefined
              : { chunk: said, in: 'text' }
        return [{ itemId, score, acc: a, coverage, nameCoverage, shown }]
      })
      scored.sort((a, b) => b.score - a.score || b.itemId - a.itemId)
      // A file with every word of the query together does not rank below one with few of them, however close in
      // meaning that one is: the instant results put it first, and the full results must not take it away. A picture
      // or a sound has no words to have few of, and keeps the place its likeness gives it: every recording that says
      // "bird" once stood above every photo of one. Of 80 one-word queries beside 5,000 photos and 152 recordings
      // written down, a right photo came first for 44% before and 54% after; the 306 document queries did not move.
      const lowBest = scored.find((x) => x.coverage < S.wholeMatchOver && x.shown?.in !== 'picture' && x.shown?.in !== 'sound')?.score
      if (meaningful.length && lowBest !== undefined) {
        let lift = 0
        for (const x of [...scored].reverse()) if (x.coverage > 0.999 && x.score <= lowBest) x.score = lowBest + ++lift * 1e-6
        scored.sort((a, b) => b.score - a.score || b.itemId - a.itemId)
      }
      // A short query names a thing, and a picture that shows it well answers it better than a recording where the
      // word is said once. The two kinds trade places among themselves: documents and files found by their name stay
      // where they are.
      const sight = (x: (typeof scored)[number]) => x.shown?.in === 'picture' && likeness.get(x.itemId)! >= S.strongLikeness
      if (scoringParts.length <= S.sightOverSaid && scored.some(sight)) {
        const played = new Set((db.query("select id from items where kind in ('audio', 'video') and id in (select value from json_each(?))").values(JSON.stringify(scored.map((x) => x.itemId))) as number[][]).map((r) => r[0]!))
        const said = (x: (typeof scored)[number]) => played.has(x.itemId) && x.shown?.in === 'text' && x.nameCoverage < S.coverageGate
        const slots = scored.flatMap((x, i) => (sight(x) || said(x) ? [i] : []))
        const order = [...slots.filter((i) => sight(scored[i]!)), ...slots.filter((i) => said(scored[i]!))].map((i) => scored[i]!)
        const scores = slots.map((i) => scored[i]!.score)
        slots.forEach((slot, k) => {
          scored[slot] = { ...order[k]!, score: scores[k]! }
        })
      }
      const top = scored[0]?.score ?? 0
      // Files with the same content show once, as the best scoring copy, with a count of the others.
      const hashes = new Map(
        (db.query('select id, hex(content_hash) h from items where length(content_hash) > 0 and id in (select value from json_each(?))').all(JSON.stringify(scored.map((x) => x.itemId))) as Array<{ id: number; h: string }>).map((r) => [r.id, r.h]),
      )
      const firstOf = new Map<string, number>()
      const copies = new Map<number, number>()
      const distinct = scored.filter((x) => {
        const h = hashes.get(x.itemId)
        if (h === undefined) return true
        const first = firstOf.get(h)
        if (first === undefined) return firstOf.set(h, x.itemId), true
        copies.set(first, (copies.get(first) ?? 0) + 1)
        return false
      })
      const out = hits(distinct.slice(0, limit), snippetMatch, terms, prefixLast, qvec)
      for (const h of out) if (copies.has(h.itemId)) h.copies = copies.get(h.itemId)
      const scoreOf = new Map(scored.map((x) => [x.itemId, x.score]))
      // A picture or recording found by what it shows or how it sounds can score only that, while a file named with
      // the query's word scores its name too: it is judged against the best of its own kind of match, when it
      // matches well.
      const bySight = (x: Scored) => x.shown?.in === 'picture' || x.shown?.in === 'sound'
      const topSight = Math.max(0, ...scored.filter(bySight).map((x) => x.score))
      const holds = (h: SearchHit) => (h.matchedIn === 'picture' || h.matchedIn === 'sound') && likeness.get(h.itemId)! >= S.strongLikeness && scoreOf.get(h.itemId)! >= S.weakRatio * topSight
      for (const h of out) if ((scoreOf.get(h.itemId)! < S.weakRatio * top && !holds(h)) || nearMiss.has(h.itemId)) h.weak = true
      return done(out, qvec === null)
    },
  }
}
