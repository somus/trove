// The embedding and speech models as the engine runs them: their files fetched in the background, a server for documents and one for queries.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createEmbedder, EmbedderUnavailableError, type ManagedEmbedder } from './embedder.ts'
import { downloadProgress, ENCODERS_FILE, ensureEncoders, ensureFfmpeg, ensureModel, ensureSpeech, ffmpegFile, ffmpegPath, findEncoders, findSpeech, MODEL_ID, type PinnedFile, SPEECH_FILES, type SpeechFiles } from './model.ts'
import { createTranscriber } from './transcriber.ts'
import { usesFfmpeg } from '../extract/audio.ts'
import type { Embedder, MediaStatus, Transcriber } from '../types.ts'

/** Wait between model download attempts after a failure (offline first run). */
const DOWNLOAD_RETRY_MS = 60_000
/** The query model server exits after this long without a search and restarts inside the next one (about a second). */
const QUERY_SERVER_IDLE_MS = 600_000

class Closed extends Error {
  constructor() {
    super('engine is shutting down')
  }
}

export const MEDIA_KINDS = ['pictures', 'audio', 'video', 'transcripts'] as const
export type MediaKind = (typeof MEDIA_KINDS)[number]

/**
 * The embedding model as the indexer and searcher see it. Model files are resolved (downloaded on first run) in
 * the background; until then and while the server first warms up, queries fail fast so search falls back to
 * keyword results, and document batches wait. With `hold`, nothing is fetched or started until `begin` is called:
 * a device with nothing to read and no group to search has no use for a model, and is not made to download one.
 * `onProgress` says when a download has got a percent further.
 */
