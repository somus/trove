// How fast media is indexed on this machine: pictures, sound, transcripts and video, read and embedded one piece at a
// time through the readers and the model servers the indexer uses, as it uses them. The inputs are made from the
// test fixtures with ffmpeg, fresh for each round so that no cache in a server answers for the model. Each figure is
// taken in ROUNDS rounds after a warm-up on small inputs; the rounds are reported apart so their spread shows.
// Prints a table and one JSON object; with GITHUB_STEP_SUMMARY set, the table is added to the job summary too.
// Needs the models where the real embedder tests find them (.vendor, or the models folder of TROVE_DATA_DIR), ffmpeg
// (the fetched one, or one on the PATH) and, outside macOS, TROVE_OCR_MODELS for the text in pictures.
//   bun bench-media.ts
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { arch, availableParallelism, cpus, release, tmpdir, totalmem, type, version } from 'node:os'
import { join } from 'node:path'
import { createEmbedder } from '@trove/core/embed/embedder'
import { ensureModel, ffmpegPath, findEncoders, findSpeech, LLAMA_TAG } from '@trove/core/embed/model'
import { createTranscriber } from '@trove/core/embed/transcriber'
import { defaultAudio, soundWindows, SPEECH_SECONDS } from '@trove/core/extract/audio'
import { ocrModelDir } from '@trove/core/extract/ocr-xberg'
import { defaultPictures, VisionPictures, type Picture } from '@trove/core/extract/picture'
import { defaultVideo, videoFrames } from '@trove/core/extract/video'

const ROUNDS = 2
/** Per round: two minutes in a Linux container given four of an M1 Pro's cores, half a minute on its graphics chip. */
const PICTURES = 5
const SOUND_SECONDS = 90
const VIDEO_SECONDS = 60

const fixtures = join(import.meta.dir, '..', '..', 'core', 'test-fixtures')
const encoders = findEncoders()
const speech = findSpeech()
if (!encoders || !speech) throw new Error('the encoders and the speech model are missing: fetch them with fetch-media-models.ts')
const files = await ensureModel()
const ffmpeg = existsSync(ffmpegPath()) ? ffmpegPath() : Bun.which('ffmpeg')
if (!ffmpeg) throw new Error('no ffmpeg: fetch it with fetch-media-models.ts or put one on the PATH')
const pictures = defaultPictures()
const ocr = pictures instanceof VisionPictures || ocrModelDir() !== null
const audio = defaultAudio()
const video = defaultVideo()

const dir = mkdtempSync(join(tmpdir(), 'trove-bench-'))
/** The servers announce their pids in their logs. */
const pids = { embedder: 0, speech: 0 }
const pidOf = (server: keyof typeof pids) => (line: string) => {
  const m = /^trove-server-pid (\d+)$/.exec(line)
  if (m) pids[server] = Number(m[1])
}
// As the engine starts them, but kept up between rounds: the speech server would otherwise stop after a minute idle.
const embedder = createEmbedder({ ...files, mmprojPath: encoders, socketPath: join(dir, 'llama.sock'), idleMs: 0, onLog: pidOf('embedder') })
const transcriber = createTranscriber({ serverPath: files.serverPath, ...speech, socketPath: join(dir, 'llama-s.sock'), idleMs: 0, onLog: pidOf('speech') })

function run(args: string[]) {
  const p = Bun.spawnSync([ffmpeg!, '-v', 'error', '-nostdin', '-y', ...args], { windowsHide: true })
  if (p.exitCode !== 0) throw new Error(`ffmpeg failed: ${p.stderr.toString().trim()}`)
}

/** The spoken sentence of the fixtures with a pause after it: said over and over, 150 words a minute, as in a talk. */
const sentence = join(dir, 'sentence.wav')
run(['-i', join(fixtures, 'sample-speech.m4a'), '-af', 'apad=pad_dur=1.5', sentence])

/**
 * The inputs of round `r` (0 is the warm-up), seeded by it. Pictures: the scanned page as a 12 megapixel photo with
 * grain. A recording: the sentence over and over with faint noise, as AAC. A video: a pattern that never repeats (each
 * frame is kept, as in a film that keeps moving), 1280 by 720 at 5 frames a second with a key frame every two seconds,
 * over the round's recording.
 */
