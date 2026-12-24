import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cancelTwin, keys, MAC, mod } from '../platform'
import { motion, useGpuixRequired, type KeyEvent, type PublicInstance } from '@gpuix/react'
import type { Chip, Engine, ItemKind, SearchHit } from '@trove/core/types'

import { accountSources, excerptOf, folderSources, formatCount, formatDate, formatSize, hitKey, matchedBy, otherMatches, parseSnippet, shortWhere, splitMoment, whereLine } from '../format'
import { formatList, msg } from '../i18n'
import { clock } from '../moments'
import { RADIUS, SPACE, TILES, TYPE, type Theme } from '../theme'
import type { Started } from '../settings'
import type { FooterInfo, HitAction } from './App'
import { ActionsMenu, Badge, Button, ChipView, deviceIcon, EmptyState, FileIcon, firstEnabled, Footer, Hint, Icon, type Icons, Keys, nextEnabled, SearchGlyph, Tick, Tip, type MenuItem } from './components'
import { MessageView } from './MessageView'
import type { SearchSession, SearchSnapshot } from './search-session'
import type { Connection } from './use-engine'

export const ROW_HEIGHT = 54
const WINDOW = 40
const LIST_PADDING = SPACE.small
const LIST_WIDTH = 330
/** The most of a row its device takes, so that a long name leaves room for the title. The preview has the whole name. */
const DEVICE_WIDTH = 110
/** Pictures and videos are judged by eye: where results are those, they are tiles, this many to a line. */
export const GRID_COLUMNS = TILES.usual
const TILE_GAP = SPACE.small
/** The line under a tile with the file's name. */
const TILE_NAME = 18
const GRID_PADDING = SPACE.medium
/** The room the tiles of a line share, whatever their number: four of 100 points and the gaps between them. */
const GRID_INNER = 4 * 100 + 3 * TILE_GAP
const GRID_WIDTH = GRID_INNER + 2 * GRID_PADDING
/** The share of the results that pictures and videos must be for all of them to be shown as tiles. */
const GRID_SHARE = 0.8
/** How far the line under the field fills while a search is being answered: most of the panel, never all of it. */
const SEARCHING_WIDTH = 530
const pictured = (hit: SearchHit) => hit.kind === 'image' || hit.kind === 'video'
/** A PDF that is here shows its page where there is room for one: a tile, and beside the results. */
const paged = (hit: SearchHit) => hit.kind === 'pdf' && hit.provenance.online && !hit.provenance.device
/** The most of a file read for the passage beside a result. A match further in shows the engine's own snippet. */
/** How tall a PDF's page stands beside its name. */
const PAGE_HEIGHT = 84
const PREVIEW_MAX_CHARS = 60_000
/** With more wider searches than this to offer, the panel has no room for an icon above them. */
const WIDER_BELOW_ICON = 5

/** The kinds a tab under the field narrows to. `raw` is the word the parser reads as that kind; `words` are the ones a typed filter may use. */
export const KIND_TABS = [
  { id: 'pdf', label: msg('search.kind.pdfs'), raw: 'pdf', words: ['pdf', 'pdfs'] },
  // "document" is a kind only after type:, so that the word can be searched for: the tab's word is "doc".
  { id: 'document', label: msg('search.kind.documents'), raw: 'doc', words: ['doc', 'docs'] },
  { id: 'image', label: msg('search.kind.pictures'), raw: 'image', words: ['image', 'images', 'photo', 'photos', 'picture', 'pictures'] },
  { id: 'audio', label: msg('search.kind.recordings'), raw: 'recording', words: ['audio', 'recording', 'recordings'] },
  { id: 'video', label: msg('search.kind.videos'), raw: 'video', words: ['video', 'videos', 'movie', 'movies', 'clip', 'clips'] },
] as const
const tabOf = (chip: Chip) => (chip.kind === 'kind' ? KIND_TABS.find((k) => (k.words as readonly string[]).includes(chip.raw.toLowerCase())) : undefined)

type Props = {
  t: Theme
  session: SearchSession
  snap: SearchSnapshot
  conn: Connection
  summon: number
  footer: FooterInfo
  /** What of the getting-started list is behind the user, and what to do when more of it is. Absent: no list. */
  started?: Started
  onStarted?: (change: Started) => void
  /** The moment Enter opens the selected result at, when its app can be told one. */
  openAt: number | null
  iconOf?: (ext: string) => Promise<string | null>
  tiles?: number
  onTiles?: (tiles: number) => void
  onAction: (kind: HitAction, hit: SearchHit | null) => void
  /** A web address written in the message that is read. */
  onOpenLink: (address: string) => void
  /** The result whose message is read in place of the results, and what goes back to them. */
  reading: SearchHit | null
  onBack: () => void
  onAddFolder: () => void
  onEscapeEmpty: () => void
  onOpenSources: () => void
  /**
   * A release newer than this one that is left to the user to install: one that installs by itself is not said. It
   * is offered in a row above the results until it is put off, and after that in the footer.
   */
  update: { version: string; later: boolean; installing: boolean; packaged: boolean } | null
  /** The version this build was installed as by itself, said once in the footer. */
  updated: string | null
  onOpenUpdate: () => void
  onInstallUpdate: () => void
  onUpdateLater: () => void
  /** Opens what changed in the release that is offered, or in the one that was installed. */
  onUpdateNotes: () => void
}

type Example = { query: string; means: string }
/** What a query can say, shown while nothing in the index answers a search yet. */
const EXAMPLES: Example[] = [
  { query: 'invoice pdf', means: msg('search.example.kind') },
  { query: 'notes last week', means: msg('search.example.time') },
  { query: '"annual report"', means: msg('search.example.phrase') },
]

/**
 * The searches to try on an empty panel that find something now: each is asked of the index, and asked again as it
 * grows, so a new user's first search has results. Null until the answers are in, and with no engine to ask.
 */
export function useExamples(engine: Engine | null, source: string | undefined, context: string | undefined, items: number): Example[] | null {
  const [found, setFound] = useState<Example[] | null>(null)
  useEffect(() => {
    if (!engine) return
    let stale = false
    const candidates: Example[] = [
      { query: 'pdfs', means: msg('search.example.kind') },
      { query: 'this week', means: msg('search.example.time') },
      ...(source ? [{ query: `pictures in ${source}`, means: msg('search.example.kindInFolder') }] : []),
      ...(context ? [{ query: `@${context} documents`, means: msg('search.example.kindInContext') }] : []),
      { query: 'documents this year', means: msg('search.example.kindAndTime') },
    ]
    void Promise.all(candidates.map((c) => engine.search({ query: c.query, limit: 1 }).then((r) => r.hits.length > 0, () => false))).then((finds) => {
      if (!stale) setFound(candidates.filter((_, i) => finds[i]))
    })
    return () => void (stale = true)
  }, [engine, source, context, items])
  return engine ? found : null
}

