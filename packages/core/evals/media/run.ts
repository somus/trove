// Media search eval: indexes the corpus build.ts made, beside the documents of evals/corpus, with the real models,
// and scores pictures, pictures of text, recordings, videos and voice memos, and what they do to document queries.
//   bun packages/core/evals/media/run.ts [--transcripts] [--split dev|test|all] [--fresh] [--only <set>]... [--scoring name=number]... [--verbose] [--out results.json]
// Sets: pics things kinds dated none text audio video footage memos docs. Compare two --out files with evals/compare.ts.
// The index is kept in .vendor/eval-media/data between runs (data-transcripts with --transcripts, where what is said
// is written down too, started as a copy of the other), so only the first run, or --fresh, reads the corpus.
import { Database } from 'bun:sqlite'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createEngine } from '../../src/engine.ts'
import { SCORING } from '../../src/search/searcher.ts'
import { updateSettings, writeSettings } from '../../src/settings.ts'
import { type SearchHit, VECTOR_KIND } from '../../src/types.ts'
import { testFolderPlugin } from '../../src/testing/folder-plugin.ts'
import { photoDay } from './photos.ts'

const here = import.meta.dir
const root = join(here, '..', '..', '..', '..', '.vendor', 'eval-media')
const corpus = join(root, 'corpus')
const docs = join(here, '..', 'corpus')
const args = (flag: string) => process.argv.flatMap((a, i) => (a === flag && process.argv[i + 1] ? [process.argv[i + 1]!] : []))
const transcripts = process.argv.includes('--transcripts')
const verbose = process.argv.includes('--verbose')
const only = args('--only')
const out = args('--out')[0]
// 'dev' is what the numbers in searcher.ts were chosen on; 'test' is looked at only to check a change.
const split = args('--split')[0] ?? 'dev'
const inSplit = (s: string | undefined) => split === 'all' || (s ?? 'dev') === split
const plain = join(root, 'data')
const dataDir = transcripts ? join(root, 'data-transcripts') : plain
if (!existsSync(join(corpus, 'vid')) || !existsSync(join(root, 'dl', 'coco.json'))) throw new Error(`no corpus in ${corpus}: run build.ts first`)
if (process.argv.includes('--fresh')) rmSync(dataDir, { recursive: true, force: true })
const json = <T>(file: string) => Bun.file(file).json() as Promise<T>

type Hit = { path: string; media: boolean; weak: boolean; second?: number; snippet: string }
type Row = { q: string; tag: string; rank: number; shown: number; ms: number; folded: boolean; moment?: boolean; fits?: boolean; right5?: number; of5?: number }
type Timed = { q: string; expect: string[]; start: number; end: number; tag: string; split?: string }
type Made = { memos: Array<{ file: string; q: string; about: 'doc' | 'memo' }>; shots: Array<{ name: string; words: string; describes: string; photo?: string; alone?: boolean; split?: string }> }
type Photo = { captions: string[]; things: string[] }

