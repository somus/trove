// Qwen3-ASR over a supervised llama-server child (server.ts): a stretch of sound in, the words said in it out.
import type { Transcriber } from '../types.ts'
import { createLlamaServer } from './server.ts'

export interface TranscriberOptions {
  serverPath: string
  modelPath: string
  /** The model's sound encoder. */
  mmprojPath: string
  /** As for the embedder: ends in `.sock`, in a directory only this user can enter. */
  socketPath: string
  /** The model holds about 2 GB, so it leaves sooner than the embedder does. 0 disables idle shutdown. */
  idleMs?: number
  startTimeoutMs?: number
  requestTimeoutMs?: number
  gpuLayers?: number
  onLog?: (line: string) => void
}

/**
 * Thirty seconds of fast speech are some 150 tokens in English and up to three times that in other writing. A reply
 * that fills this is the model repeating itself, which it can do on noise: it is dropped.
 */
const MAX_TOKENS = 600

export function createTranscriber(options: TranscriberOptions): Transcriber {
  const o = { idleMs: 60_000, startTimeoutMs: 60_000, requestTimeoutMs: 120_000, gpuLayers: 99, ...options }
  const server = createLlamaServer({
    socketPath: o.socketPath,
    idleMs: o.idleMs,
    startTimeoutMs: o.startTimeoutMs,
    requestTimeoutMs: o.requestTimeoutMs,
    ...(o.onLog ? { onLog: o.onLog } : {}),
    // Thirty seconds of sound are some 400 tokens. The chat template puts the language the model heard apart from the words.
    // Each stretch of sound is new, so the prompt cache only grows: over a 25 minute recording it took the server from
    // 1.9 GB to 4.2 GB (Linux); without it the server stayed at 1.9 GB and was no slower.
    args: () => [o.serverPath, '-m', o.modelPath, '--mmproj', o.mmprojPath, '-np', '1', '-c', '2048', '-ngl', String(o.gpuLayers), '--jinja', '--cache-ram', '0'],
  })
  return {
    transcribe: (wav) =>
      server.busy(async () => {
        const data = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength).toString('base64')
        const body = { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data, format: 'wav' } }] }], temperature: 0, max_tokens: MAX_TOKENS }
        const reply = await server.withRestart(() => server.post('/v1/chat/completions', body))
        const choice = reply.choices?.[0]
        return choice?.finish_reason === 'length' ? '' : String(choice?.message?.content ?? '').trim()
      }),
    stop: server.stop,
  }
}