export function backgroundEmbedder(dataDir: string, log: (line: string) => void, onReady: () => void, documents = true, onMedia: () => void = () => {}, hold = false, onProgress: () => void = () => {}) {
  const abort = new AbortController()
  const modelsDir = join(dataDir, 'models')
  /** The encoders the document server runs with; null while pictures and recordings are off or the file is not here yet. */
  let encoders: string | null = null
  let wanted = { pictures: false, audio: false, video: false, transcripts: false }
  /** The model that writes down what is said; null while that is off or its files are not here yet. */
  let speech: SpeechFiles | null = null
  let speechServer: Transcriber | null = null
  let ffmpegHere = false
  let fetching: Promise<void> | null = null
  /**
   * The files on their way for pictures, recordings and videos, and for writing down what is said. Each set is fixed
   * from its first file to its last, so the figure for it only grows.
   */
  let sharedFetch: ReturnType<typeof downloadProgress> | null = null
  let speechFetch: ReturnType<typeof downloadProgress> | null = null
  let fetchError: string | null = null
  let managed: ManagedEmbedder | null = null
  // Queries get a server of their own. Sharing one with indexing made a query wait behind whole batches: measured
  // 3.9 s median against 30 ms with a second process on the same GPU.
  let queries: ManagedEmbedder | null = null
  let queriesReady = false
  let queriesStarting: Promise<void> | null = null
  let ready = false
  let downloaded = false
  /** Why the model is not here yet, while its download keeps failing. */
  let downloadError: string | null = null
  let warming: Promise<void> | null = null

  const closed = new Promise<never>((_, reject) => abort.signal.addEventListener('abort', () => reject(new Closed())))
  closed.catch(() => {})
  const begun = Promise.withResolvers<void>()
  if (!hold) begun.resolve()

  /** The whole percent last logged of each file of the model. */
  const shown = new Map<string, number>()
  /** The files of the model that are on their way: the bytes here and the size of each. */
  const arriving = new Map<string, { received: number; total: number }>()
  const files = (async () => {
    await Promise.race([begun.promise, closed])
    for (;;) {
      try {
        return await ensureModel({
          modelsDir,
          signal: abort.signal,
          onProgress: (p) => {
            arriving.set(p.file, p)
            const percent = Math.floor((100 * p.received) / p.total)
            if (shown.get(p.file) === percent) return
            shown.set(p.file, percent)
            log(`downloading ${p.file}: ${percent}%`)
            onProgress()
          },
        })
      } catch (err) {
        if (abort.signal.aborted) throw new Closed()
        downloadError = (err as Error).message
        log(`model download failed, retrying in ${DOWNLOAD_RETRY_MS / 1000} s: ${downloadError}`)
        await Promise.race([Bun.sleep(DOWNLOAD_RETRY_MS), closed])
      }
    }
  })()
  files
    .then(() => {
      downloaded = true
      downloadError = null
    })
    .catch(() => {})

  function warm(): Promise<void> {
    warming ??= (async () => {
      const f = await Promise.race([files, closed])
      // The socket lives in the 0700 data directory: no TCP port, so no other user can reach the server.
      if (documents) managed ??= createEmbedder({ ...f, ...(encoders ? { mmprojPath: encoders } : {}), socketPath: join(dataDir, 'llama.sock'), onLog: (line) => log(`llama-server: ${line}`) })
      queries ??= createEmbedder({ ...f, socketPath: join(dataDir, 'llama-q.sock'), parallel: 1, concurrency: 1, idleMs: QUERY_SERVER_IDLE_MS })
      if (!queriesReady && !queriesStarting) {
        const q = queries
        // The first embed also arms the idle timer, so a server nobody searches with still exits.
        queriesStarting = q
          .start()
          .then(() => q.embedQuery('warm up'))
          .then(() => void (queriesReady = true))
          .catch((err) => log(`query embedder failed to start: ${(err as Error).message}`))
          .finally(() => (queriesStarting = null))
      }
      // The document server is not started here: it loads the model (some 400 MB) and most launches have nothing
      // to index. The first batch starts it, as the first batch after an idle stop does. A device that only
      // searches kept vectors has no documents to embed, and none at all.
      if (managed && !ready) {
        ready = true
        onReady()
      }
    })()
      .catch((err) => {
        if (!(err instanceof Closed)) log(`embedder failed to start: ${(err as Error).message}`)
      })
      .finally(() => (warming = null))
    return warming
  }
  void warm()

  /** Those of `files` not yet in the models directory: what a fetch of them downloads. */
  const missing = (files: Array<PinnedFile | null>) => files.filter((f): f is PinnedFile => f !== null && !existsSync(join(modelsDir, f.name)))
  /** The kinds of file that are read with the embedding model's own encoders. Transcripts are made from those that are. */
  const anyWanted = () => wanted.pictures || wanted.audio || wanted.video
  const ffmpegWanted = () => anyWanted() && usesFfmpeg() && !ffmpegHere
  /** What is said is written down from the recordings and videos that are read: with neither read, there is nothing to. */
  const transcribed = () => wanted.transcripts && (wanted.audio || wanted.video)
  const speechWanted = () => transcribed() && !speech
  /**
   * Says which of pictures and recordings are to be read. What they need is fetched first if it is not here: the
   * encoders for any of them, and an ffmpeg for what the system has no decoder for. `onMedia` says when something arrived.
   */
  async function setMedia(want: Record<MediaKind, boolean>): Promise<void> {
    wanted = { pictures: want.pictures, audio: want.audio, video: want.video, transcripts: want.transcripts }
    if (!wanted.transcripts) {
      speech = null
      await speechServer?.stop()
      speechServer = null
    } else speech ??= findSpeech({ modelsDir })
    if (!anyWanted()) {
      encoders = null
      await managed?.setEncoders(null)
    } else {
      ffmpegHere = existsSync(ffmpegPath(modelsDir))
      const here = encoders ?? findEncoders({ modelsDir })
      if (here && !encoders) {
        encoders = here
        await managed?.setEncoders(here)
      }
    }
    fetching ??= (async () => {
      try {
        await Promise.race([begun.promise, closed])
      } catch {
        return
      }
      while ((anyWanted() && (!encoders || ffmpegWanted())) || speechWanted()) {
        try {
          if (speechWanted() && !(anyWanted() && !encoders)) {
            // After the encoders, which the files it is made from are read with.
            speechFetch ??= downloadProgress(missing(SPEECH_FILES), (n) => (log(`downloading the model that writes down what is said: ${n}%`), onProgress()))
            const files = await ensureSpeech({ modelsDir, signal: abort.signal, onProgress: speechFetch.onProgress })
            speechFetch = null
            if (!transcribed()) continue
            speech = files
          } else {
            sharedFetch ??= downloadProgress(missing([...(encoders ? [] : [ENCODERS_FILE]), ...(ffmpegWanted() ? [ffmpegFile()] : [])]), (n) => (log(`downloading what reads pictures, recordings and videos: ${n}%`), onProgress()))
            if (!encoders) {
              const path = await ensureEncoders({ modelsDir, signal: abort.signal, onProgress: sharedFetch.onProgress })
              if (sharedFetch.received() >= sharedFetch.total) sharedFetch = null
              // Turned off again while it was on its way: the file stays for the next time.
              if (!anyWanted()) continue
              encoders = path
              await managed?.setEncoders(path)
            } else {
              await ensureFfmpeg({ modelsDir, signal: abort.signal, onProgress: sharedFetch.onProgress })
              sharedFetch = null
              ffmpegHere = true
            }
          }
          fetchError = null
          onMedia()
        } catch (err) {
          if (abort.signal.aborted) return
          fetchError = (err as Error).message
          log(`download for pictures, recordings, videos and transcripts failed, retrying in ${DOWNLOAD_RETRY_MS / 1000} s: ${fetchError}`)
          await Promise.race([Bun.sleep(DOWNLOAD_RETRY_MS), closed]).catch(() => {})
          if (abort.signal.aborted) return
        }
      }
    })().finally(() => (fetching = null))
  }
  const media = (kind: MediaKind): MediaStatus => {
    if (kind === 'transcripts' ? !transcribed() : !wanted[kind]) return { state: 'off' }
    const ffmpeg = ffmpegWanted()
    if (kind === 'transcripts' ? speech : encoders && !ffmpeg) return { state: 'ready' }
    const fetch = kind === 'transcripts' ? speechFetch : sharedFetch
    const files = kind === 'transcripts' ? missing(SPEECH_FILES) : missing([...(encoders ? [] : [ENCODERS_FILE]), ...(ffmpeg ? [ffmpegFile()] : [])])
    return {
      state: 'downloading',
      received: fetch?.received() ?? 0,
      total: fetch?.total ?? files.reduce((n, f) => n + f.size, 0),
      ...(fetchError ? { error: fetchError } : {}),
    }
  }
  const embedMedia = async (run: (m: ManagedEmbedder) => Promise<Float32Array[]>) => {
    if (!downloaded) throw new EmbedderUnavailableError('the embedding model is not downloaded yet')
    if (abort.signal.aborted) throw new Closed()
    if (!ready) await Promise.race([warm(), closed])
    if (!managed || !encoders) throw new EmbedderUnavailableError('the picture and sound encoders are not in place')
    return run(managed)
  }

  const embedder: Embedder = {
    modelId: MODEL_ID,
    async embedDocuments(inputs) {
      // The indexer pauses with a visible reason and retries; onReady wakes it once the model is in place.
      if (!downloaded) throw new EmbedderUnavailableError('the embedding model is not downloaded yet')
      if (abort.signal.aborted) throw new Closed()
      if (!ready) await Promise.race([warm(), closed])
      if (!managed) throw new EmbedderUnavailableError('the embedding server could not be set up')
      return managed.embedDocuments(inputs)
    },
    embedPictures: (images) => embedMedia((m) => m.embedPictures!(images)),
    embedSounds: (wavs) => embedMedia((m) => m.embedSounds!(wavs)),
    async embedQuery(text) {
      // Never make a query wait for a download or the first warm-up: keyword results come back meanwhile.
      // After an idle shutdown the server restarts inside this call (about a second).
      if (!queriesReady || !queries) {
        void warm()
        throw new Error('embedder is not ready yet')
      }
      return queries.embedQuery(text)
    },
    warm() {
      if (queriesReady && queries) queries.start().catch(() => {})
      else void warm()
    },
    async stop() {
      await Promise.all([managed?.stop(), queries?.stop(), speechServer?.stop()])
    },
  }
  // A third server, started by the first stretch of sound it is given: its socket is beside the others.
  const transcriber: Transcriber = {
    async transcribe(wav) {
      if (abort.signal.aborted) throw new Closed()
      if (!speech) throw new EmbedderUnavailableError('the speech model is not in place')
      const { serverPath } = await Promise.race([files, closed])
      speechServer ??= createTranscriber({ serverPath, ...speech, socketPath: join(dataDir, 'llama-s.sock'), onLog: (line) => log(`llama-server (speech): ${line}`) })
      return speechServer.transcribe(wav)
    },
    stop: async () => speechServer?.stop(),
  }
  /** Ends waits for the download or warm-up; call before stopping the indexer. */
  const close = () => abort.abort()
  const download = () => {
    if (downloaded || !arriving.size) return null
    let received = 0
    let total = 0
    for (const f of arriving.values()) {
      received += f.received
      total += f.total
    }
    return { received, total }
  }
  return { embedder, transcriber, ready: () => ready, error: () => downloadError, download, begin: () => begun.resolve(), close, setMedia, media }
}