if (!existsSync(join(dataDir, 'settings.json'))) {
  // What is said is written down after a file is read, so the index without it is a start for the one with it.
  if (transcripts && existsSync(join(plain, 'index.db'))) {
    mkdirSync(dataDir, { recursive: true })
    for (const f of ['index.db', 'index.db-wal', 'settings.json']) if (existsSync(join(plain, f))) cpSync(join(plain, f), join(dataDir, f))
    updateSettings((s) => (s.indexing = { ...s.indexing, transcripts: true }), dataDir)
  } else writeSettings({ mcp: { enabled: false }, indexing: { pictures: true, audio: true, video: true, transcripts, onBattery: 'all', pauseWhenHot: false } }, dataDir)
}
// --scoring name=number: a number of SCORING to try in place of its own (see sweep.ts).
const scoring = Object.fromEntries(args('--scoring').map((s) => [s.split('=')[0]!, Number(s.split('=')[1])]))
for (const [k, v] of Object.entries(scoring)) if (!(k in SCORING) || !Number.isFinite(v)) throw new Error(`--scoring ${k}=${v}: not a number of SCORING`)
// "last summer" is read by the day and the place: mid-January 2026 in India, after the last of the photos.
const engine = await createEngine({ dataDir, power: null, log: () => {}, scoring, now: () => Date.UTC(2026, 0, 15, 12) / 1000, timeZone: 'Asia/Kolkata', plugins: [testFolderPlugin] })
try {
  // An index made in another checkout names that one's files: none is a right answer here, and every query scores 0%.
  const folders = (await engine.status()).sources.map((s) => join(s.volume.mountPoint ?? '/', s.source.root))
  for (const folder of folders.length ? [corpus, docs] : []) if (!folders.includes(folder)) throw new Error(`the index in ${dataDir} is of ${folders.join(' and ')}, not of ${folder}: run the eval from the checkout it was made in`)
  if (!folders.length) {
    const media = await engine.addSource({ plugin: 'folder', name: 'media', fields: { folder: corpus } })
    // Thousands of files named by number look like a dataset, whose media would be listed by name only.
    await engine.setSourceReadAnyway({ id: media.id, folders: ['pics/coco'] })
    await engine.addSource({ plugin: 'folder', name: 'docs', fields: { folder: docs } })
  }
  for (let last = 0; ; ) {
    const s = await engine.status()
    if (!s.indexing.active && s.stats.queued === 0 && s.stats.pending === 0 && s.embedder.ready) break
    if (Date.now() - last > 60_000) console.log(`reading: ${s.stats.pending} files to go, ${s.stats.queued} queued`), (last = Date.now())
    await Bun.sleep(1000)
  }
  while ((await engine.search({ query: 'warm up', limit: 1, local: true })).keywordOnly) await Bun.sleep(200)
  // Pictures and recordings that were not read still leave an index that answers, with documents: every photo query
  // then scores 0% and nothing says why.
  const db = new Database(join(dataDir, 'index.db'), { readonly: true })
  const read = (kind: string, vector: number) => (db.query('select count(distinct i.id) n from chunk_vec_bin b join chunks c on c.id = b.chunk_id join items i on i.id = c.item_id where i.kind = ? and b.kind = ?').get(kind, vector) as { n: number }).n
  const files = (folder: string) => readdirSync(join(corpus, folder), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.')).length
  for (const [kind, vector, folder] of [['image', VECTOR_KIND.picture, 'pics'], ['audio', VECTOR_KIND.audio, 'rec']] as const) {
    if (read(kind, vector) < 0.98 * files(folder)) throw new Error(`the index in ${dataDir} holds what ${read(kind, vector)} of the ${files(folder)} files in ${folder} show or sound like: read the corpus again with --fresh`)
  }
  db.close()
  const { stats } = await engine.status()
  console.log(`corpus: ${stats.items} files, ${stats.chunks} passages, ${stats.errors} errors${transcripts ? ', with transcripts' : ''}; split: ${split}`)

  const isMedia = (h: SearchHit) => h.kind === 'image' || h.kind === 'audio' || h.kind === 'video'
  async function search(q: string): Promise<{ hits: Hit[]; ms: number }> {
    const res = await engine.search({ query: q, limit: 20, local: true, mode: 'hybrid' })
    // A run where the model did not answer measures keyword search and looks like a collapse in quality.
    if (res.keywordOnly) throw new Error(`the embedder did not answer for "${q}": run again`)
    const hits = res.hits.map((h) => {
      const abs = h.provenance.absolutePath ?? ''
      const path = abs.startsWith(`${corpus}/`) ? abs.slice(corpus.length + 1) : `docs/${abs.slice(docs.length + 1)}`
      return { path, media: isMedia(h), weak: !!h.weak, second: h.loc?.second, snippet: h.snippet }
    })
    if (hits.some((h) => h.path.startsWith('rec/sounds/') && !h.weak)) noise++
    return { hits, ms: res.tookMs }
  }
  const rows: Row[] = []
  let noise = 0
  const notes: string[] = []
  const want = (set: string) => !only.length || only.includes(set)
  /**
   * Scores one query: the place of the first hit `right` holds for and, for a recording or video, whether `at` holds
   * for the moment shown.
   */
  async function score(tag: string, q: string, right: string[] | ((h: Hit) => boolean), at?: (h: Hit) => boolean) {
    const { hits, ms } = await search(q)
    const is = typeof right === 'function' ? right : (h: Hit) => right.includes(h.path)
    const rank = hits.findIndex(is) + 1
    const hit = rank ? hits[rank - 1]! : null
    const row: Row = { q, tag, rank, shown: hits.filter((h) => !h.weak).length, ms, folded: !!hit?.weak, ...(at && hit?.second !== undefined ? { moment: at(hit) } : {}) }
    rows.push(row)
    if (verbose && rank !== 1) console.log(`  [${tag}] "${q}" -> rank ${rank || 'miss'}; top: ${hits[0]?.path ?? 'nothing'}${typeof right === 'function' ? '' : `; want: ${right[0]}`}`)
    return { row, hits, hit }
  }
  const pct = (a: number, n: number) => (n ? `${((100 * a) / n).toFixed(0)}%` : '-')

  // The photos: what people wrote about each and the things marked in it.
  const coco = await json<Record<string, Photo>>(join(root, 'dl', 'coco.json'))
  const about = await json<Record<string, string[]>>(join(here, 'photos.json'))
  const mine = Object.entries(about).flatMap(([s, files]) => (inSplit(s) ? files : []))
  const photo = (h: Hit) => (h.path.startsWith('pics/coco/') ? coco[h.path.slice('pics/coco/'.length)] : undefined)
  const things = [...new Set(Object.values(coco).flatMap((p) => p.things))]
  const named = (text: string) => things.filter((t) => new RegExp(`\\b${t}(e?s)?\\b`, 'i').test(text))
  const shows = (wanted: string[]) => (h: Hit) => wanted.every((t) => photo(h)?.things.includes(t))
  /** How many of the first five photos `right` holds for: one right photo of several says little about a query many fit. */
  const firstFive = (row: Row, hits: Hit[], right: (h: Hit) => boolean) => {
    const five = hits.filter((h) => photo(h)).slice(0, 5)
    row.right5 = five.filter(right).length
    row.of5 = five.length
  }

  // A photo by a caption someone wrote for it. `fits`: the first result is that photo or shows every thing the
  // caption names, since several photos answer "a cat on a bed" as well as the one it was written for.
  if (want('pics')) {
    for (const file of mine) {
      for (const i of [0, 1]) {
        const caption = coco[file]!.captions[i]!
        const { row, hits } = await score(`pics-caption${i + 1}`, caption, [`pics/coco/${file}`])
        const wanted = named(caption)
        row.fits = row.rank === 1 || (wanted.length > 0 && hits.length > 0 && shows(wanted)(hits[0]!))
      }
    }
  }
  // Photos by a word or two for what they show, as people type: right is any photo with those things marked in it.
  const short = (await json<Array<{ q: string; things: string[]; split: string }>>(join(here, 'things.json'))).filter((x) => inSplit(x.split))
  if (want('things')) {
    for (const x of short) {
      const { row, hits } = await score(x.things.length === 1 ? 'things-one' : 'things-two', x.q, shows(x.things))
      firstFive(row, hits, shows(x.things))
    }
  }
  // The word for a kind of file in the query: "photo of", "picture of" (a frame of a video counts), "video of", "<thing> photos".
  const scenes = await json<Array<{ clip: string; start: number; image: string; said: string }>>(join(here, 'videos.json'))
  if (want('kinds')) {
    for (const file of mine) await score('kind-photo-of', `photo of ${coco[file]!.captions[0]!}`, [`pics/coco/${file}`])
    for (const v of scenes) {
      await score('kind-picture-video', `picture of ${coco[v.image]!.captions[0]!}`, [`vid/${v.clip}`])
      await score('kind-video-of', `video of ${coco[v.image]!.captions[0]!}`, [`vid/${v.clip}`])
    }
    for (const x of short.filter((x) => x.things.length === 1)) {
      const { row, hits } = await score('kind-photos', `${x.q} photos`, shows(x.things))
      firstFive(row, hits, shows(x.things))
    }
  }
  // A year with the thing: "from 2024" keeps that year's photos only, a bare "2024" prefers them.
  if (want('dated')) {
    const one = short.filter((x) => x.things.length === 1)
    for (const [i, x] of one.entries()) {
      const year = 2022 + (i % 4)
      const then = (h: Hit) => shows(x.things)(h) && photoDay(h.path.slice('pics/coco/'.length)).getUTCFullYear() === year
      for (const [tag, q] of [['dated-from', `${x.q} photos from ${year}`], ['dated-prefer', `${x.q} photos ${year}`]] as const) {
        const { row, hits } = await score(tag, q, then)
        firstFive(row, hits, then)
      }
    }
    // A season with the thing, as India has them: "from last summer" keeps its months only, a bare "last summer"
    // prefers them. A thing no photo of those months shows is not asked.
    const seasons = [['summer', '2025-03', '2025-05'], ['monsoon', '2025-06', '2025-09'], ['winter', '2024-12', '2025-02']] as const
    for (const [i, x] of one.entries()) {
      const [season, from, to] = seasons[i % 3]!
      const inSeason = (file: string) => photoDay(file).toISOString().slice(0, 7) >= from && photoDay(file).toISOString().slice(0, 7) <= to
      if (!Object.entries(coco).some(([file, p]) => p.things.includes(x.things[0]!) && inSeason(file))) continue
      const then = (h: Hit) => shows(x.things)(h) && inSeason(h.path.slice('pics/coco/'.length))
      for (const [tag, q] of [['season-from', `${x.q} photos from last ${season}`], ['season-prefer', `${x.q} photos last ${season}`]] as const) {
        const { row, hits } = await score(tag, q, then)
        firstFive(row, hits, then)
      }
    }
  }
  // Things no photo shows and no recording says: nothing of that kind should be shown.
  if (want('none')) {
    const none = await json<Record<'photo' | 'sound', string[]>>(join(here, 'queries-none.json'))
    for (const kind of ['photo', 'sound'] as const) {
      let shown = 0
      for (const q of none[kind]) {
        const { hits, ms } = await search(q)
        const strong = hits.filter((h) => h.media && !h.weak).length
        rows.push({ q, tag: `none-${kind}`, rank: 0, shown: strong, ms, folded: false })
        if (strong) shown++
        if (verbose && strong) console.log(`  [none-${kind}] "${q}" -> ${strong} shown; top: ${hits.find((h) => h.media && !h.weak)!.path}`)
      }
      notes.push(`${kind === 'photo' ? 'things no photo shows' : 'things no recording says'}: media shown above the fold for ${shown} of ${none[kind].length} queries`)
    }
  }
  // A picture of text by words in it, by what it is, and the same words for a photo taken of it. A photo that is
  // `alone` has no screenshot beside it with the same words, and is asked for both ways itself.
  const made = await json<Made>(join(here, 'made.json'))
  if (want('text')) {
    for (const s of made.shots.filter((s) => inSplit(s.split))) {
      if (s.alone) {
        await score('text-photo-words', s.words, [`pics/text/${s.photo}`])
        await score('text-photo-described', s.describes, [`pics/text/${s.photo}`])
        continue
      }
      await score('text-words', s.words, [`pics/text/${s.name}.png`])
      await score('text-described', s.describes, [`pics/text/${s.name}.png`])
      if (s.photo) await score('text-photo', s.words, [`pics/text/${s.photo}`])
    }
  }
  // A recording by six words of a sentence in it, or the sentence in other words. A window of sound shown at s covers
  // s to s+10, a written passage (its words follow "at m:ss:") s to s+30.
  if (want('audio')) {
    for (const x of (await json<Timed[]>(join(here, 'queries-audio.json'))).filter((x) => inSplit(x.split))) {
      await score(`audio-${x.tag}`, x.q, x.expect, (h) => h.second! < x.end && h.second! + (h.snippet.includes(': ') ? 30 : 10) > x.start)
    }
  }
  // A video by what one of its six scenes shows, and by what is said at the start of one.
  if (want('video')) {
    for (const v of scenes) {
      await score('video-scene', coco[v.image]!.captions[0]!, [`vid/${v.clip}`], (h) => h.second! >= v.start && h.second! < v.start + 10)
      await score('video-speech', v.said.replace(/\.$/, ''), [`vid/${v.clip}`], (h) => h.second! < v.start + 5 && h.second! + 10 > v.start)
    }
  }
  // Footage: a clip by what it shows, in a sentence and in a word or two, and a film by one of its scenes or a line
  // said in it. A frame is taken every five seconds, so a scene's moment is right within five seconds of it.
  if (want('footage')) {
    type Clip = { file: string; split?: string; q?: string; short?: string; scenes?: Array<{ q: string; at: Array<[number, number]> }>; said?: Array<{ q: string; start: number; end: number }> }
    const clips = await json<Clip[]>(join(here, 'clips.json'))
    const path = (c: Clip) => `vid/real/${c.file}`
    for (const c of clips) {
      if (c.q && inSplit(c.split)) {
        await score('footage-described', c.q, [path(c)])
        // Photos show an elephant too, so the word asks for a video. "fox" is as well answered by the clip of fox
        // cubs, and by a video made of a photo of one.
        const stills = scenes.filter((v) => coco[v.image]!.captions.some((x) => x.toLowerCase().includes(c.short!))).map((v) => `vid/${v.clip}`)
        await score('footage-short', `video of ${c.short!}`, [...clips.filter((x) => x.short?.includes(c.short!)).map(path), ...stills])
      }
      for (const s of c.scenes ?? []) await score('footage-scene', s.q, [path(c)], (h) => s.at.some(([from, to]) => h.second! >= from - 5 && h.second! <= to + 5))
      for (const s of c.said ?? []) await score('footage-speech', s.q, [path(c)], (h) => h.second! < s.end && h.second! + (h.snippet.includes(': ') ? 30 : 10) > s.start)
    }
  }
  // A voice memo by a few words on its subject: half are on a subject a document covers too.
  if (want('memos')) {
    for (const m of made.memos) await score(m.about === 'doc' ? 'memo-beside-doc' : 'memo-alone', m.q, [`rec/memos/${m.file}`])
  }
  // The document queries, with the media beside the documents: media must not push the right document down, and
  // must not be shown for a query nothing answers.
  if (want('docs')) {
    const queries = (await Promise.all(['queries.json', 'queries-gen.json', 'queries-dated.json'].map((f) => json<Array<{ q: string; expect: string[]; split?: string }>>(join(here, '..', f))))).flat().filter((x) => inSplit(x.split))
    let pushed = 0
    let withMedia = 0
    let unanswered = 0
    let unansweredWithMedia = 0
    for (const x of queries) {
      const expect = x.expect.map((p) => `docs/${p}`)
      const strongMedia = (hits: Hit[]) => hits.some((h) => h.media && !h.weak)
      if (!expect.length) {
        const { hits } = await search(x.q)
        unanswered++
        if (strongMedia(hits)) unansweredWithMedia++
        continue
      }
      const { row, hits } = await score('docs', x.q, expect)
      if (row.rank !== hits.filter((h) => !h.media).findIndex((h) => expect.includes(h.path)) + 1) pushed++
      if (strongMedia(hits)) withMedia++
    }
    notes.push(`documents: media above the right document for ${pushed} queries, shown above the fold for ${withMedia}; of ${unanswered} queries nothing answers, media shown for ${unansweredWithMedia}`)
  }
  notes.push(`sound with no speech in it shown above the fold for ${noise} queries`)

  console.log('tag                   n   R@1   R@5  R@10   MRR  folded  moment  fits  of 5    ms')
  for (const tag of [...new Set(rows.map((r) => r.tag))].filter((t) => !t.startsWith('none-'))) {
    const of = rows.filter((r) => r.tag === tag)
    const n = of.length
    const within = (k: number) => pct(of.filter((r) => r.rank >= 1 && r.rank <= k).length, n).padStart(5)
    const share = (has: (r: Row) => boolean, is: (r: Row) => boolean) => (of.some(has) ? pct(of.filter(is).length, of.filter(has).length) : '')
    const five = of.some((r) => r.of5 !== undefined) ? pct(of.reduce((s, r) => s + (r.right5 ?? 0), 0), of.reduce((s, r) => s + (r.of5 ?? 0), 0)) : ''
    const mrr = of.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / n
    const ms = of.reduce((s, r) => s + r.ms, 0) / n
    console.log(
      `${tag.padEnd(19)} ${String(n).padStart(4)} ${within(1)} ${within(5)} ${within(10)} ${mrr.toFixed(2).padStart(5)} ${String(of.filter((r) => r.folded).length).padStart(7)} ${share((r) => r.moment !== undefined, (r) => !!r.moment).padStart(7)} ${share((r) => r.fits !== undefined, (r) => !!r.fits).padStart(5)} ${five.padStart(5)} ${ms.toFixed(0).padStart(5)}`,
    )
  }
  console.log('folded = right answers under "weaker matches"; moment = of the recordings and videos found at a moment, those where it is the right one;')
  console.log('fits = the first result is the photo the caption was written for or shows every thing it names; of 5 = of the first five photos, those that are right')
  for (const note of notes) console.log(note)
  if (out) await Bun.write(out, JSON.stringify(rows))
} finally {
  await engine.shutdown()
}
