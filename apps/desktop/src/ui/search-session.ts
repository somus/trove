/**
 * Search state for the panel, kept outside React so key handlers never read a
 * stale closure (native key events can arrive before React commits).
 *
 * Query model: the field works like a token field. Filters the parser
 * recognised and the user finished typing (followed by a space) are lifted out
 * of the text into `committed` chips; the engine always receives
 * `committed raws + draft`. Removing a chip turns its raw text back into
 * literal text through removeChip(), so the parser does not extract it again.
 *
 * Two-phase search: every edit starts a new generation. A keyword search runs
 * after KEYWORD_DELAY_MS and a hybrid one after HYBRID_DELAY_MS of quiet.
 *
 * Each phase has up to two steps. The first asks no other device: it answers
 * from this one and the catalog copies it keeps of the others. Only when it left
 * a connected device out (`unasked`) does the live step run the same search with
 * those devices asked.
 *
 * Responses from older generations are dropped. Within a generation the steps
 * rank as in STEPS: a response replaces one of a lower rank through mergeStable,
 * and is dropped when one of a higher rank is on screen. The first hybrid
 * response keeps the rows only the live keyword one could find (keepPeerHits).
 */
import type { Chip, Engine, SearchHit } from '@trove/core/types'
import { hitKey } from '../format'
import { removeChip } from '@trove/core/query'

const KEYWORD_DELAY_MS = 30
export const HYBRID_DELAY_MS = 220
const RESULT_LIMIT = 200
const RECENT_LIMIT = 12
/** More than a line of the panel holds: the line is cut where it ends. */
const SEARCHES_LIMIT = 6

/**
 * Stand-in value for an empty field while chips exist. GPUIX's <input> consumes
 * Backspace without a key event, so deleting this invisible character is how
 * "Backspace at the start of an empty field" is detected.
 */
export const SENTINEL = '​'

export type CommittedChip = { raw: string; chip: Chip }
export type Phase = 'none' | 'keyword' | 'hybrid'
/** The steps of a generation, lowest rank first. */
const STEPS = ['firstKeyword', 'liveKeyword', 'firstHybrid', 'liveHybrid'] as const
type Step = (typeof STEPS)[number]
const rankOf = (step: Step) => STEPS.indexOf(step)

export type SearchSnapshot = {
  committed: CommittedChip[]
  draft: string
  /** What the engine receives for the current generation. */
  query: string
  /** Value for the <input>: the draft, or SENTINEL when it is empty and chips exist. */
  inputValue: string
  /** The results of the query, or the files opened most recently while there is no query. */
  hits: SearchHit[]
  /** The searches a result was opened from most recently, newest first: offered while there is no query. */
  searches: string[]
  /** Results well below the best one, hidden until showWeak. */
  weaker: number
  showWeak: boolean
  selected: number
  /** Phase of the results on screen. */
  phase: Phase
  /** A request for the current query is still outstanding. */
  loading: boolean
  /** A hybrid answer for the current query is still expected, the live one included. */
  hybridPending: boolean
  tookMs: number
  keywordOnly: boolean
  /** Chips recognised in the draft that are not lifted yet (still being typed). */
  draftChips: Chip[]
  /** Labels of filters that matched nothing, so their words were searched instead. */
  dropped: string[]
  /** Increments when a new result set replaces the old one (scroll to top). */
  resultsVersion: number
  error: string | null
}

export type SearchSessionOptions = {
  keywordDelayMs?: number
  hybridDelayMs?: number
  /** Called when a search call rejects (for reconnect logic). */
  onError?: (error: Error) => void
}

export function fullQuery(committed: CommittedChip[], draft: string): string {
  const head = committed.map((c) => c.raw).join(' ')
  return head && draft ? `${head} ${draft}` : head || draft
}

function prefixLength(committed: CommittedChip[]): number {
  return committed.length ? committed.map((c) => c.raw).join(' ').length + 1 : 0
}

/**
 * Applies a later result set for the same query without moving what the user is
 * looking at: rows at and above the selection keep their order (refreshed from
 * `next`), the rest follows in `next` order. If the selected item is gone the
 * new list replaces the old one and the selection returns to the top.
 */
