// Real llama-server + EmbeddingGemma. Skipped unless TROVE_REAL_EMBEDDER=1 (needs the vendored or downloaded model).
import { defaultAudio, needsFfmpeg, soundWindows, SPEECH_SECONDS } from '../extract/audio.ts'
import { defaultPictures } from '../extract/picture.ts'
import { defaultVideo, videoFrames } from '../extract/video.ts'
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmbedder, EmbedderUnavailableError } from './embedder.ts'
import { ensureModel, ffmpegPath, findEncoders, findSpeech, MODEL_ID } from './model.ts'
import { createTranscriber } from './transcriber.ts'
import reference from './reference-vectors.json'
import { dotInt8 } from '../search/quantize.ts'

const enabled = process.env.TROVE_REAL_EMBEDDER === '1'
/** Sound and film are decoded here: by the Mac's own helper, or by an ffmpeg already fetched into the models folder (CI fetches one). */
const decodes = !needsFfmpeg() || existsSync(ffmpegPath())
const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')

describe.skipIf(!enabled)('real embedder', async () => {
  const logs: string[] = []
  const files = enabled ? await ensureModel() : null
  // describe bodies run even when skipped: only make the directory when the tests will run (and clean it up).
  const dir = enabled ? mkdtempSync(join(tmpdir(), 'trove-emb-')) : ''
  const socketPath = join(dir, 'llama.sock')
  const embedder = createEmbedder({ ...files!, socketPath, onLog: (l) => logs.push(l) })
  afterAll(async () => {
    await embedder.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i]!, 0)

  test('embeds documents and queries as unit vectors that rank sensibly', async () => {
    const docs = await embedder.embedDocuments([
      { text: 'Jane was caught in the rain on her way to Netherfield and took a violent cold.', title: 'letters.html' },
      { text: 'Quarterly revenue grew by twelve percent on strong cloud sales.', title: 'report.pdf' },
    ])
    expect(embedder.ready).toBe(true)
    expect(docs.length).toBe(2)
    for (const v of docs) {
      expect(v.length).toBe(768)
      expect(Math.abs(dot(v, v) - 1)).toBeLessThan(1e-4)
    }
    const q = await embedder.embedQuery('who got sick after walking in the rain')
    expect(dot(q, docs[0]!)).toBeGreaterThan(dot(q, docs[1]!))
  }, 120_000)

  test('the pinned build still makes the vectors MODEL_ID names', async () => {
    // A llama.cpp update that fails here embeds differently: MODEL_ID has to change with it, and every index is
    // then embedded again. One that passes keeps the id, and every index with it.
    expect(reference.modelId).toBe(MODEL_ID)
    const stored = (v: string) => new Int8Array(new Uint8Array(Buffer.from(v, 'base64')).buffer)
    const docs = await embedder.embedDocuments(reference.documents.map(({ text, title }) => ({ text, title })))
    reference.documents.forEach((d, i) => expect(dotInt8(docs[i]!, stored(d.v))).toBeGreaterThan(0.995))
    expect(dotInt8(await embedder.embedQuery(reference.query.text), stored(reference.query.v))).toBeGreaterThan(0.995)
  }, 120_000)

  // Needs the picture encoder as well, which is fetched only where pictures are turned on.
  test.skipIf(!findEncoders())('with its encoders the server embeds a picture next to the words for what it shows, and text as before', async () => {
    const words = { text: 'Jane was caught in the rain on her way to Netherfield.', title: 'letters.html' }
    const [before] = await embedder.embedDocuments([words])
    await embedder.setEncoders(findEncoders())
    const [page] = await embedder.embedPictures!([await Bun.file(join(import.meta.dir, '..', '..', 'test-fixtures', 'sample-picture.jpg')).bytes()])
    expect(Math.abs(dot(page!, page!) - 1)).toBeLessThan(1e-4)
    expect(dot(await embedder.embedQuery('a page of printed text'), page!)).toBeGreaterThan(dot(await embedder.embedQuery('a dog running on a beach'), page!))
    const [after] = await embedder.embedDocuments([words])
    expect(dot(before!, after!)).toBeGreaterThan(0.9999)
    await embedder.setEncoders(null)
  }, 120_000)

  // The Mac decodes sound by itself; elsewhere it needs the fetched ffmpeg.
  test.skipIf(!findEncoders() || !decodes)('with its encoders the server embeds speech next to the words that are said', async () => {
    await embedder.setEncoders(findEncoders())
    const windows = await Array.fromAsync(soundWindows(defaultAudio(), join(import.meta.dir, '..', '..', 'test-fixtures', 'sample-speech.m4a'), 0))
    const [said] = await embedder.embedSounds!(windows.map((w) => w.data))
    expect(Math.abs(dot(said!, said!) - 1)).toBeLessThan(1e-4)
    expect(dot(await embedder.embedQuery('caught in the rain on her way'), said!)).toBeGreaterThan(dot(await embedder.embedQuery('a dog running on a beach'), said!) + 0.1)
    await embedder.setEncoders(null)
  }, 120_000)

  test.skipIf(!findSpeech() || !decodes)('the speech model writes down what is said', async () => {
    const transcriber = createTranscriber({ serverPath: files!.serverPath, ...findSpeech()!, socketPath: join(dir, 'llama-s.sock') })
    try {
      const [stretch] = await Array.fromAsync(soundWindows(defaultAudio(), join(import.meta.dir, '..', '..', 'test-fixtures', 'sample-speech.m4a'), 0, undefined, SPEECH_SECONDS, SPEECH_SECONDS))
      expect((await transcriber.transcribe(stretch!.data)).toLowerCase()).toContain('caught in the rain on her way')
    } finally {
      await transcriber.stop()
    }
  }, 120_000)

  // A film as the indexer reads it: the page it shows first is nearer printed text than the plain blue that follows.
  test.skipIf(!findEncoders() || !decodes)('the frames of a film are embedded by what they show', async () => {
    await embedder.setEncoders(findEncoders())
    const frames = await Array.fromAsync(videoFrames(defaultVideo(), join(fixtures, 'sample-film.mp4'), 0))
    expect(frames.map((f) => f.start)).toEqual([0, 10])
    const [page, blue] = await embedder.embedPictures!(frames.map((f) => f.data))
    const text = await embedder.embedQuery('a page of printed text')
    expect(dot(text, page!)).toBeGreaterThan(dot(text, blue!))
    await embedder.setEncoders(null)
  }, 120_000)

  // The daemon keeps three servers at once: documents with the encoders, queries, and speech, each on its own socket.
  test.skipIf(!findEncoders() || !findSpeech() || !decodes)('the three servers run side by side', async () => {
    await embedder.setEncoders(findEncoders())
    const queries = createEmbedder({ ...files!, socketPath: join(dir, 'llama-q.sock'), parallel: 1, concurrency: 1 })
    const transcriber = createTranscriber({ serverPath: files!.serverPath, ...findSpeech()!, socketPath: join(dir, 'llama-s.sock') })
    try {
      const speech = join(fixtures, 'sample-speech.m4a')
      const [[stretch], [window]] = await Promise.all([
        Array.fromAsync(soundWindows(defaultAudio(), speech, 0, undefined, SPEECH_SECONDS, SPEECH_SECONDS)),
        Array.fromAsync(soundWindows(defaultAudio(), speech, 0)),
      ])
      const [said, query, words] = await Promise.all([
        embedder.embedSounds!([window!.data]).then(([v]) => v!),
        queries.embedQuery('caught in the rain on her way'),
        transcriber.transcribe(stretch!.data),
      ])
      expect(said.length).toBe(768)
      expect(query.length).toBe(768)
      expect(words.toLowerCase()).toContain('rain')
    } finally {
      await Promise.all([queries.stop(), transcriber.stop(), embedder.setEncoders(null)])
    }
  }, 240_000)

  test('long inputs are cut to fit instead of failing the batch', async () => {
    const long = 'The assembly at Meryton was crowded. '.repeat(600)
    const [v] = await embedder.embedDocuments([{ text: long }])
    expect(v!.length).toBe(768)
  }, 120_000)

  // Windows has no lsof, nor have some Linux images.
  test.skipIf(!Bun.which('lsof'))('the server listens only on its Unix socket and rejects requests without the per-launch API key', async () => {
    // The server running now: the tests before this one restarted it.
    const pid = logs.map((l) => /^trove-server-pid (\d+)$/.exec(l)?.[1]).filter(Boolean).at(-1)
    expect(pid).toBeTruthy()
    // No TCP or UDP socket at all.
    const lsof = Bun.spawnSync(['lsof', '-a', '-p', pid!, '-i', '-Fn', '-P'])
    expect(lsof.stdout.toString().trim()).toBe('')
    const res = await fetch('http://localhost/v1/embeddings', {
      unix: socketPath,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: ['hello'] }),
    })
    expect(res.status).toBe(401)
  })

  test('a server that cannot start is reported as unavailable, not as a bad input', async () => {
    const broken = createEmbedder({ ...files!, modelPath: join(dir, 'missing.gguf'), socketPath: join(dir, 'b.sock'), startTimeoutMs: 20_000 })
    try {
      const began = performance.now()
      await expect(broken.embedDocuments([{ text: 'x' }])).rejects.toBeInstanceOf(EmbedderUnavailableError)
      // Its exit is seen at once, not after the time it was given to start.
      expect(performance.now() - began).toBeLessThan(10_000)
    } finally {
      await broken.stop()
    }
  }, 60_000)

  test('stop kills the server and the next call restarts it', async () => {
    await embedder.stop()
    expect(embedder.ready).toBe(false)
    expect(existsSync(socketPath)).toBe(false)
    await embedder.stop()
    const v = await embedder.embedQuery('restart')
    expect(v.length).toBe(768)
  }, 120_000)

  // A picture as the indexer reads it. The drawing of a sailboat was at 0.77 to these words on a Mac, through its helper
  // and through ffmpeg alike, against the floor of 0.68; the page of text was at 0.56.
  test.skipIf(!findEncoders() || !decodes)('a picture is found by what it shows', async () => {
    await embedder.setEncoders(findEncoders())
    const pictures = defaultPictures()
    const read = (name: string) => pictures.read(join(fixtures, name), { text: false }).then((p) => p.image)
    const [boat, page] = await embedder.embedPictures!(await Promise.all([read('sample-photo.jpg'), read('sample-picture.jpg')]))
    const query = await embedder.embedQuery('a sailboat at sunset')
    expect(dot(query, boat!)).toBeGreaterThan(0.74)
    expect(dot(query, page!)).toBeLessThan(0.68)
    await embedder.setEncoders(null)
  }, 120_000)
})
