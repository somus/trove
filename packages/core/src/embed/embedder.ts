// EmbeddingGemma 2 over a supervised llama-server child (server.ts).
import type { EmbedDocumentInput, Embedder } from '../types.ts'
import { EMBEDDING_DIM } from '../types.ts'
import { createLlamaServer, HttpError } from './server.ts'

export interface EmbedderOptions {
  serverPath: string
  modelPath: string
  /** The picture and sound encoders of the model. With them the server also embeds pictures, and holds about 700 MB more. */
  mmprojPath?: string
  /** Identifies model + revision + runtime; see MODEL_ID in model.ts. */
  modelId: string
  /**
   * Unix socket the server listens on; must end in `.sock` (llama-server's rule) and fit macOS's 103-byte limit. Put it
   * in a directory only this user can enter, such as the data directory.
   */
  socketPath: string
  /** Server slots (-np). 2 lets a query slip in beside an indexing batch. */
  parallel?: number
  /** Max tokens of one input, prompt and specials included; longer inputs are cut on token boundaries. */
  maxTokens?: number
  /** Physical batch in tokens (-b and -ub), >= maxTokens: a non-causal model must see a whole input in one pass. */
  ubatch?: number
  /** Texts per HTTP request. */
  batchSize?: number
  /** Requests in flight at once. */
  concurrency?: number
  /** 0 disables idle shutdown. */
  idleMs?: number
  startTimeoutMs?: number
  /** One HTTP request; a server that does not answer in time is restarted. */
  requestTimeoutMs?: number
  gpuLayers?: number
  onLog?: (line: string) => void
}

export interface ManagedEmbedder extends Embedder {
  /** Starts the server now instead of on the first call. */
  start(): Promise<void>
  /** True while the server is up and healthy. */
  readonly ready: boolean
  /** Runs the server with these encoders, or with none (null), from its next start. A running server is stopped. */
  setEncoders(mmprojPath: string | null): Promise<void>
}

// Model card prompts (https://huggingface.co/google/embeddinggemma-2), the same strings DigUp uses.
const queryPrompt = (q: string) => `task: search result | query: ${q}`
const documentPrompt = (d: EmbedDocumentInput) => `title: ${d.title?.trim() || 'none'} | text: ${d.text}`

export { EmbedderUnavailableError, isEmbedderUnavailable } from './server.ts'