export function mergeStable(prev: SearchHit[], next: SearchHit[], selected: number): { hits: SearchHit[]; selected: number } {
  const current = prev[selected]
  const byId = new Map(next.map((h) => [hitKey(h), h]))
  if (!current || !byId.has(hitKey(current))) return { hits: next, selected: 0 }
  const head: SearchHit[] = []
  for (const h of prev.slice(0, selected + 1)) {
    const fresh = byId.get(hitKey(h))
    if (fresh) head.push(fresh)
  }
  const headIds = new Set(head.map(hitKey))
  return { hits: [...head, ...next.filter((h) => !headIds.has(hitKey(h)))], selected: head.length - 1 }
}

/**
 * `next`, which asked no other device, with the hits of other devices that only `prev` has: each stays below the row
 * it followed. Without it they would leave the list, and return with the live answer.
 */
function keepPeerHits(prev: SearchHit[], next: SearchHit[]): SearchHit[] {
  const has = new Set(next.map(hitKey))
  const below = new Map<string, SearchHit[]>()
  let above = ''
  for (const h of prev) {
    const key = hitKey(h)
    if (has.has(key)) above = key
    else if (h.provenance.device) below.set(above, [...(below.get(above) ?? []), h])
  }
  return [...(below.get('') ?? []), ...next.flatMap((h) => [h, ...(below.get(hitKey(h)) ?? [])])]
}

export class SearchSession {
  private engine: Engine | null = null
  private gen = 0
  private appliedGen = -1
  /** The step whose answer is on screen, for `appliedGen`. */
  private appliedStep: Step = 'firstKeyword'
  private keywordTimer: ReturnType<typeof setTimeout> | null = null
  private hybridTimer: ReturnType<typeof setTimeout> | null = null
  private outstanding = new Set<Step>()
  /** The query `draftChips` offsets refer to. */
  private chipsQuery = ''
  private readonly listeners = new Set<() => void>()
  private readonly opts: Required<Omit<SearchSessionOptions, 'onError'>> & Pick<SearchSessionOptions, 'onError'>
  /** The last response in full, weak results included. */
  private allHits: SearchHit[] = []
  /** The files opened most recently: what an empty query lists. */
  private recent: SearchHit[] = []
  private snap: SearchSnapshot = {
    committed: [],
    draft: '',
    query: '',
    inputValue: '',
    hits: [],
    searches: [],
    weaker: 0,
    showWeak: false,
    selected: 0,
    phase: 'none',
    loading: false,
    hybridPending: false,
    tookMs: 0,
    keywordOnly: true,
    draftChips: [],
    dropped: [],
    resultsVersion: 0,
    error: null,
  }

