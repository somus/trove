// A supervised llama-server child, as the embedder and the transcriber each keep one.
//
// The server starts lazily on the first call, listens on a Unix domain socket inside the 0700 data directory (no TCP
// port, so no other user can reach it and no other process can take over its address) with a random per-launch API
// key, restarts after a crash, stops after `idleMs` without work, and dies with this process even on SIGKILL (see
// WRAPPER).
import type { Subprocess } from 'bun'
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'

export interface LlamaServerOptions {
  /** The server's command line, read at each start: the binary, the model and what it is run with. The socket is added here. */
  args: () => string[]
  /**
   * Unix socket the server listens on; must end in `.sock` (llama-server's rule) and fit macOS's 103-byte limit. Put it
   * in a directory only this user can enter, such as the data directory.
   */
  socketPath: string
  /** 0 disables idle shutdown. */
  idleMs: number
  startTimeoutMs: number
  /** One HTTP request; a server that does not answer in time is restarted. */
  requestTimeoutMs: number
  onLog?: (line: string) => void
}

export interface LlamaServer {
  /** One request to the running server. Call it inside `withRestart`. */
  post(path: string, body: unknown): Promise<any>
  /**
   * Starts the server if it is not up and runs `fn`, once more after a restart when the request got no answer (the
   * server died or hung); HTTP errors are the input's fault and are not retried. A second failure means the server
   * is unusable, not the input.
   */
  withRestart<T>(fn: () => Promise<T>): Promise<T>
  /** Runs `work` with the idle stop held off until it ends. */
  busy<T>(work: () => Promise<T>): Promise<T>
  /** Starts the server now instead of on the first call. */
  start(): Promise<void>
  /** Safe to call twice; the next call restarts it. */
  stop(): Promise<void>
  /** True while the server is up and healthy. */
  readonly ready: boolean
}

// Runs the server as a child of `sh`, which holds this process's stdin pipe. When the pipe closes (we exit, crash or
// are SIGKILLed) `cat` returns and the server is killed. The server's pid is announced on stderr.
const WRAPPER = [
  'exec 3<&0',
  '"$@" </dev/null 3<&- & c=$!',
  'echo "trove-server-pid $c" >&2',
  '{ cat <&3 >/dev/null; kill $c 2>/dev/null; } &',
  'trap "kill $c 2>/dev/null" TERM INT',
  'wait $c',
].join('\n')

// Windows needs no wrapper: Bun (through libuv) puts each child it starts in a job object that kills its members when
// this process ends in any way. A process that child starts escapes the job (it allows silent breakaway), so the
// server is started directly; started from a wrapper, it outlived trove.
const WINDOWS = process.platform === 'win32'

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(`llama-server ${status}: ${message}`)
  }
}

/** The request never got an HTTP answer (connection refused or reset, socket missing, timeout). */
class ConnectionError extends Error {}

/**
 * The model server cannot be used at all (it does not start, crashes in a loop, does not answer, or its model is
 * missing). No input is at fault: callers should wait and retry rather than mark documents as failed.
 */
export class EmbedderUnavailableError extends Error {
  override name = 'EmbedderUnavailableError'
}

/** True for EmbedderUnavailableError, also from another copy of this module or a test double that sets the name. */
export function isEmbedderUnavailable(err: unknown): boolean {
  return err instanceof Error && err.name === 'EmbedderUnavailableError'
}