function make(r: number, count: number, seconds: number, filmSeconds: number) {
  const picturePaths = Array.from({ length: count }, (_, i) => {
    const path = join(dir, `picture-${r}-${i}.jpg`)
    run(['-i', join(fixtures, 'sample-picture.jpg'), '-vf', `scale=4032:4032:force_original_aspect_ratio=decrease,noise=alls=12:all_seed=${r * 100 + i}`, '-q:v', '3', path])
    return path
  })
  const recording = join(dir, `recording-${r}.m4a`)
  run(['-stream_loop', '-1', '-i', sentence, '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.02:seed=${r}`, '-filter_complex', 'amix=inputs=2:normalize=0', '-t', String(seconds), '-ac', '1', '-c:a', 'aac', '-b:a', '64k', recording])
  const film = join(dir, `film-${r}.mp4`)
  run(['-f', 'lavfi', '-i', `cellauto=s=1280x720:rate=5:rule=110:random_fill_ratio=0.5:random_seed=${r + 1}:scroll=1`, '-i', recording, '-t', String(filmSeconds), '-map', '0:v', '-map', '1:a', '-c:v', 'mpeg4', '-q:v', '5', '-g', '10', '-pix_fmt', 'yuv420p', '-c:a', 'copy', film])
  return { pictures: picturePaths, recording, seconds, film, filmSeconds }
}

async function time(work: () => Promise<unknown>): Promise<number> {
  const began = performance.now()
  await work()
  return (performance.now() - began) / 1000
}

const perHour = (took: number, seconds: number) => Math.round((took * 3600) / seconds)

async function round(input: ReturnType<typeof make>) {
  // A picture as the indexer reads it: the file with its text, the text embedded, then the picture. Read once more
  // without its text, so the time of OCR is the difference.
  let decode = 0
  let read = 0
  let encode = 0
  let textChars = 0
  for (const path of input.pictures) {
    decode += await time(() => pictures.read(path, { text: false }))
    let picture: Picture | undefined
    read += await time(async () => (picture = await pictures.read(path, { text: true })))
    textChars += picture!.text.length
    encode += await time(async () => {
      if (picture!.text) await embedder.embedDocuments([{ text: picture!.text, title: 'picture.jpg' }])
      await embedder.embedPictures!([picture!.image])
    })
  }
  const n = input.pictures.length
  // A recording: its windows of sound, and with transcripts its stretches written down and embedded.
  let windows = 0
  const sound = await time(async () => {
    for await (const w of soundWindows(audio, input.recording, 0)) {
      await embedder.embedSounds!([w.data])
      windows++
    }
  })
  let stretches = 0
  let words = 0
  const transcripts = await time(async () => {
    for await (const s of soundWindows(audio, input.recording, 0, undefined, SPEECH_SECONDS, SPEECH_SECONDS)) {
      const text = await transcriber.transcribe(s.data)
      if (text) await embedder.embedDocuments([{ text, title: 'recording.m4a' }])
      stretches++
      words += text.split(/\s+/).filter(Boolean).length
    }
  })
  // A video: its frames, then its soundtrack.
  let frames = 0
  let filmWindows = 0
  const film = await time(async () => {
    for await (const f of videoFrames(video, input.film, 0)) {
      await embedder.embedPictures!([f.data])
      frames++
    }
    for await (const w of soundWindows(audio, input.film, 0)) {
      await embedder.embedSounds!([w.data])
      filmWindows++
    }
  })
  return {
    pictures: {
      count: n,
      decodePerSecond: +(n / decode).toFixed(2),
      ocrSecondsEach: ocr ? +((read - decode) / n).toFixed(2) : null,
      encodeSecondsEach: +(encode / n).toFixed(2),
      perSecond: +(n / (read + encode)).toFixed(3),
      textChars,
    },
    sound: { seconds: input.seconds, windows, took: +sound.toFixed(1), secondsPerHour: perHour(sound, input.seconds) },
    transcripts: { seconds: input.seconds, stretches, words, took: +transcripts.toFixed(1), secondsPerHour: perHour(transcripts, input.seconds) },
    video: { seconds: input.filmSeconds, frames, windows: filmWindows, took: +film.toFixed(1), secondsPerHour: perHour(film, input.filmSeconds) },
  }
}

/** The most memory the server has held, in MB, where the system keeps that: Linux and Windows. */
function peakMB(pid: number): number | null {
  if (!pid) return null
  if (process.platform === 'linux') {
    const kb = /VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]
    return kb ? Math.round(Number(kb) / 1024) : null
  }
  if (process.platform === 'win32') {
    const bytes = Bun.spawnSync(['powershell', '-NoProfile', '-Command', `(Get-Process -Id ${pid}).PeakWorkingSet64`]).stdout.toString().trim()
    return bytes ? Math.round(Number(bytes) / 2 ** 20) : null
  }
  return null
}

const log = (line: string) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${line}`)
try {
  const llama = Bun.spawnSync([files.serverPath, '--version'], { windowsHide: true })
  const machine = {
    cpu: cpus()[0]?.model.trim(),
    cores: availableParallelism(),
    ramGB: Math.round(totalmem() / 2 ** 30),
    os: `${type()} ${release()} ${arch()}`,
    osVersion: version(),
  }
  log('making the inputs')
  const inputs = [make(0, 1, 12, 10), ...Array.from({ length: ROUNDS }, (_, i) => make(i + 1, PICTURES, SOUND_SECONDS, VIDEO_SECONDS))]
  log('starting the servers')
  const embedderStart = await time(() => embedder.start())
  // The speech server starts with its first request: the spoken sentence of the fixtures.
  const [said] = await Array.fromAsync(soundWindows(audio, join(fixtures, 'sample-speech.m4a'), 0))
  const speechStart = await time(() => transcriber.transcribe(said!.data))
  const rounds = []
  for (const [i, input] of inputs.entries()) {
    log(i ? `round ${i} of ${ROUNDS}` : 'warm-up')
    rounds.push(await round(input))
  }
  const result = {
    machine,
    llama: { tag: LLAMA_TAG, version: `${llama.stdout}${llama.stderr}`.split('\n').map((l) => l.trim()).filter(Boolean) },
    ocr,
    startSeconds: { embedder: +embedderStart.toFixed(1), speech: +speechStart.toFixed(1) },
    peakMB: { embedder: peakMB(pids.embedder), speech: peakMB(pids.speech) },
    warmUp: rounds[0],
    rounds: rounds.slice(1),
  }
  const measured = result.rounds
  const row = (label: string, value: (r: (typeof measured)[number]) => number | null) => `| ${label} | ${measured.map((r) => value(r) ?? 'n/a').join(' | ')} |`
  const minutes = (s: number) => +(s / 60).toFixed(1)
  const table = [
    `**${machine.cpu}**, ${machine.cores} cores, ${machine.ramGB} GB, ${machine.os}; llama.cpp ${LLAMA_TAG}`,
    '',
    `| | ${measured.map((_, i) => `round ${i + 1}`).join(' | ')} |`,
    `|---|${measured.map(() => '---:').join('|')}|`,
    row('pictures decoded a second', (r) => r.pictures.decodePerSecond),
    row('seconds of OCR a picture', (r) => r.pictures.ocrSecondsEach),
    row('seconds of the model a picture', (r) => r.pictures.encodeSecondsEach),
    row('pictures indexed a second, all told', (r) => r.pictures.perSecond),
    row('minutes for an hour of sound', (r) => minutes(r.sound.secondsPerHour)),
    row('minutes for an hour of transcripts', (r) => minutes(r.transcripts.secondsPerHour)),
    row('minutes for an hour of video (frames and sound)', (r) => minutes(r.video.secondsPerHour)),
    '',
    `Servers started in ${result.startSeconds.embedder} s (embedder) and ${result.startSeconds.speech} s (speech, with a first request); most memory held ${result.peakMB.embedder ?? 'n/a'} MB and ${result.peakMB.speech ?? 'n/a'} MB.`,
  ].join('\n')
  console.log(table)
  console.log(JSON.stringify(result))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`)
} finally {
  await Promise.all([embedder.stop(), transcriber.stop()])
  rmSync(dir, { recursive: true, force: true })
}
