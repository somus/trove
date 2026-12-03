// Builds the media corpus of the eval in .vendor/eval-media/corpus (see README.md): fetches the photos and the read
// speech, and makes the recordings, videos, voice memos and pictures of text from them. What is there is kept, so a
// run that stopped is run again. Needs a Mac (`say` speaks the memos and the videos' sound), ffmpeg and ImageMagick;
// elsewhere, copy rec/memos, pics/text and vid from a Mac's corpus first, and the rest is fetched and made with ffmpeg.
//   bun packages/core/evals/media/build.ts
import { existsSync, mkdirSync, renameSync, rmSync, utimesSync } from 'node:fs'
import { photoDay } from './photos.ts'
import { join } from 'node:path'

const here = import.meta.dir
const root = join(here, '..', '..', '..', '..', '.vendor', 'eval-media')
const corpus = join(root, 'corpus')
const dl = join(root, 'dl')
const json = <T>(name: string) => Bun.file(join(here, name)).json() as Promise<T>
const dir = (...parts: string[]) => {
  const d = join(...parts)
  mkdirSync(d, { recursive: true })
  return d
}
function run(...cmd: string[]) {
  // `say` is a Mac's, so what it speaks is made there; with those files copied in, the rest builds anywhere.
  if (!Bun.which(cmd[0]!)) throw new Error(`${cmd[0]} is not on the PATH`)
  const p = Bun.spawnSync(cmd, { stdout: 'ignore', stderr: 'pipe' })
  if (p.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${p.stderr.toString().slice(-400)}`)
}

async function fetchTo(url: string, file: string, headers?: Record<string, string>) {
  if (existsSync(file)) return
  // The photo server drops a connection now and then.
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers })
      if (!res.ok) throw new Error(`${url}: ${res.status}`)
      await Bun.write(`${file}.part`, res)
      break
    } catch (err) {
      if (attempt === 4) throw err
      await Bun.sleep(1000 * attempt)
    }
  }
  renameSync(`${file}.part`, file)
}
async function each<T>(items: T[], at: number, work: (item: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(Array.from({ length: at }, async () => { for (let x = queue.shift(); x !== undefined; x = queue.shift()) await work(x) }))
}
const COCO = 'http://images.cocodataset.org/val2017/'
type Video = { clip: string; start: number; image: string; said: string }
type Made = { sounds: Record<string, string>; memos: Array<{ file: string; said: string }>; shots: Array<{ name: string; text: string; photo?: string; alone?: boolean; style?: 'dark' | 'paper' | 'small' }> }

// What people wrote about each photo of COCO val2017 and the things marked in it, which the queries are made from.
type Annotations = { images: Array<{ id: number; file_name: string }>; annotations: Array<{ image_id: number; caption?: string; category_id?: number }>; categories?: Array<{ id: number; name: string }> }
const videos = await json<Video[]>('videos.json')
if (!existsSync(join(dl, 'coco.json'))) {
  dir(dl)
  await fetchTo('http://images.cocodataset.org/annotations/annotations_trainval2017.zip', join(dl, 'annotations.zip'))
  run('unzip', '-o', '-q', join(dl, 'annotations.zip'), 'annotations/captions_val2017.json', 'annotations/instances_val2017.json', '-d', dl)
  const said = (await Bun.file(join(dl, 'annotations', 'captions_val2017.json')).json()) as Annotations
  const marked = (await Bun.file(join(dl, 'annotations', 'instances_val2017.json')).json()) as Annotations
  const names = new Map(marked.categories!.map((c) => [c.id, c.name]))
  const of = new Map(said.images.map((i) => [i.id, { file: i.file_name, captions: [] as string[], things: new Set<string>() }]))
  for (const a of said.annotations) of.get(a.image_id)!.captions.push(a.caption!.trim())
  for (const a of marked.annotations) of.get(a.image_id)!.things.add(names.get(a.category_id!)!)
  await Bun.write(join(dl, 'coco.json'), JSON.stringify(Object.fromEntries([...of.values()].sort((a, b) => a.file.localeCompare(b.file)).map((x) => [x.file, { captions: x.captions, things: [...x.things].sort() }]))))
}

// Photos: all 5,000 of COCO val2017 but those the videos show. `photos.json` names the 600 the queries of each split
// are about; the rest are there to be told apart from them. COCO's files carry no date, so each is given a day from
// 2022 to 2025 by its number, for the queries that ask for a year.
const stills = new Set(videos.map((v) => v.image))
const photos = Object.keys((await Bun.file(join(dl, 'coco.json')).json()) as Record<string, unknown>).filter((f) => !stills.has(f))
const coco = dir(corpus, 'pics', 'coco')
await each(photos, 16, (f) => fetchTo(COCO + f, join(coco, f)))
for (const f of photos) utimesSync(join(coco, f), photoDay(f), photoDay(f))
console.log(`${photos.length} photos`)

// Read speech: recordings of twelve sentences each, joined from the clips of mini LibriSpeech: 76 from dev-clean-2
// for the dev split, 76 from train-clean-5, with other readers and books, for the test split.
for (const set of ['dev-clean-2', 'train-clean-5']) {
  if (existsSync(join(dl, 'LibriSpeech', set))) continue
  await fetchTo(`https://www.openslr.org/resources/31/${set}.tar.gz`, join(dl, `${set}.tar.gz`))
  run('tar', '-xzf', join(dl, `${set}.tar.gz`), '-C', dl)
}
const recordings = await json<Record<string, { set: string; clips: string[] }>>('recordings.json')
const read = dir(corpus, 'rec', 'libri')
for (const [name, { set, clips }] of Object.entries(recordings)) {
  if (existsSync(join(read, name))) continue
  const inputs = clips.flatMap((id) => ['-i', join(dl, 'LibriSpeech', set, ...id.split('-').slice(0, 2), `${id}.flac`)])
  run('ffmpeg', '-v', 'error', '-y', ...inputs, '-filter_complex', `concat=n=${clips.length}:v=0:a=1`, '-c:a', 'aac', '-b:a', '64k', join(read, name))
}
console.log(`${Object.keys(recordings).length} recordings`)

// Sound with no speech in it, which no query should bring up.
const made = await json<Made>('made.json')
const sounds = dir(corpus, 'rec', 'sounds')
for (const [name, source] of Object.entries(made.sounds)) {
  if (!existsSync(join(sounds, name))) run('ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', source, '-c:a', 'aac', '-b:a', '96k', join(sounds, name))
}

// Voice memos, spoken by the system's voice.
const tmp = dir(root, 'tmp')
const speak = (text: string, file: string) => existsSync(file) || run('say', '-o', file, text)
const memos = dir(corpus, 'rec', 'memos')
for (const m of made.memos) {
  if (existsSync(join(memos, m.file))) continue
  speak(m.said, join(tmp, 'memo.aiff'))
  run('ffmpeg', '-v', 'error', '-y', '-i', join(tmp, 'memo.aiff'), '-c:a', 'aac', join(memos, m.file))
  rmSync(join(tmp, 'memo.aiff'))
}

// Pictures of text: a screenshot each, as a window, a dark terminal, a printed page or small type, and of some a
// copy as a phone would take it, skewed and noisy. A copy marked `alone` is kept without its screenshot, so that
// only what was read in the photo answers for its words.
const STYLES = {
  window: ['xc:#f4f4f6', '/System/Library/Fonts/Geneva.ttf', '34', '#222', '#d0d4dc'],
  dark: ['xc:#1e1f24', '/System/Library/Fonts/Menlo.ttc', '30', '#e6e6e6', '#33363d'],
  paper: ['xc:#ffffff', '/System/Library/Fonts/Supplemental/Times New Roman.ttf', '34', '#111', '#ffffff'],
  small: ['xc:#f4f4f6', '/System/Library/Fonts/Geneva.ttf', '24', '#222', '#d0d4dc'],
} as const
const text = dir(corpus, 'pics', 'text')
for (const s of made.shots) {
  if (existsSync(join(text, s.alone ? s.photo! : `${s.name}.png`)) && (!s.photo || existsSync(join(text, s.photo)))) continue
  const png = join(s.alone ? tmp : text, `${s.name}.png`)
  const [paper, font, size, ink, bar] = STYLES[s.style ?? 'window']
  run('magick', '-size', '1100x700', paper, '-font', font, '-pointsize', size, '-fill', ink, '-annotate', '+60+90', s.text, '-fill', bar, '-draw', 'rectangle 0,0 1100,40', png)
  if (s.photo) {
    run('magick', png, '-background', '#5a4a3a', '-virtual-pixel', 'background', '-distort', 'Perspective', '0,0 40,30  1100,0 1060,60  0,700 10,690  1100,700 1080,650', '-blur', '0x1.2', '-attenuate', '0.6', '+noise', 'Gaussian', '-modulate', '95,80', '-quality', '80', join(text, s.photo))
  }
}

// Videos: six other photos shown for ten seconds each, with a sentence said at the start of each.
const SCENE = 10
const shownIn = dir(dl, 'stills')
await each(videos, 8, (v) => fetchTo(COCO + v.image, join(shownIn, v.image)))
const clips = dir(corpus, 'vid')
for (const clip of new Set(videos.map((v) => v.clip))) {
  if (existsSync(join(clips, clip))) continue
  const scenes = videos.filter((v) => v.clip === clip).sort((a, b) => a.start - b.start)
  const n = scenes.length
  scenes.forEach((s, i) => speak(s.said, join(tmp, `${clip}-${i}.aiff`)))
  const shown = scenes.flatMap((s) => ['-loop', '1', '-framerate', '25', '-t', String(SCENE), '-i', join(shownIn, s.image)])
  const said = scenes.flatMap((_, i) => ['-i', join(tmp, `${clip}-${i}.aiff`)])
  const picture = scenes.map((_, i) => `[${i}:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}];`).join('') + scenes.map((_, i) => `[v${i}]`).join('') + `concat=n=${n}:v=1:a=0[vout];`
  const sound = scenes.map((s, i) => `[${i + n}:a]aresample=22050,adelay=${s.start * 1000}|${s.start * 1000}[a${i}];`).join('') + scenes.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${n}:normalize=0,apad=whole_dur=${n * SCENE}[aout]`
  run('ffmpeg', '-v', 'error', '-y', ...shown, ...said, '-filter_complex', picture + sound, '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-g', '50', '-c:a', 'aac', '-t', String(n * SCENE), join(clips, clip))
}
// Footage: clips of a thing each and four open films, from Wikimedia Commons, made smaller. clips.json names each
// one's author and licence. Commons asks whoever fetches many files to say who they are, and refuses the rest.
type Clip = { file: string; from: string }
const footage = await json<Clip[]>('clips.json')
const real = dir(corpus, 'vid', 'real')
const fetched = dir(dl, 'clips')
for (const c of footage) {
  if (existsSync(join(real, c.file))) continue
  const source = join(fetched, `${c.file.slice(0, -4)}.${c.from.split('.').at(-1)}`)
  if (!existsSync(source)) {
    const contact = process.env.TROVE_EVAL_CONTACT
    if (!contact) throw new Error('set TROVE_EVAL_CONTACT to a web page or an address of yours: Wikimedia Commons asks it of whoever fetches its files (https://w.wiki/4wJS)')
    await fetchTo(c.from, source, { 'User-Agent': `trove-media-eval/1.0 (${contact})` })
    await Bun.sleep(2000)
  }
  run('ffmpeg', '-v', 'error', '-y', '-i', source, '-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', join(real, c.file))
}
rmSync(tmp, { recursive: true })
console.log(`${made.memos.length} memos, ${made.shots.length} pictures of text, ${new Set(videos.map((v) => v.clip)).size} videos, ${footage.length} clips and films in ${corpus}`)