export function SearchView({ t, session, snap, conn, summon, footer, started, onStarted, openAt, iconOf, tiles, onTiles, onAction: actOn, onOpenLink, reading, onBack, onAddFolder, onEscapeEmpty, onOpenSources, update, updated, onOpenUpdate, onInstallUpdate, onUpdateLater, onUpdateNotes }: Props) {
  const renderer = useGpuixRequired()
  const inputRef = useRef<PublicInstance>(null)
  const listRef = useRef<PublicInstance>(null)
  const tilesRef = useRef<PublicInstance>(null)
  /** Whether the tiles have the keys and not the field: there the arrows go four ways. */
  const [inTiles, setInTilesState] = useState(false)
  /** The same, for a key that comes before the keys have changed hands: it is handled as where they are going. */
  const tilesHaveKeys = useRef(false)
  const setInTiles = (to: boolean) => {
    tilesHaveKeys.current = to
    setInTilesState(to)
  }
  const visible = useRef({ start: 0, end: 0 })
  const [start, setStart] = useState(0)
  /** The item of the actions menu the arrow keys are on; null while it is closed. */
  const [menu, setMenu] = useState<number | null>(null)
  /** The small pictures asked for so far, so a row scrolled back into view has its own at once. */
  const thumbs = useRef(new Map<string, Promise<string | null>>())
  /** The text read for the passage beside a result, so going back to one shows it at once. */
  const texts = useRef(new Map<string, Promise<string>>())
  /** The system's icons, with those it gave so far, so a row that comes into view has its own at once. */
  const icons = useMemo<Icons | undefined>(() => {
    if (!iconOf) return undefined
    const asked = new Map<string, Promise<string | null>>()
    const of = (ext: string) => {
      let p = asked.get(ext)
      if (!p) asked.set(ext, (p = iconOf(ext).catch(() => null)))
      return p
    }
    return { of, known: new Map() }
  }, [iconOf])
  /** Where the results were scrolled to as one was acted on. A message is read in their place, and they come back there. */
  const left = useRef<{ version: number; at: number[] | null }>({ version: 0, at: null })
  const onAction = (kind: HitAction, hit: SearchHit | null) => {
    left.current = { version: snap.resultsVersion, at: (listRef.current && renderer.getListScrollTop?.(listRef.current.id)) ?? null }
    actOn(kind, hit)
  }
  const engine = conn.engine
  const thumbOf = useCallback(
    (hit: SearchHit, large = false): Promise<string | null> => {
      if (!engine || (hit.kind === 'pdf' && !paged(hit))) return Promise.resolve(null)
      // A file that is away has the one small picture that was kept of it, whatever the moment and the size.
      const device = hit.provenance.device?.id
      // Beside the results a PDF shows the page that was found; a tile shows its first, which is what it is known by.
      // It is small in both places, so the small picture does for both.
      const pdf = hit.kind === 'pdf'
      const page = large && pdf && hit.loc?.page && hit.loc.page > 1 ? { page: hit.loc.page } : {}
      const ask = device ? { device } : hit.provenance.online ? { ...(hit.loc?.second ? { second: hit.loc.second } : {}), ...page, ...(large && !pdf ? { large: true as const } : {}) } : {}
      const key = `${hit.itemId}:${hit.mtime}:${JSON.stringify(ask)}`
      let p = thumbs.current.get(key)
      if (!p) {
        p = engine.thumbnail({ itemId: hit.itemId, ...ask }).then((r) => r?.path ?? null, () => null)
        thumbs.current.set(key, p)
      }
      return p
    },
    [engine],
  )
  const textOf = useCallback(
    (hit: SearchHit): Promise<string> => {
      const at = hit.loc?.charStart ?? 0
      // Another device is not asked for text on every move of the selection, and a picture has none beyond its snippet.
      if (!engine || hit.provenance.device || hit.kind === 'image' || at > PREVIEW_MAX_CHARS - 1000) return Promise.resolve('')
      const key = `${hit.itemId}:${hit.mtime}:${at}`
      let p = texts.current.get(key)
      if (!p) {
        p = engine.getItemText({ itemId: hit.itemId, maxChars: Math.min(PREVIEW_MAX_CHARS, (hit.loc?.charEnd ?? 0) + 1200) }).then((r) => r.text, () => '')
        texts.current.set(key, p)
      }
      return p
    },
    [engine],
  )
  const { hits, selected } = snap
  /** How many tiles stand on a line: fewer are larger. */
  const [columns, setColumns] = useState(tiles ?? GRID_COLUMNS)
  const resize = (by: number) => {
    const next = Math.min(TILES.most, Math.max(TILES.fewest, columns + by))
    if (next === columns) return
    setColumns(next)
    onTiles?.(next)
  }
  /** The recent search the up key last put into the field, and the field as it then was: up again goes to the one before it. */
  const recalled = useRef<{ at: number; query: string } | null>(null)
  /** Up at the top of the list goes back through the recent searches, as a shell does; false when there is none to go to. */
  const recall = (): boolean => {
    const from = !snap.query.trim() ? -1 : recalled.current?.query === snap.query ? recalled.current.at : null
    const next = from === null ? undefined : snap.searches[from + 1]
    if (next === undefined) return false
    recalled.current = { at: from! + 1, query: next }
    session.setQuery(next)
    return true
  }
  const chips: Chip[] = [...snap.committed.map((c) => c.chip), ...snap.draftChips]
  const kindTab = chips.map(tabOf).find(Boolean)
  const idle = !snap.query.trim()
  // Tiles on the Pictures and Videos tabs, and wherever nearly all that was found is one of those. What was opened
  // lately stays a list: it is known by name.
  const grid = !idle && hits.length > 0 && (kindTab?.id === 'image' || kindTab?.id === 'video' || hits.filter(pictured).length >= hits.length * GRID_SHARE)
  /** Results to a line of the list, and the line the selected one is on: `start`, `visible` and the list itself count lines. */
  const per = grid ? columns : 1
  const tile = Math.floor((GRID_INNER - (columns - 1) * TILE_GAP) / columns)
  const gridRow = tile + TILE_NAME + TILE_GAP
  const lineHeight = grid ? gridRow : ROW_HEIGHT
  const lines = Math.ceil(hits.length / per)
  const line = Math.floor(selected / per)

  // New result set, or the other layout: back to the top.
  useEffect(() => {
    setStart(0)
    visible.current = { start: 0, end: 0 }
    if (listRef.current) renderer.scrollToItem?.(listRef.current.id, 0)
  }, [snap.resultsVersion, grid, renderer])

  // Summon: focus the field and select its text so typing replaces the last query.
  useEffect(() => {
    setMenu(null)
    setInTiles(false)
    if (summon === 0 || !inputRef.current) return
    session.loadRecent()
    renderer.focusElement?.(inputRef.current.id)
    // No select-all API on <input>; replay the editor's own Cmd+A binding.
    ;(renderer as { simulateKeystrokes?: (keys: string) => void }).simulateKeystrokes?.(MAC ? 'cmd-a' : 'ctrl-a')
  }, [summon, renderer, session])

  // Keep the selected line mounted (windowed list) and inside the viewport.
  useEffect(() => {
    if (line < start || line >= start + WINDOW) setStart(Math.max(0, line - WINDOW / 2))
    const list = listRef.current
    if (!list) return
    const { start: vs, end: ve } = visible.current
    if (line <= vs) renderer.scrollToItem?.(list.id, line)
    else if (line >= ve - 1) {
      const viewport = renderer.getListScrollTop?.(list.id)?.[2] ?? lineHeight * (grid ? 3 : 5)
      renderer.scrollToItem?.(list.id, line, -(viewport - lineHeight - 2 * LIST_PADDING))
    }
  }, [selected]) // eslint-disable-line react-hooks/exhaustive-deps

  const toField = () => {
    setInTiles(false)
    if (inputRef.current) renderer.focusElement?.(inputRef.current.id)
  }
  const toTiles = () => {
    if (!tilesRef.current) return
    setInTiles(true)
    renderer.focusElement?.(tilesRef.current.id)
  }
  // Back from a message: the keys are the field's again, and the results are scrolled as they were.
  const wasReading = useRef(false)
  useEffect(() => {
    if (wasReading.current && !reading) {
      toField()
      const { version, at } = left.current
      if (listRef.current && at && version === snap.resultsVersion) renderer.scrollToItem?.(listRef.current.id, at[0]!, at[1])
    }
    wasReading.current = reading !== null
  }, [reading]) // eslint-disable-line react-hooks/exhaustive-deps
  // The tiles went, for a list or for nothing: the keys are the field's again.
  useEffect(() => {
    if (!grid && inTiles) toField()
  }, [grid]) // eslint-disable-line react-hooks/exhaustive-deps

  const pickKind = (tab: (typeof KIND_TABS)[number] | null) => {
    onBack()
    session.setKind(tab && tab.id !== kindTab?.id ? tab.raw : null, tab?.label)
  }
  const folders = folderSources(conn.status).length
  const accounts = accountSources(conn.status).length
  const firstRun = conn.status !== null && conn.status.sources.length === 0
  const status = conn.status
  // Offered only where nothing was opened or searched before: with a history, that is what an empty field shows.
  const found = useExamples(idle && !hits.length && !firstRun ? conn.engine : null, status?.sources[0]?.source.name, conn.contexts[0]?.name.split(/\s+/)[0], status?.stats.items ?? 0)
  const noResults = !idle && snap.phase !== 'none' && hits.length === 0 && !snap.loading && !snap.hybridPending
  // What the getting-started list ticks off is noticed here, where it happens.
  const searched = !idle && snap.phase !== 'none'
  const filtered = searched && chips.length > 0
  const menuOpen = menu !== null
  useEffect(() => {
    if (!started || started.hidden) return
    const change: Started = { ...(searched && !started.searched ? { searched: true } : {}), ...(filtered && !started.filtered ? { filtered: true } : {}), ...(menuOpen && !started.actions ? { actions: true } : {}) }
    if (Object.keys(change).length) onStarted?.(change)
  }, [started, searched, filtered, menuOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  /** What widens a search that found nothing, the likeliest first. Cmd and its number runs one. */
  const relaxations: Array<{ label: string; run: () => void }> = noResults
    ? [
        ...chips.map((chip, i) => ({
          label: msg('search.relax.withoutFilter', { filter: chip.label }),
          run: () => (chip.kind === 'kind' && i < snap.committed.length ? session.setKind(null) : session.removeChipAt(i)),
        })),
        ...(snap.weaker ? [{ label: msg('search.relax.showWeaker', { count: snap.weaker }), run: () => session.toggleWeak() }] : []),
        ...(snap.draft.includes('"') ? [{ label: msg('search.relax.withoutQuotes'), run: () => session.input(snap.draft.replaceAll('"', '')) }] : []),
      ].slice(0, 9)
    : []

  const chosen = session.selectedHit()
  // A message is in no folder and has nothing to preview but its text, which is beside the list.
  const message = chosen?.kind === 'message'
  const attached = !message && chosen?.provenance.account
  const actions: MenuItem[] = [
    { id: 'action-open', icon: 'square-top-down', label: openAt === null ? msg('search.action.open') : msg('search.action.openAt', { time: clock(openAt) }), keys: '↵', disabled: !chosen, run: () => onAction('open', session.selectedHit()) },
    { id: 'action-reveal', icon: 'folder-open', label: msg('search.action.showInFileManager'), keys: keys('↵'), disabled: !chosen || message, run: () => onAction('reveal', session.selectedHit()) },
    ...(attached ? [{ id: 'action-message', icon: 'letter' as const, label: msg('message.action.show'), keys: keys('⇧', 'M'), run: () => onAction('message', session.selectedHit()) }] : []),
    ...(message && chosen.link ? [{ id: 'action-mail-app', icon: 'letter-opened' as const, label: msg('message.action.mailApp'), keys: keys('O'), run: () => onAction('mailApp', session.selectedHit()) }] : []),
    ...(message && chosen.webLink ? [{ id: 'action-browser', icon: 'global' as const, label: msg('message.action.browser'), keys: keys('⇧', 'O'), run: () => onAction('browser', session.selectedHit()) }] : []),
    { id: 'action-copy', icon: chosen?.provenance.account ? 'link-minimalistic-2' : 'copy', label: chosen?.provenance.account ? msg('search.action.copyLink') : msg('search.action.copyPath'), keys: keys('⇧', 'C'), disabled: !chosen || (chosen.provenance.account && !chosen.link && !chosen.webLink), run: () => onAction('copy', session.selectedHit()) },
    ...(MAC ? [{ id: 'action-quicklook', icon: 'eye' as const, label: msg('search.action.quickLook'), keys: keys('Y'), disabled: !chosen || message, run: () => onAction('quickLook', session.selectedHit()) }] : []),
    ...(snap.weaker || snap.showWeak ? [{ id: 'action-weak', icon: snap.showWeak ? ('list-arrow-up' as const) : ('list-arrow-down' as const), label: snap.showWeak ? msg('search.action.hideWeaker') : msg('search.action.showWeaker', { count: snap.weaker }), keys: keys('.'), separated: true, run: () => session.toggleWeak() }] : []),
    ...(grid
      ? [
          { id: 'action-larger', icon: 'magnifier-zoom-in' as const, label: msg('search.action.largerTiles'), keys: keys('+'), disabled: columns <= TILES.fewest, separated: true, run: () => resize(-1) },
          { id: 'action-smaller', icon: 'magnifier-zoom-out' as const, label: msg('search.action.smallerTiles'), keys: keys('−'), disabled: columns >= TILES.most, run: () => resize(1) },
        ]
      : []),
    { id: 'action-sources', icon: 'tuning-2', label: msg('search.action.settings'), keys: keys(','), separated: true, run: onOpenSources },
  ]
  const onKeyDown = (event: KeyEvent, fromTiles = false): void => {
    if (cancelTwin(event)) return event.preventDefault()
    const cmd = mod(event)
    const shift = event.modifiers?.shift ?? false
    const key = event.key ?? ''
    // A message was just opened and has yet to take the keys from the field.
    if (reading) {
      if (key === 'escape') onBack()
      return event.preventDefault()
    }
    if (tilesHaveKeys.current && !fromTiles) return onTilesKey(event)
    if (menu !== null && (key === 'down' || key === 'up' || key === 'escape')) {
      if (key === 'escape') setMenu(null)
      else setMenu(nextEnabled(actions, menu, key === 'down' ? 1 : -1))
    } else if (key === 'k' && cmd) setMenu(menu === null ? firstEnabled(actions) : null)
    else if (cmd && /^[1-9]$/.test(key)) {
      // With nothing found the numbers widen the search; otherwise they pick a kind, All being the first.
      const relax = relaxations[Number(key) - 1]
      const n = Number(key) - 1
      if (relax) relax.run()
      else if (n === 0) session.setKind(null, '')
      else if (KIND_TABS[n - 1]) session.setKind(KIND_TABS[n - 1]!.raw, KIND_TABS[n - 1]!.label)
    }
    // The field has the left and right keys for its caret, and they never come here. So among tiles down hands the
    // keys to the tiles, where the arrows go four ways (onTilesKey); the tile that is selected stays so.
    else if (key === 'down') grid ? toTiles() : session.move(1)
    else if (key === 'up') (selected === 0 && recall()) || grid || session.move(-1)
    else if (key === 'pagedown') session.move(grid ? 3 * columns : 6)
    else if (key === 'pageup') session.move(grid ? -3 * columns : -6)
    else if (key === 'tab') {
      // Through All and the kinds, and round again.
      const at = kindTab ? KIND_TABS.indexOf(kindTab) + 1 : 0
      const next = (at + (shift ? -1 : 1) + KIND_TABS.length + 1) % (KIND_TABS.length + 1)
      session.setKind(next ? KIND_TABS[next - 1]!.raw : null, next ? KIND_TABS[next - 1]!.label : '')
    } else if (key === 'escape') {
      if (!session.clear()) onEscapeEmpty()
    }
    // Plain Enter is the input's Submit action; only Cmd+Enter lands here.
    else if (key === 'enter' && cmd) onAction('reveal', session.selectedHit())
    // Cmd+C is consumed by the field's Copy action, so copying the path is Cmd+Shift+C.
    else if (key === 'c' && cmd && shift) onAction('copy', session.selectedHit())
    else if (key === 'o' && cmd) message && onAction(shift ? 'browser' : 'mailApp', chosen)
    else if (key === 'm' && cmd && shift) attached && onAction('message', chosen)
    else if (key === 'y' && cmd) onAction('quickLook', session.selectedHit())
    else if (grid && cmd && (key === '=' || key === '+')) resize(-1)
    else if (grid && cmd && key === '-') resize(1)
    else if (key === ',' && cmd) onOpenSources()
    else if (key === '.' && cmd) session.toggleWeak()
    else return
    event.preventDefault()
  }
  /** The keys while the tiles have them. What is typed goes to the field, and the keys with it. */
  const onTilesKey = (event: KeyEvent): void => {
    if (cancelTwin(event)) return event.preventDefault()
    const key = event.key ?? ''
    const typed = mod(event) || event.modifiers?.ctrl || event.modifiers?.alt ? '' : (event.keyChar ?? (key.length === 1 ? key : ''))
    if (menu !== null) return onKeyDown(event, true)
    if (key === 'left') session.move(-1)
    else if (key === 'right') session.move(1)
    // Down from the line before the last goes to the last tile when there is none right below.
    else if (key === 'down') line < lines - 1 && session.move(per)
    else if (key === 'up') line === 0 ? toField() : session.move(-per)
    else if (key === 'escape') toField()
    else if (key === 'enter' && !mod(event)) onSubmit()
    else if (key === 'backspace') {
      toField()
      session.input(snap.inputValue.slice(0, -1))
    } else if (typed.length === 1) {
      toField()
      session.input(snap.inputValue + typed)
    } else return onKeyDown(event, true)
    event.preventDefault()
  }
  const onSubmit = () => {
    if (reading) return
    if (menu === null) return onAction('open', session.selectedHit())
    const item = actions[menu]
    setMenu(null)
    if (item && !item.disabled) item.run()
  }

  // One Clear for both lists: they are one history, the same that Settings clears.
  const clearRecent = (
    <Tip t={t} label={msg('search.recent.clear')}>
      <div testId="recent-clear" role="button" aria-label={msg('search.recent.clear')} onClick={() => session.forget()} style={{ cursor: 'pointer', keyboardFocusDim: false, active: { opacity: 0.6 } }}>
        <text style={{ color: t.secondary, fontSize: TYPE.caption, fontWeight: 500, hover: { color: t.text } }}>{msg('common.clear')}</text>
      </div>
    </Tip>
  )

  const split = (
    <div style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'row' }}>
      <div ref={tilesRef} testId="tiles" tabIndex={grid ? 0 : undefined} onKeyDown={grid ? onTilesKey : undefined} style={{ width: grid ? GRID_WIDTH : LIST_WIDTH, flexShrink: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {idle && snap.searches.length > 0 && (
          <>
            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', height: 28, paddingLeft: SPACE.large, paddingRight: SPACE.medium, paddingBottom: SPACE.hair, flexShrink: 0 }}>
              <text style={{ color: t.tertiary, fontSize: TYPE.caption, fontWeight: 500 }}>{msg('search.recent.searches')}</text>
              {clearRecent}
            </div>
            <div testId="searches" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 34, paddingLeft: SPACE.large, paddingRight: SPACE.medium, overflow: 'hidden', flexShrink: 0 }}>
              {snap.searches.map((q, i) => (
                <div
                  key={q}
                  testId={`search-${i}`}
                  role="button"
                  aria-label={msg('search.runQuery', { query: q })}
                  onClick={() => session.setQuery(q)}
                  style={{ display: 'flex', alignItems: 'center', height: 24, maxWidth: 150, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.chip, flexShrink: 0, cursor: 'pointer', hover: { backgroundColor: t.chipHover }, active: { backgroundColor: t.buttonActive } }}
                >
                  <text style={{ color: t.text, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{q}</text>
                </div>
              ))}
            </div>
          </>
        )}
        {idle && (
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', height: 28, paddingLeft: SPACE.large, paddingRight: SPACE.medium, paddingBottom: SPACE.hair, flexShrink: 0 }}>
            <text testId="recent" style={{ color: t.tertiary, fontSize: TYPE.caption, fontWeight: 500 }}>{msg('search.recent.opened')}</text>
            {!snap.searches.length && clearRecent}
          </div>
        )}
        <virtual-list
          key={grid ? 'grid' : 'list'}
          ref={listRef}
          testId="results"
          itemCount={lines}
          windowStart={start}
          estimatedItemHeight={lineHeight}
          overdraw={lineHeight * 4}
          style={{ flexGrow: 1, minHeight: 0, paddingTop: LIST_PADDING, paddingBottom: LIST_PADDING, scrollbarColor: t.scrollbar, scrollbarWidth: 5 }}
          onVisibleRange={(e) => {
            const vs = Math.floor(e.startIndex ?? 0)
            const ve = Math.floor(e.endIndex ?? vs)
            visible.current = { start: vs, end: ve }
            if (vs < start + 5 || ve > start + WINDOW - 5) setStart(Math.max(0, vs - WINDOW / 4))
          }}
        >
          {grid
            ? Array.from({ length: Math.max(0, Math.min(WINDOW, lines - start)) }, (_, i) => (
                <div key={start + i} testId={`tiles-${start + i}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: TILE_GAP, height: gridRow, paddingLeft: GRID_PADDING, paddingRight: GRID_PADDING }}>
                  {hits.slice((start + i) * per, (start + i + 1) * per).map((hit, j) => (
                    <Tile
                      key={hitKey(hit)}
                      hit={hit}
                      t={t}
                      index={(start + i) * per + j}
                      selected={(start + i) * per + j === selected}
                      keys={inTiles}
                      onPick={(index) => session.select(index)}
                      onOpen={(h) => onAction('open', h)}
                      thumbOf={thumbOf}
                      icons={icons}
                      size={tile}
                    />
                  ))}
                </div>
              ))
            : hits.slice(start, start + WINDOW).map((hit, i) => (
                <Row
                  key={hitKey(hit)}
                  hit={hit}
                  t={t}
                  index={start + i}
                  selected={start + i === selected}
                  onPick={(index) => session.select(index)}
                  onOpen={(h) => onAction('open', h)}
                  thumbOf={thumbOf}
                  icons={icons}
                />
              ))}
        </virtual-list>
      </div>
      <div style={{ width: 1, backgroundColor: t.separator, flexShrink: 0 }} />
      {chosen && <Preview key={hitKey(chosen)} t={t} hit={chosen} whole={grid} thumbOf={thumbOf} icons={icons} textOf={textOf} />}
    </div>
  )

  let body
  if (!conn.engine && conn.error) {
    body = (
      <EmptyState
        t={t}
        testId="unreachable"
        icon="danger-triangle"
        title={msg('search.unreachable.title')}
        body={msg('search.unreachable.body')}
      />
    )
  } else if (firstRun) {
    body = (
      <EmptyState
        t={t}
        testId="welcome"
        icon="trove"
        title={msg('search.welcome.title')}
        body={msg('search.welcome.body')}
        action={{ label: msg('search.welcome.addFolder'), onClick: onAddFolder }}
      />
    )
  } else if (idle && !hits.length) {
    // Nothing while the index is being asked, so the list does not change under the pointer.
    const examples = found === null ? [] : found.length ? found : EXAMPLES
    const indexed = !!status && !status.indexing.active && status.stats.items > 0
    const filter = examples[0]?.query
    /** What to try first, until each was tried or the list is put away: then the examples have the room. */
    const steps: Array<{ id: string; done: boolean; title: string; note?: string; keys?: string; run?: () => void }> =
      started && !started.hidden
        ? [
            { id: 'indexed', done: indexed, title: msg('search.started.indexed'), note: msg('search.started.indexedNote') },
            { id: 'searched', done: !!started.searched, title: msg('search.started.searched'), note: msg('search.started.searchedNote') },
            { id: 'filtered', done: !!started.filtered, title: msg('search.started.filtered'), note: filter ? msg('search.started.filteredTry', { query: filter }) : msg('search.started.filteredNote'), run: filter ? () => session.setQuery(filter) : undefined },
            { id: 'actions', done: !!started.actions, title: msg('search.started.actions'), keys: keys('K'), run: () => setMenu(firstEnabled(actions)) },
          ]
        : []
    const guiding = steps.some((s) => !s.done)
    body = guiding ? (
      <EmptyState
        t={t}
        testId="idle"
        icon="checklist-minimalistic"
        title={msg('search.started.title')}
        body={status?.indexing.active ? msg('search.idle.indexing') : msg('search.started.body')}
      >
        <div testId="started" style={{ display: 'flex', flexDirection: 'column', gap: SPACE.tight, marginTop: SPACE.medium, width: 420 }}>
          {steps.map((s) => (
            <div
              key={s.id}
              testId={`started-${s.id}`}
              role={s.run && !s.done ? 'button' : undefined}
              aria-label={s.run && !s.done ? s.title : undefined}
              onClick={s.done ? undefined : s.run}
              style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 32, paddingLeft: SPACE.medium, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.button, cursor: s.run && !s.done ? 'pointer' : 'default', hover: s.run && !s.done ? { backgroundColor: t.buttonHover } : undefined }}
            >
              <Tick t={t} done={s.done} />
              <text testId={`started-${s.id}-state`} style={{ color: s.done ? t.tertiary : t.text, fontSize: TYPE.small, flexGrow: 1, whiteSpace: 'nowrap' }}>{s.done ? `${s.title} · ${msg('search.started.done')}` : s.title}</text>
              {!s.done && s.note && <text testId={`started-${s.id}-note`} style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', paddingRight: SPACE.tight }}>{s.note}</text>}
              {!s.done && s.keys && <Keys t={t} keys={s.keys} />}
            </div>
          ))}
          <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'center', marginTop: SPACE.small }}>
            <Button t={t} testId="started-hide" label={msg('search.started.hide')} onClick={() => onStarted?.({ hidden: true })} />
          </div>
        </div>
      </EmptyState>
    ) : (
      <EmptyState
        t={t}
        testId="idle"
        icon="magnifier"
        title={status?.stats.items ? msg('search.idle.title', { files: msg('search.idle.files', { count: status.stats.items }), folders: formatList([...(folders ? [msg('search.idle.folders', { count: folders })] : []), ...(accounts ? [msg('search.idle.accounts', { count: accounts })] : [])]) }) : msg('search.idle.titleEmpty')}
        body={status?.indexing.active ? msg('search.idle.indexing') : msg('search.idle.body')}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.small, marginTop: SPACE.medium }}>
          {examples.map((e, i) => (
            <div key={e.query} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium }}>
              <div
                testId={`example-${i}`}
                role="button"
                aria-label={msg('search.runQuery', { query: e.query })}
                onClick={() => session.setQuery(e.query)}
                style={{ display: 'flex', alignItems: 'center', height: 24, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.chip, cursor: 'pointer', hover: { backgroundColor: t.chipHover } }}
              >
                <text style={{ color: t.text, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{e.query}</text>
              </div>
              <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{e.means}</text>
            </div>
          ))}
        </div>
      </EmptyState>
    )
  } else if (noResults) {
    body = (
      <EmptyState
        t={t}
        testId="no-results"
        icon={relaxations.length > WIDER_BELOW_ICON ? undefined : 'magnifier-x'}
        title={msg('search.noResults.title')}
        body={relaxations.length ? msg('search.noResults.wider') : msg('search.noResults.body')}
      >
        {relaxations.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.small, marginTop: SPACE.medium, alignItems: 'stretch' }}>
            {relaxations.map((r, i) => (
              <div
                key={r.label}
                testId={`relax-${i}`}
                role="button"
                aria-label={r.label}
                onClick={r.run}
                style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 30, paddingLeft: SPACE.medium, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.button, cursor: 'pointer', hover: { backgroundColor: t.buttonHover } }}
              >
                <text style={{ color: t.text, fontSize: TYPE.small, flexGrow: 1, whiteSpace: 'nowrap' }}>{r.label}</text>
                <Keys t={t} keys={keys(String(i + 1))} />
              </div>
            ))}
          </div>
        )}
      </EmptyState>
    )
  } else {
    body = split
  }

  return (
    <div style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* Search field: the filters lifted out of the text stand before it, as tokens. The top padding clears the hidden titlebar strip. */}
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 54, paddingTop: SPACE.small, paddingLeft: SPACE.large, paddingRight: SPACE.large, flexShrink: 0 }}>
        <SearchGlyph color={t.tertiary} />
        <div testId="chips" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0, marginRight: chips.some((c) => !tabOf(c)) ? 0 : -SPACE.medium }}>
          {/* A kind its tab already shows is not said twice. */}
          {chips.map((chip, i) => (tabOf(chip) ? null : <ChipView key={`${chip.kind}:${chip.raw}:${i}`} t={t} label={chip.label} testId={`chip-${i}`} onRemove={() => (onBack(), session.removeChipAt(i))} />))}
        </div>
        <input
          ref={inputRef}
          testId="query"
          autoFocus
          value={snap.inputValue}
          placeholder={chips.length ? '' : msg('search.field.placeholder')}
          onFocus={onBack}
          onChange={(e) => {
            onBack()
            // Typed into after a click on it: the keys are the field's again.
            if (tilesHaveKeys.current) setInTiles(false)
            session.input(e.value ?? '')
          }}
          onSubmit={onSubmit}
          onKeyDown={(e) => onKeyDown(e)}
          theme={{ caret: t.accent }}
          style={{ flexGrow: 1, minWidth: 80, fontSize: TYPE.query, lineHeight: 28, height: 28, color: t.text, selectionColor: t.selection }}
        />
      </div>

      {/* Kinds and result meta. */}
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 34, paddingLeft: SPACE.medium, paddingRight: SPACE.large, paddingBottom: SPACE.small, flexShrink: 0 }}>
        <div testId="kinds" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.hair, flexShrink: 0 }}>
          <KindTab t={t} id="all" label={msg('search.kind.all')} keys={keys('1')} active={!kindTab} onPick={() => pickKind(null)} />
          {KIND_TABS.map((k, i) => (
            <KindTab key={k.id} t={t} id={k.id} label={k.label} keys={keys(String(i + 2))} active={kindTab?.id === k.id} onPick={() => pickKind(k)} />
          ))}
        </div>
        <text testId="count" style={{ color: t.tertiary, fontSize: TYPE.caption, flexGrow: 1, minWidth: 0, textAlign: 'right', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {resultCount(snap, conn.status?.embedder.ready ?? true)}
        </text>
        {/* How the search was answered and how long it took, for the checks that watch a search settle. Not on screen. */}
        <div style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}>
          <text testId="meta" style={{ color: 'transparent', fontSize: 1 }}>{resultMeta(snap, conn.status?.embedder.ready ?? true)}</text>
        </div>
      </div>

      {/* The line under the field is also where a search that is still being answered shows: it fills while results by meaning are on their way. */}
      <div style={{ height: 1, backgroundColor: t.separator, flexShrink: 0 }}>
        {!idle && (snap.loading || snap.hybridPending) && (
          <div testId="searching" style={{ height: 1 }}>
            <motion.div key={snap.query} initial={{ width: 0 }} animate={{ width: SEARCHING_WIDTH }} transition={{ duration: 0.9, ease: 'easeOut' }} style={{ width: 0, height: 1, backgroundColor: t.accent }} />
          </div>
        )}
      </div>
      {update && !update.later && (
        <div testId="update-banner" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: 44, paddingLeft: SPACE.large, paddingRight: SPACE.medium, flexShrink: 0, backgroundColor: t.button, borderBottomWidth: 1, borderColor: t.separator }}>
          <text testId="update-banner-text" style={{ color: t.text, fontSize: TYPE.body, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{msg('search.update.available', { version: update.version })}</text>
          <Button t={t} testId="update-banner-notes" label={msg('search.update.notes')} onClick={onUpdateNotes} />
          <Button t={t} testId="update-banner-later" label={msg('search.update.later')} onClick={onUpdateLater} />
          <Button t={t} testId="update-banner-install" tone="primary" label={update.packaged ? msg('search.update.copyCommand') : update.installing ? msg('search.update.installing') : msg('search.update.install')} disabled={update.installing} onClick={onInstallUpdate} />
        </div>
      )}
      {!reading && <div style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>{body}</div>}
      {reading && <MessageView key={hitKey(reading)} t={t} hit={reading} engine={engine} footer={footer} icons={icons} onAction={actOn} onOpenLink={onOpenLink} onBack={onBack} onOpenSettings={onOpenSources} />}

      {!reading && <Footer t={t} {...footer}>
        {update?.later && (
          <div testId="update-available" role="button" aria-label={msg('search.update.updateToLabel', { version: update.version })} onClick={onOpenUpdate} style={{ flexShrink: 0, cursor: 'pointer' }}>
            <text style={{ color: t.accent, fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap' }}>{msg('search.update.updateTo', { version: update.version })}</text>
          </div>
        )}
        {updated && !update && (
          <div testId="updated" role="button" aria-label={msg('search.update.updatedLabel', { version: updated })} onClick={onUpdateNotes} style={{ flexShrink: 0, cursor: 'pointer' }}>
            <text style={{ color: t.accent, fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap' }}>{`${msg('search.update.updated', { version: updated })} · ${msg('search.update.notes')}`}</text>
          </div>
        )}
        <div testId="hints" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, flexShrink: 0 }}>
          {chosen && <Hint t={t} keys={'↵'} label={openAt === null ? msg('search.action.open') : msg('search.action.openAt', { time: clock(openAt) })} />}
          {chosen && !message && <Hint t={t} keys={keys('↵')} label={msg('search.action.showInFileManager')} />}
          <ActionsMenu t={t} items={actions} active={menu} onActive={setMenu} />
        </div>
      </Footer>}
    </div>
  )
}

function KindTab({ t, id, label, keys: shortcut, active, onPick }: { t: Theme; id: string; label: string; keys: string; active: boolean; onPick: () => void }) {
  return (
    <Tip t={t} label={`${label}  ${shortcut}`}>
      <div
        testId={`kind-${id}`}
        role="button"
        aria-label={label}
        aria-selected={active}
        onClick={onPick}
        style={{ display: 'flex', alignItems: 'center', height: 24, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, flexShrink: 0, cursor: 'pointer', keyboardFocusDim: false, backgroundColor: active ? t.button : undefined, hover: active ? undefined : { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
      >
        <text style={{ color: active ? t.text : t.secondary, fontSize: TYPE.small, fontWeight: 500, whiteSpace: 'nowrap' }}>{label}</text>
      </div>
    </Tip>
  )
}

/**
 * What the panel says about a search: how many were found, and what a person would want to know about them. That
 * results by meaning are not in yet, or could not be had, is said in plain words; how long it took is not said.
 * The line is cut at its end where it does not fit, so what changes how the results read comes first.
 */
export function resultCount(snap: SearchSnapshot, embedderReady: boolean): string {
  if (!snap.query.trim() || snap.phase === 'none') return ''
  const count = snap.hits.length >= 200 ? msg('search.count.resultsCapped', { count: snap.hits.length }) : msg('search.count.results', { count: snap.hits.length })
  const weaker = snap.weaker ? ` · ${msg('search.count.weaker', { count: snap.weaker, keys: keys('.') })}` : ''
  const dropped = snap.dropped.length ? ` · ${msg('search.count.dropped', { filters: snap.dropped.join(', ') })}` : ''
  const byWords = !embedderReady ? ` · ${msg('search.count.byWordsUntilReady')}` : snap.phase === 'hybrid' && !snap.hybridPending && snap.keywordOnly ? ` · ${msg('search.count.byWordsOnly')}` : ''
  return `${count}${dropped}${weaker}${byWords}`
}

/** "48 results · 12 ms · keyword + semantic": how a search was answered, for the checks that watch one settle. */
export function resultMeta(snap: SearchSnapshot, embedderReady: boolean): string {
  if (!snap.query.trim() || snap.phase === 'none') return snap.loading ? 'Searching' : ''
  const count = `${formatCount(snap.hits.length)}${snap.hits.length >= 200 ? '+' : ''} ${snap.hits.length === 1 ? 'result' : 'results'}`
  let semantic: string
  if (!embedderReady) semantic = 'semantic results warming up'
  // While a newer query waits for its answer the results on screen are the old one's, and are not called settled.
  else if (snap.phase === 'hybrid' && !snap.hybridPending) semantic = snap.keywordOnly ? 'keyword only' : 'keyword + semantic'
  else semantic = snap.hybridPending ? 'semantic pending' : 'keyword only'
  const weaker = snap.weaker ? ` · ${formatCount(snap.weaker)} weaker (${keys('.')})` : ''
  // A filter that matched nothing was searched as words: say so, or the results pass for that period's.
  const dropped = snap.dropped.length ? `No filter matched ${snap.dropped.join(', ')}, so it was searched as words · ` : ''
  return `${dropped}${count}${weaker} · ${snap.tookMs} ms · ${semantic}`
}

/**
 * The small picture of a picture or a video, once it is made; null until then, and for any other file. One that is
 * away, on a drive that is unplugged or on another device, has the picture kept of it, when there is one. With
 * `pages`, a PDF has its page.
 */
function useThumb(hit: SearchHit, thumbOf: ThumbOf, large = false, pages = false): string | null {
  const here = pictured(hit) || (pages && paged(hit))
  const [thumb, setThumb] = useState<string | null>(null)
  useEffect(() => {
    if (!here) return
    let live = true
    void thumbOf(hit, large).then((path) => live && setThumb(path))
    return () => {
      live = false
    }
  }, [here, thumbOf, hit, large])
  return thumb
}

type ThumbOf = (hit: SearchHit, large?: boolean) => Promise<string | null>
/**
 * A result as a tile: the picture, or a video's frame at the moment that was found with that moment on it. A file
 * that is away says where it is, on the picture kept of it. One with no picture, and one of another kind among
 * pictures, has its icon and its name.
 */
const Tile = memo(function Tile({ hit, t, index, selected, keys, onPick, onOpen, thumbOf, icons, size }: {
  hit: SearchHit
  t: Theme
  index: number
  selected: boolean
  /** Whether the tiles have the keys: the selected one then has the accent around it. */
  keys: boolean
  onPick: (i: number) => void
  onOpen: (hit: SearchHit) => void
  thumbOf: ThumbOf
  icons: Icons | undefined
  /** How many points a side. */
  size: number
}) {
  const p = hit.provenance
  const thumb = useThumb(hit, thumbOf, false, true)
  const { moment } = splitMoment(hit, parseSnippet(hit.snippet).text)
  const drive = p.online ? '' : p.volumeName
  const away = drive || p.device?.name
  return (
    <div style={{ width: size, flexShrink: 0, display: 'flex', flexDirection: 'column' }}>
      <div
        testId={`tile-${index}`}
        role="option"
        aria-selected={selected}
        aria-label={hit.title}
        onClick={(e) => (e.clickCount === 2 ? onOpen(hit) : onPick(index))}
        style={{
          position: 'relative',
          width: size,
          height: size,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          borderRadius: RADIUS.card,
          borderWidth: 2,
          borderColor: selected ? (keys ? t.accent : t.tertiary) : 'transparent',
          backgroundColor: selected ? t.selectedRow : t.button,
          cursor: 'pointer',
          hover: selected ? undefined : { backgroundColor: t.hoverRow },
        }}
      >
        {thumb ? (
          <img testId={`tile-picture-${index}`} src={thumb} objectFit={hit.kind === 'pdf' ? 'contain' : 'cover'} style={{ position: 'absolute', left: 0, top: 0, width: size - 4, height: size - 4, borderRadius: RADIUS.card - 2 }} />
        ) : (
          <FileIcon t={t} hit={hit} icons={icons} dim={!p.online} size={40} />
        )}
        {(moment || away) && (
          <div style={{ position: 'absolute', left: SPACE.tight, bottom: SPACE.tight, right: SPACE.tight, display: 'flex', flexDirection: 'row', gap: SPACE.tight, overflow: 'hidden' }}>
            {moment && <Badge t={t} tone="over" testId={`tile-moment-${index}`} label={moment} />}
            {away && <Badge t={t} tone={p.online || thumb ? 'over' : 'warn'} testId={`tile-away-${index}`} icon={drive ? undefined : deviceIcon(deviceAway(p))} label={away} />}
          </div>
        )}
      </div>
      {/* Every tile is named: two pictures that look alike are told apart by what they are called. */}
      <div style={{ display: 'flex', alignItems: 'center', height: TILE_NAME, paddingLeft: SPACE.hair, paddingRight: SPACE.hair }}>
        <text testId={`tile-name-${index}`} style={{ color: selected ? t.text : p.online ? t.secondary : t.tertiary, fontSize: TYPE.caption, minWidth: 0, flexGrow: 1, textAlign: 'center', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{hit.title}</text>
      </div>
    </div>
  )
})

const Row = memo(function Row({ hit, t, index, selected, onPick, onOpen, thumbOf, icons }: {
  hit: SearchHit
  t: Theme
  index: number
  selected: boolean
  onPick: (i: number) => void
  onOpen: (hit: SearchHit) => void
  thumbOf: ThumbOf
  icons: Icons | undefined
}) {
  const offline = !hit.provenance.online
  // A picture or a video on this machine shows itself in place of its icon, once that is made.
  const thumb = useThumb(hit, thumbOf)
  const { text, terms } = parseSnippet(hit.snippet)
  // A recording's or a video's moment goes in a badge, as a page does; the words stay as the snippet.
  const { moment, words: snippet } = splitMoment(hit, text)
  const how = snippet ? null : matchedBy(hit)
  return (
    <div style={{ height: ROW_HEIGHT, paddingTop: 1, paddingBottom: 1, paddingLeft: SPACE.small, paddingRight: SPACE.small }}>
      <div
        testId={`row-${index}`}
        role="option"
        aria-selected={selected}
        aria-label={hit.title}
        onClick={(e) => (e.clickCount === 2 ? onOpen(hit) : onPick(index))}
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: SPACE.medium,
          height: ROW_HEIGHT - 2,
          overflow: 'hidden',
          paddingLeft: SPACE.small,
          paddingRight: SPACE.medium,
          borderRadius: RADIUS.row,
          // The row Enter acts on is said once, by its fill.
          backgroundColor: selected ? t.selectedRow : 'transparent',
          hover: selected ? undefined : { backgroundColor: t.hoverRow },
        }}
      >
        {thumb ? (
          <img testId={`thumb-${index}`} src={thumb} objectFit="cover" style={{ width: 32, height: 32, borderRadius: RADIUS.row, flexShrink: 0, opacity: offline ? 0.55 : 1 }} />
        ) : (
          <FileIcon t={t} hit={hit} icons={icons} dim={offline} testId={`icon-${index}`} />
        )}
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', flexGrow: 1, minWidth: 0, gap: SPACE.tight }}>
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minWidth: 0 }}>
            <Runs text={hit.title} terms={terms} color={offline ? t.secondary : t.text} wash={t.matchWash} size={TYPE.body} weight={500} />
            {hit.loc?.page !== undefined && <Badge t={t} label={msg('search.row.page', { page: String(hit.loc.page) })} />}
            {moment && <Badge t={t} testId={`moment-${index}`} label={moment} />}
            {offline && <Badge t={t} tone="warn" label={msg('search.row.offline')} />}
            {hit.provenance.device && <Badge t={t} maxWidth={DEVICE_WIDTH} icon={deviceIcon(deviceAway(hit.provenance))} iconTestId={deviceAway(hit.provenance) ? `row-device-away-${index}` : `row-device-${index}`} label={hit.provenance.device.name} />}
          </div>
          {snippet ? (
            <Runs text={snippet} terms={terms} color={t.secondary} wash={t.matchWash} size={TYPE.small} weight={400} />
          ) : how ? (
            <text testId={`how-${index}`} style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{how}</text>
          ) : (
            <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{shortWhere(hit.provenance)}</text>
          )}
        </div>
      </div>
    </div>
  )
})

const KIND_NAME: Record<ItemKind, string> = {
  pdf: msg('search.kindName.pdf'),
  document: msg('search.kindName.document'),
  spreadsheet: msg('search.kindName.spreadsheet'),
  presentation: msg('search.kindName.presentation'),
  text: msg('search.kindName.text'),
  code: msg('search.kindName.code'),
  image: msg('search.kindName.image'),
  audio: msg('search.kindName.audio'),
  video: msg('search.kindName.video'),
  archive: msg('search.kindName.archive'),
  message: msg('search.kindName.message'),
  other: msg('search.kindName.other'),
}

/** A result of a device that is away. One on a drive that is unplugged from a connected device names the drive. */
const deviceAway = (p: SearchHit['provenance']): boolean => !!p.device && !p.online && !p.volumeName

/** The selected result at length: what it is, where it is, and the passage that found it with more of the file around it. */
function Preview({ t, hit, whole, thumbOf, icons, textOf }: {
  t: Theme
  hit: SearchHit
  /** Beside tiles, which crop it, the picture is shown whole and larger. */
  whole: boolean
  thumbOf: ThumbOf
  icons: Icons | undefined
  textOf: (hit: SearchHit) => Promise<string>
}) {
  const p = hit.provenance
  const shown = useThumb(hit, thumbOf, true, true)
  // A PDF's page stands where its icon would, beside its name: the words found in it keep the room below.
  const page = hit.kind === 'pdf' ? shown : null
  const thumb = page ? null : shown
  const { text, terms } = parseSnippet(hit.snippet)
  const { moment, words: snippet } = splitMoment(hit, text)
  /** The file's text, once read. */
  const [full, setFull] = useState('')
  const more = excerptOf(full, snippet, hit.loc?.charStart ?? 0)
  useEffect(() => {
    let live = true
    // Not for every row the selection passes on its way down the list.
    const timer = setTimeout(() => void textOf(hit).then((text) => live && setFull(text)), 120)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [hit, textOf, snippet])
  const passage = more || snippet
  // The other places the words stand in the file, once its text is read: the file folded down to its matches.
  const also = whole || thumb ? [] : otherMatches(full, terms, passage)
  const how = matchedBy(hit)
  const found =
    hit.loc?.page !== undefined ? msg('search.preview.onPage', { page: String(hit.loc.page) }) : moment ? msg('search.preview.atMoment', { moment }) : passage ? (hit.snippet ? msg('search.preview.matchingText') : msg('search.preview.fromFile')) : null
  const kind = hit.ext && hit.ext.length <= 5 ? `${hit.ext.toUpperCase()} · ${KIND_NAME[hit.kind]}` : KIND_NAME[hit.kind]
  // A device that is away names no drive.
  const where = !p.online && p.volumeName
    ? { text: msg('search.preview.notConnected', { volume: p.volumeName }), color: t.warn }
    : p.device && deviceAway(p)
      ? { text: msg(hit.kind === 'message' ? 'search.preview.messageAway' : 'search.preview.deviceAway', { device: p.device.name }), color: t.warn }
    : p.device
      ? { text: msg(hit.kind === 'message' ? 'search.preview.messageOnDevice' : 'search.preview.onDevice', { device: p.device.name }), color: t.secondary }
      : null
  const facts: Array<{ id: string; label: string; value: string; lines?: number }> = [
    { id: 'kind', label: msg('search.preview.kind'), value: `${hit.ext && hit.ext.length <= 5 && hit.ext.toUpperCase() === KIND_NAME[hit.kind] ? KIND_NAME[hit.kind] : kind} · ${formatSize(hit.size)}` },
    { id: 'modified', label: msg('search.preview.modified'), value: formatDate(hit.mtime) },
    { id: 'where', label: msg('search.preview.where'), value: whereLine(p), lines: 2 },
    ...(hit.copies ? [{ id: 'copies', label: msg('search.preview.copies'), value: msg('search.preview.copiesElsewhere', { copies: String(hit.copies) }) }] : []),
  ]
  const marks = terms.map((query) => ({ query, color: t.matchWash, radius: 3 }))
  return (
    <div testId="preview" style={{ flexGrow: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: SPACE.medium, paddingTop: SPACE.large, paddingBottom: SPACE.medium, paddingLeft: SPACE.large + SPACE.tight, paddingRight: SPACE.large + SPACE.tight, overflow: 'hidden' }}>
      {thumb && <img testId="preview-picture" src={thumb} objectFit={whole ? 'contain' : 'cover'} style={{ width: '100%', height: whole ? 150 : 132, borderRadius: RADIUS.card, flexShrink: 0, backgroundColor: whole ? t.button : undefined }} />}
      <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, flexShrink: 0 }}>
        {page && <img testId="preview-page" src={page} objectFit="contain" style={{ height: PAGE_HEIGHT, borderRadius: RADIUS.row - 2, borderWidth: 1, borderColor: t.border, flexShrink: 0 }} />}
        {!shown && <FileIcon t={t} hit={hit} icons={icons} dim={!p.online} size={40} />}
        <text testId="preview-title" style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600, lineHeight: 20, lineClamp: 2, flexGrow: 1, minWidth: 0 }}>{hit.title}</text>
      </div>

      {(found || how) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.small, flexGrow: 1, minHeight: 0, overflow: 'hidden' }}>
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
            {found && <text style={{ color: t.tertiary, fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap' }}>{found}</text>}
            {how && <text style={{ color: t.tertiary, fontSize: TYPE.caption, whiteSpace: 'nowrap' }}>{found ? `· ${how}` : how}</text>}
          </div>
          {passage && (
            <div testId="preview-text" highlight={marks} style={{ minWidth: 0, flexShrink: 0 }}>
              <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 19, lineClamp: thumb ? (whole ? 1 : 3) : also.length ? 4 : 9 }}>{passage}</text>
            </div>
          )}
          {also.length > 0 && <text style={{ color: t.tertiary, fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap', flexShrink: 0, marginTop: SPACE.hair }}>{msg('search.preview.alsoInFile')}</text>}
          {also.map((text, i) => (
            <div key={i} testId={`preview-also-${i}`} highlight={marks} style={{ minWidth: 0, flexShrink: 0 }}>
              <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 19, lineClamp: 2 }}>{text}</text>
            </div>
          ))}
        </div>
      )}
      {!found && !how && <div style={{ flexGrow: 1 }} />}

      {/* What the file is, as a label and its value to a line: the same places for the same facts, whatever is selected. */}
      <div testId="preview-facts" style={{ display: 'flex', flexDirection: 'column', gap: SPACE.tight, flexShrink: 0, borderTopWidth: 1, borderColor: t.separator, paddingTop: SPACE.medium }}>
        {facts.map((f) => (
          <div key={f.id} style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: SPACE.medium }}>
            <text style={{ color: t.tertiary, fontSize: TYPE.caption, lineHeight: 16, width: 58, flexShrink: 0 }}>{f.label}</text>
            {f.id === 'where' && p.device && (
              <div style={{ display: 'flex', alignItems: 'center', height: 16, marginRight: SPACE.tight - SPACE.medium, flexShrink: 0 }}>
                <Icon name={deviceIcon(deviceAway(p))} color={t.secondary} size="badge" testId={deviceAway(p) ? 'preview-device-away' : 'preview-device'} />
              </div>
            )}
            <text testId={`preview-${f.id}`} style={{ color: t.secondary, fontSize: TYPE.caption, lineHeight: 16, flexGrow: 1, minWidth: 0, ...(f.lines ? { lineClamp: f.lines } : { whiteSpace: 'nowrap' as const, textOverflow: 'ellipsis' as const }) }}>{f.value}</text>
          </div>
        ))}
        {where && <text style={{ color: where.color, fontSize: TYPE.caption, lineHeight: 16 }}>{where.text}</text>}
      </div>
    </div>
  )
}

/**
 * Matched terms get GPUIX's native highlight wash. Inline styled runs are not
 * possible: sibling <text> nodes in a block stack as lines, nested <text> becomes a div.
 */
function Runs({ text, terms, color, wash, size, weight }: {
  text: string
  terms: string[]
  color: string
  wash: string
  size: number
  weight: number
}) {
  return (
    <div highlight={terms.map((query) => ({ query, color: wash, radius: 3 }))} style={{ minWidth: 0, flexShrink: 1 }}>
      <text style={{ color, fontSize: size, fontWeight: weight, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{text}</text>
    </div>
  )
}