  constructor(opts: SearchSessionOptions = {}) {
    this.opts = {
      keywordDelayMs: opts.keywordDelayMs ?? KEYWORD_DELAY_MS,
      hybridDelayMs: opts.hybridDelayMs ?? HYBRID_DELAY_MS,
      onError: opts.onError,
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = () => this.snap

  private set(patch: Partial<SearchSnapshot>) {
    const next = { ...this.snap, ...patch }
    next.inputValue = next.draft === '' && next.committed.length ? SENTINEL : next.draft
    this.snap = next
    for (const l of this.listeners) l()
  }

  setEngine(engine: Engine | null) {
    this.engine = engine
    if (engine && this.snap.query.trim()) this.run()
    this.loadRecent()
  }

  /** Reads the files opened most recently again, and the searches they were opened from: when the panel is summoned, and after one is opened. */
  loadRecent() {
    const engine = this.engine
    engine?.recentSearches({ limit: SEARCHES_LIMIT }).then((searches) => engine === this.engine && this.set({ searches }), () => {})
    engine?.recentOpens({ limit: RECENT_LIMIT }).then(
      (recent) => {
        if (engine !== this.engine) return
        this.recent = recent
        if (!this.snap.query.trim()) this.set({ hits: recent, selected: 0, resultsVersion: this.snap.resultsVersion + 1 })
      },
      () => {},
    )
  }

  /** Forgets what was opened and the searches it was opened from. */
  forget() {
    const engine = this.engine
    engine?.history({ clear: true }).then(() => engine === this.engine && this.loadRecent(), () => {})
  }

  /** Replaces the whole query, as typing it would: an example the user picked. */
  setQuery(text: string) {
    this.set({ committed: [], draft: text })
    this.run()
  }

  /**
   * Narrows the search to one kind of file, or to every kind with null: a tab under the field. `raw` is the word the
   * parser reads as that kind; it replaces the kind filters lifted so far.
   */
  setKind(raw: string | null, label = '') {
    const rest = this.snap.committed.filter((c) => c.chip.kind !== 'kind')
    this.set({ committed: raw ? [...rest, { raw, chip: { kind: 'kind', label, raw, start: 0, end: raw.length } }] : rest })
    this.run()
  }

  /** Value reported by the <input>'s onChange. */
  input(value: string) {
    if (value === this.snap.inputValue) return
    if (value === '' && this.snap.inputValue === SENTINEL) {
      this.removeLastChip()
      return
    }
    this.set({ draft: value.replaceAll(SENTINEL, '') })
    this.run()
  }

  /** Removes a chip shown in the chips row: committed chips first, then draft chips. */
  removeChipAt(index: number) {
    const { committed } = this.snap
    if (index < committed.length) {
      const { raw, chip } = committed[index]!
      const literal = removeChip(raw, { ...chip, start: 0, end: raw.length })
      const rest = committed.filter((_, i) => i !== index)
      const draft = this.snap.draft ? `${literal} ${this.snap.draft}` : literal
      this.set({ committed: rest, draft })
      this.run()
      return
    }
    const chip = this.snap.draftChips[index - committed.length]
    if (!chip || this.chipsQuery !== this.snap.query) return
    const next = removeChip(this.snap.query, chip)
    this.set({ draft: next.slice(prefixLength(committed)) })
    this.run()
  }

  removeLastChip() {
    if (this.snap.committed.length) this.removeChipAt(this.snap.committed.length - 1)
  }

  /** Escape: true when there was something to clear. */
  clear(): boolean {
    if (!this.snap.draft && !this.snap.committed.length) return false
    this.set({ committed: [], draft: '' })
    this.run()
    return true
  }

  move(delta: number) {
    const max = this.snap.hits.length - 1
    if (max < 0) return
    this.set({ selected: Math.max(0, Math.min(max, this.snap.selected + delta)) })
  }

  select(index: number) {
    if (index >= 0 && index < this.snap.hits.length) this.set({ selected: index })
  }

  /** Shows or hides the results folded as weaker matches. */
  toggleWeak(): void {
    const showWeak = !this.snap.showWeak
    const weak = this.allHits.filter((h) => h.weak).length
    if (!weak) return
    const hits = showWeak ? this.allHits : this.allHits.filter((h) => !h.weak)
    // Follow the selected file to its new position; a hidden one hands the selection to the top.
    const current = this.snap.hits[this.snap.selected]
    const at = current ? hits.findIndex((h) => hitKey(h) === hitKey(current)) : -1
    this.set({ showWeak, hits, weaker: showWeak ? 0 : weak, selected: Math.max(0, at) })
  }

  /** The user opened or revealed a result: the engine records it, so the same search finds it sooner next time. */
  opened(hit: SearchHit) {
    const rank = this.snap.hits.indexOf(hit) + 1
    // One opened from the recent list was found by no query: there is nothing to learn from it.
    if (!rank || hit.provenance.device || !this.snap.query.trim()) return
    this.engine?.recordOpen({ query: this.snap.query, itemId: hit.itemId, rank }).then(() => this.loadRecent(), () => {})
  }

  selectedHit(): SearchHit | null {
    return this.snap.hits[this.snap.selected] ?? null
  }

  /** Re-run the current query, e.g. after sources changed. */
  refresh() {
    if (this.snap.query.trim()) this.run()
  }

  dispose() {
    this.clearTimers()
    this.gen++
    this.listeners.clear()
  }

  private clearTimers() {
    if (this.keywordTimer) clearTimeout(this.keywordTimer)
    if (this.hybridTimer) clearTimeout(this.hybridTimer)
    this.keywordTimer = this.hybridTimer = null
  }

  private run() {
    const gen = ++this.gen
    const query = fullQuery(this.snap.committed, this.snap.draft)
    this.clearTimers()
    this.outstanding.clear()
    if (!query.trim()) {
      this.appliedGen = gen
      this.allHits = []
      this.set({
        query,
        hits: this.recent,
        weaker: 0,
        showWeak: false,
        selected: 0,
        phase: 'none',
        loading: false,
        hybridPending: false,
        draftChips: [],
        dropped: [],
        error: null,
        resultsVersion: this.snap.resultsVersion + 1,
      })
      return
    }
    this.set({ query, loading: true, hybridPending: true })
    if (!this.engine) return
    this.keywordTimer = setTimeout(() => this.issue(gen, query, 'firstKeyword'), this.opts.keywordDelayMs)
    this.hybridTimer = setTimeout(() => this.issue(gen, query, 'firstHybrid'), this.opts.hybridDelayMs)
  }

  private issue(gen: number, query: string, step: Step) {
    const engine = this.engine
    if (!engine || gen !== this.gen) return
    this.outstanding.add(step)
    const mode = step === 'firstHybrid' || step === 'liveHybrid' ? 'hybrid' : 'keyword'
    const liveStep = step === 'firstKeyword' ? 'liveKeyword' : step === 'firstHybrid' ? 'liveHybrid' : null
    // The tokens before the text, and the kind the tab shows, are filters the user has settled on.
    const settled = prefixLength(this.snap.committed)
    engine.search({ query, mode, limit: RESULT_LIMIT, personal: true, ...(settled ? { settled } : {}), ...(liveStep ? { live: false } : {}) }).then(
      (res) => {
        if (gen !== this.gen) return // a newer query superseded this one
        this.outstanding.delete(step)
        const prefix = prefixLength(this.snap.committed)
        if (res.parsed.chips.filter((c) => c.start < prefix).length !== this.snap.committed.length) {
          // The committed raws no longer parse as the same filters ("code" followed by "of conduct"):
          // return everything to the draft and let lifting start over.
          this.set({ committed: [], draft: query })
          this.run()
          return
        }
        const sameGen = this.appliedGen === gen
        if (sameGen && rankOf(step) < rankOf(this.appliedStep)) {
          this.set({ loading: this.outstanding.size > 0 })
          return
        }
        // Counted as outstanding before the first answer is shown, so `loading` does not drop in between.
        const next = res.unasked ? liveStep : null
        if (next) this.outstanding.add(next)
        const hits = sameGen && step === 'firstHybrid' && this.appliedStep === 'liveKeyword' ? keepPeerHits(this.allHits, res.hits) : res.hits
        this.allHits = hits
        const showWeak = sameGen && this.snap.showWeak
        const shown = showWeak ? hits : hits.filter((h) => !h.weak)
        const merged = sameGen ? mergeStable(this.snap.hits, shown, this.snap.selected) : { hits: shown, selected: 0 }
        this.appliedGen = gen
        this.appliedStep = step
        const draftChips = res.parsed.chips.filter((c) => c.start >= prefix)
        this.chipsQuery = query
        this.set({
          hits: merged.hits,
          weaker: hits.length - shown.length,
          showWeak,
          selected: merged.selected,
          phase: mode,
          loading: this.outstanding.size > 0,
          hybridPending: mode === 'keyword' ? this.snap.hybridPending : next !== null,
          tookMs: res.tookMs,
          keywordOnly: res.keywordOnly,
          draftChips,
          dropped: res.parsed.dropped?.map((c) => c.label) ?? [],
          error: null,
          resultsVersion: sameGen ? this.snap.resultsVersion : this.snap.resultsVersion + 1,
        })
        this.lift(query, prefix, draftChips)
        if (next) this.issue(gen, query, next)
      },
      (err: unknown) => {
        if (gen !== this.gen) return
        this.outstanding.delete(step)
        const error = err instanceof Error ? err : new Error(String(err))
        this.set({ loading: this.outstanding.size > 0, hybridPending: false, error: error.message })
        this.opts.onError?.(error)
      },
    )
  }

  /** Moves chips the user has finished typing (followed by whitespace) out of the draft. */
  private lift(query: string, prefix: number, chips: Chip[]) {
    const done = chips.filter((c) => /\s/.test(query[c.end] ?? ''))
    if (!done.length) return
    let draft = this.snap.draft
    for (const c of [...done].sort((a, b) => b.start - a.start)) {
      draft = draft.slice(0, c.start - prefix) + draft.slice(c.end - prefix)
    }
    draft = draft.replace(/\s{2,}/g, ' ').trimStart()
    const committed = [...this.snap.committed, ...done.map((chip) => ({ raw: chip.raw, chip }))]
    this.set({ committed, draft, draftChips: [] })
    this.run()
  }
}