export function createLlamaServer(o: LlamaServerOptions): LlamaServer {
  let proc: Subprocess<'pipe', 'pipe', 'pipe'> | null = null
  let state: 'stopped' | 'starting' | 'ready' | 'stopping' = 'stopped'
  let starting: Promise<void> | null = null
  let apiKey = ''
  let inFlight = 0
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let crashes: number[] = []
  let logTail: string[] = []

  process.once('exit', () => proc?.kill('SIGKILL'))

  async function post(path: string, body: unknown): Promise<any> {
    let res: Response
    try {
      res = await fetch(`http://localhost${path}`, {
        unix: o.socketPath,
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(o.requestTimeoutMs),
      })
    } catch (e) {
      throw new ConnectionError(`llama-server unreachable: ${(e as Error).message}`, { cause: e })
    }
    if (res.status === 503) throw new ConnectionError(`llama-server busy or loading (503)`)
    const json: any = await res.json()
    if (!res.ok) throw new HttpError(res.status, json?.error?.message ?? JSON.stringify(json))
    return json
  }

  async function withRestart<T>(fn: () => Promise<T>): Promise<T> {
    await ensureStarted()
    const server = proc
    try {
      return await fn()
    } catch (e) {
      if (!(e instanceof ConnectionError)) throw e
      // Another request may have restarted it already.
      if (proc === server) {
        o.onLog?.(`${e.message}; restarting llama-server`)
        await stop()
      }
      await ensureStarted()
      try {
        return await fn()
      } catch (e2) {
        if (e2 instanceof ConnectionError) throw new EmbedderUnavailableError(e2.message, { cause: e2 })
        throw e2
      }
    }
  }

  function ensureStarted(): Promise<void> {
    if (state === 'ready') return Promise.resolve()
    starting ??= spawn()
      .catch((e) => {
        throw e instanceof EmbedderUnavailableError ? e : new EmbedderUnavailableError((e as Error).message, { cause: e })
      })
      .finally(() => (starting = null))
    return starting
  }

  async function spawn(): Promise<void> {
    const now = Date.now()
    crashes = crashes.filter((t) => now - t < 60_000)
    if (crashes.length >= 3) throw new EmbedderUnavailableError(`llama-server crashed 3 times in a minute:\n${logTail.join('\n')}`)
    // A socket file left by a killed server would make the bind fail.
    rmSync(o.socketPath, { force: true })
    apiKey = randomBytes(24).toString('hex')
    // The key goes through the environment so `ps` does not show it.
    const args = [...o.args(), '--host', o.socketPath, '--no-webui', '--log-disable']
    state = 'starting'
    logTail = []
    const p = Bun.spawn(WINDOWS ? args : ['/bin/sh', '-c', WRAPPER, 'sh', ...args], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      windowsHide: true,
      env: { ...process.env, LLAMA_API_KEY: apiKey },
    })
    proc = p
    if (WINDOWS) o.onLog?.(`trove-server-pid ${p.pid}`)
    readLines(p.stdout)
    readLines(p.stderr)
    p.exited.then((code) => {
      if (proc !== p) return
      if (state !== 'stopping') {
        crashes.push(Date.now())
        o.onLog?.(`llama-server exited unexpectedly (code ${code})`)
      }
      proc = null
      state = 'stopped'
    })
    const deadline = performance.now() + o.startTimeoutMs
    while (performance.now() < deadline) {
      if (proc !== p) throw new EmbedderUnavailableError(`llama-server exited during start:\n${logTail.join('\n')}`)
      try {
        const res = await fetch('http://localhost/health', { unix: o.socketPath, signal: AbortSignal.timeout(5000) })
        if (res.ok) {
          state = 'ready'
          return
        }
      } catch {}
      await Bun.sleep(50)
    }
    p.kill('SIGKILL')
    throw new EmbedderUnavailableError(`llama-server not healthy after ${o.startTimeoutMs} ms:\n${logTail.join('\n')}`)
  }

  async function readLines(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder()
    let buf = ''
    for await (const chunk of stream) {
      buf += decoder.decode(chunk, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        logTail.push(line)
        if (logTail.length > 50) logTail.shift()
        o.onLog?.(line)
      }
    }
  }

  function armIdle() {
    clearIdle()
    if (inFlight > 0 || o.idleMs <= 0 || !proc) return
    idleTimer = setTimeout(() => inFlight === 0 && stop(), o.idleMs)
    idleTimer.unref?.()
  }

  function clearIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  async function stop(): Promise<void> {
    clearIdle()
    const p = proc
    if (!p) return
    state = 'stopping'
    if (WINDOWS) p.kill()
    else p.stdin.end() // the wrapper kills the server
    const killed = setTimeout(() => p.kill('SIGKILL'), 3000)
    await p.exited
    clearTimeout(killed)
    rmSync(o.socketPath, { force: true })
  }

  return {
    post,
    withRestart,
    async busy(work) {
      inFlight++
      clearIdle()
      try {
        return await work()
      } finally {
        inFlight--
        armIdle()
      }
    },
    get ready() {
      return state === 'ready'
    },
    // A server that is started and then never asked for anything still stops when idle.
    start: () => ensureStarted().then(armIdle),
    stop,
  }
}