export function createEmbedder(options: EmbedderOptions): ManagedEmbedder {
  const o = {
    parallel: 2,
    maxTokens: 1024,
    ubatch: 2048,
    batchSize: 32,
    concurrency: 2,
    idleMs: 300_000,
    startTimeoutMs: 60_000,
    requestTimeoutMs: 120_000,
    gpuLayers: 99,
    ...options,
  }
  let mmprojPath = options.mmprojPath ?? null
  const ubatch = Math.max(o.ubatch, o.maxTokens)
  const server = createLlamaServer({
    socketPath: o.socketPath,
    idleMs: o.idleMs,
    startTimeoutMs: o.startTimeoutMs,
    requestTimeoutMs: o.requestTimeoutMs,
    ...(o.onLog ? { onLog: o.onLog } : {}),
    // -c is the total KV size; each slot gets c / np. The prompt cache that grows the speech server (transcriber.ts) is
    // not filled by embeddings: over 4,800 documents, 300 queries and 120 pictures and sounds this server stayed at
    // 1.0 to 1.2 GB (macOS), so it keeps the default.
    args: () => [
      o.serverPath, '-m', o.modelPath,
      ...(mmprojPath ? ['--mmproj', mmprojPath] : []),
      '--embedding', '--pooling', 'mean',
      '-np', String(o.parallel), '-c', String(o.maxTokens * o.parallel),
      '-b', String(ubatch), '-ub', String(ubatch),
      '-ngl', String(o.gpuLayers),
    ],
  })
  const { post, withRestart } = server

  // Inputs past maxTokens are cut on token boundaries (the server rejects the whole request otherwise). Almost every
  // token is at least one character, so only texts longer than maxTokens - 2 UTF-16 units are tokenized; `all`
  // tokenizes everything (the retry after a "too large" error).
  async function fit(inputs: string[], all = false): Promise<string[]> {
    const limit = o.maxTokens - 2
    return Promise.all(
      inputs.map(async (s) => {
        if (!all && s.length <= limit) return s
        const tokens = (await post('/tokenize', { content: s, add_special: false })).tokens as number[]
        if (tokens.length <= limit) return s
        return (await post('/detokenize', { tokens: tokens.slice(0, limit) })).content as string
      }),
    )
  }

  async function request(inputs: unknown[]): Promise<Float32Array[]> {
    const r = await post('/v1/embeddings', { input: inputs, encoding_format: 'base64' })
    const out = new Array<Float32Array>(inputs.length)
    for (const d of r.data as { index: number; embedding: string }[]) {
      const bytes = Buffer.from(d.embedding, 'base64')
      const v = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
      if (v.length !== EMBEDDING_DIM) throw new Error(`expected ${EMBEDDING_DIM} dims, got ${v.length}`)
      out[d.index] = l2normalize(v)
    }
    return out
  }

  /** One request for each picture or sound: the server takes it as a message with one part, the file in base64. */
  async function embedMedia(files: Uint8Array[], part: (base64: string) => unknown): Promise<Float32Array[]> {
    if (!mmprojPath) throw new Error('this server was started without the picture and sound encoders')
    return server.busy(async () => {
      const out: Float32Array[] = []
      for (const f of files) {
        const input = { content: [part(Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64'))] }
        out.push((await withRestart(() => request([input])))[0]!)
      }
      return out
    })
  }
  const embedPictures = (images: Uint8Array[]) => embedMedia(images, (b) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b}` } }))
  const embedSounds = (wavs: Uint8Array[]) => embedMedia(wavs, (b) => ({ type: 'input_audio', input_audio: { data: b, format: 'wav' } }))

  /** Embeds already-prompted inputs. Vectors are L2-normalised float32, in input order. */
  async function embedRaw(inputs: string[]): Promise<Float32Array[]> {
    if (inputs.length === 0) return []
    return server.busy(async () => {
      const out = new Array<Float32Array>(inputs.length)
      const starts: number[] = []
      for (let i = 0; i < inputs.length; i += o.batchSize) starts.push(i)
      let next = 0
      const worker = async () => {
        while (next < starts.length) {
          const start = starts[next++]!
          const slice = inputs.slice(start, start + o.batchSize)
          const vecs = await withRestart(async () => {
            try {
              return await request(await fit(slice))
            } catch (e) {
              // A text that beat the character heuristic (one input too long fails the whole request).
              if (!(e instanceof HttpError && /too large/.test(e.message))) throw e
              return request(await fit(slice, true))
            }
          })
          vecs.forEach((v, j) => (out[start + j] = v))
        }
      }
      await Promise.all(Array.from({ length: Math.min(o.concurrency, starts.length) }, worker))
      return out
    })
  }

  return {
    modelId: o.modelId,
    get ready() {
      return server.ready
    },
    start: server.start,
    stop: server.stop,
    async embedQuery(text) {
      return (await embedRaw([queryPrompt(text)]))[0]!
    },
    embedDocuments(inputs) {
      return embedRaw(inputs.map(documentPrompt))
    },
    embedPictures,
    embedSounds,
    async setEncoders(path) {
      if (path === mmprojPath) return
      mmprojPath = path
      await server.stop()
    },
  }
}

function l2normalize(v: Float32Array): Float32Array {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i]! * v[i]!
  const k = s > 0 ? 1 / Math.sqrt(s) : 0
  for (let i = 0; i < v.length; i++) v[i]! *= k
  return v
}
