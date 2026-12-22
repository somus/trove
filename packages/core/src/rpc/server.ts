import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { dirname } from 'node:path'
import type { Engine } from '../types.ts'
import { ENGINE_METHODS, ErrorCode, type Id, MAX_REQUEST_BYTES, assertSocketPath, decode, encode, isEngineMethod, isObject, lineReader } from './protocol.ts'

/** A client that stops reading gets disconnected once this much output is queued for it. */
const MAX_QUEUED_BYTES = 32 * 1024 * 1024

export class DaemonRunningError extends Error {
  constructor(socketFile: string) {
    super(`another trove daemon is already running on ${socketFile}`)
    this.name = 'DaemonRunningError'
  }
}

export interface ServeOptions {
  /** Called after a client's `shutdown` request has been answered. The daemon should close the server and exit. */
  onShutdown?: () => void
  /** Called with a request the engine refused or failed, for the log: the client is the only other one told. */
  onFailure?: (method: string, message: string) => void
}

/** Resolves when nothing answers on the socket path (and removes a stale file); throws if a daemon does. */
async function claimSocket(socketFile: string): Promise<void> {
  let isSocket: boolean
  try {
    isSocket = lstatSync(socketFile).isSocket()
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return
    // Windows refuses to describe a socket file at all, which a regular file never gets.
    if (process.platform === 'win32' && code === 'EACCES') isSocket = true
    else throw err
  }
  if (!isSocket) throw new Error(`${socketFile} exists and is not a socket; refusing to replace it`)
  const live = await new Promise<boolean>((resolve) => {
    const probe = createConnection(socketFile)
    probe.once('connect', () => {
      probe.destroy()
      resolve(true)
    })
    probe.once('error', () => resolve(false))
  })
  if (live) throw new DaemonRunningError(socketFile)
  unlinkSync(socketFile)
}

/**
 * Serves an Engine on a Unix socket. Refuses to start when another daemon
 * answers on the path, replaces a stale socket file, and restricts the socket
 * to the owner (mode 0600 inside a 0700 directory).
 *
 * The engine may be one still being made: the socket is the daemon's claim to the data directory, so a daemon takes
 * it before it opens the database, and requests wait for the engine. Of two daemons started at the same instant the
 * second is refused here, before it has touched the index. Over a stale socket file (a daemon that was killed) the
 * two can still race; the loser gets EADDRINUSE or is orphaned, which ensureDaemon's single spawn avoids.
 */
export async function serveEngine(made: Engine | Promise<Engine>, socketFile: string, opts: ServeOptions = {}): Promise<{ close(): Promise<void> }> {
  const ready = Promise.resolve(made)
  // A daemon whose engine could not be made says so in its log and exits; here each waiting request is told.
  ready.catch(() => {})
  // Once it is made, a request is taken up at once, in the order it came.
  let got: Engine | null = made instanceof Promise ? null : made
  void ready.then((e) => (got = e), () => {})
  assertSocketPath(socketFile)
  mkdirSync(dirname(socketFile), { recursive: true, mode: 0o700 })
  await claimSocket(socketFile)

  const connections = new Set<Socket>()
  let connected = 0
  const server = createServer((sock) => {
    connections.add(sock)
    let unsubscribe: (() => void) | null = null
    // A window says on its connection whether it is on screen, and a window that closes ends that connection
    // without a word: the toolkit exits the process as the window goes. So what it said is kept by connection, and
    // taken back when the connection closes.
    const window = `connection ${++connected}`
    let saidShown = false

    const send = (msg: unknown) => {
      if (sock.destroyed) return
      sock.write(encode(msg))
      if (sock.writableLength > MAX_QUEUED_BYTES) sock.destroy()
    }
    const reply = (id: Id | null, result: unknown) => send({ jsonrpc: '2.0', id, result: result ?? null })
    const fail = (id: Id | null, code: number, message: string) => send({ jsonrpc: '2.0', id, error: { code, message } })

    const handle = async (line: string) => {
      let msg: unknown
      try {
        msg = decode(line)
      } catch {
        return fail(null, ErrorCode.parse, 'parse error: invalid JSON')
      }
      const id = isObject(msg) && (typeof msg.id === 'number' || typeof msg.id === 'string') ? msg.id : null
      if (!isObject(msg) || msg.jsonrpc !== '2.0' || id === null || typeof msg.method !== 'string') {
        return fail(id, ErrorCode.invalidRequest, 'invalid request: expected {jsonrpc:"2.0", id, method, params?}')
      }
      const { method, params } = msg
      let engine: Engine
      try {
        engine = got ?? (await ready)
      } catch (err) {
        return fail(id, ErrorCode.engine, `the trove daemon did not start: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (method === 'subscribe') {
        unsubscribe ??= engine.subscribe((event) => send({ jsonrpc: '2.0', method: 'event', params: event }))
        return reply(id, null)
      }
      if (method === 'unsubscribe') {
        unsubscribe?.()
        unsubscribe = null
        return reply(id, null)
      }
      if (!isEngineMethod(method)) return fail(id, ErrorCode.methodNotFound, `unknown method: ${method.slice(0, 100)}`)
      const takesInput = ENGINE_METHODS[method].input
      if (takesInput ? !isObject(params) : params !== undefined && !isObject(params)) {
        return fail(id, ErrorCode.invalidParams, `${method}: params must be an object`)
      }
      let input = takesInput ? params : undefined
      if (method === 'updates' && isObject(params) && typeof params.panel === 'boolean') {
        input = { ...params, window }
        saidShown = params.panel
      }
      try {
        const fn = engine[method] as (input?: unknown) => Promise<unknown>
        const result = await fn.call(engine, input)
        reply(id, result)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        opts.onFailure?.(method, message)
        return fail(id, ErrorCode.engine, message)
      }
      if (method === 'shutdown') setImmediate(() => opts.onShutdown?.())
    }

    const read = lineReader(MAX_REQUEST_BYTES, (line) => void handle(line), () =>
      fail(null, ErrorCode.invalidRequest, `request larger than ${MAX_REQUEST_BYTES} bytes`),
    )
    sock.on('data', read)
    // Resets and broken pipes only end this connection.
    sock.on('error', () => sock.destroy())
    sock.on('close', () => {
      unsubscribe?.()
      unsubscribe = null
      connections.delete(sock)
      if (saidShown && got) void got.updates({ panel: false, window }).catch(() => {})
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => // Bun says "Failed to listen" with no code when another process took the path between the check and here.
      reject(err.code === 'EADDRINUSE' || /^Failed to listen/.test(err.message) ? new DaemonRunningError(socketFile) : err))
    server.listen(socketFile, () => resolve())
  })
  chmodSync(socketFile, 0o600)

  let closing: Promise<void> | null = null
  return {
    close() {
      closing ??= new Promise<void>((resolve) => {
        server.close(() => resolve())
        // end() flushes queued replies (such as the answer to `shutdown`) before closing.
        for (const sock of connections) {
          sock.end()
          setTimeout(() => sock.destroy(), 500).unref()
        }
      }).then(() => {
        try {
          unlinkSync(socketFile)
        } catch {
          // Already gone.
        }
      })
      return closing
    },
  }
}
