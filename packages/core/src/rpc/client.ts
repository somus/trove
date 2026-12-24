import { createConnection, type Socket } from 'node:net'
import type { Engine, EngineEvent } from '../types.ts'
import { ErrorCode, MAX_RESPONSE_BYTES, RpcError, assertSocketPath, decode, encode, isObject, lineReader } from './protocol.ts'

export interface ConnectOptions {
  /** Per-request timeout. Default 30 s. */
  timeoutMs?: number
  /**
   * Keep reconnecting with backoff (100 ms doubling to 5 s) after the
   * connection drops, and resubscribe on reconnect. Requests made while
   * disconnected wait for the connection until their timeout. For long-lived
   * clients (desktop app, MCP server, status --watch). Default false: a lost
   * connection fails pending and later requests.
   */
  reconnect?: boolean
  /** Called when a reconnect attempt finds no daemon listening, so the owner can start one. */
  onDown?: () => void
}

export type EngineClient = Engine & {
  /** Stops reconnecting and closes the socket; pending requests fail. */
  close(): void
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** Set while the request waits for a connection. */
  line?: string
}

function open(socketFile: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(socketFile)
    sock.once('connect', () => {
      sock.removeListener('error', reject)
      resolve(sock)
    })
    sock.once('error', reject)
  })
}

/**
 * Connects to a daemon and returns an Engine whose calls go over the socket.
 * The first connection must succeed (rejects with the socket error, e.g.
 * ENOENT or ECONNREFUSED, when no daemon is running).
 */
export async function connectEngine(socketFile: string, opts: ConnectOptions = {}): Promise<EngineClient> {
  assertSocketPath(socketFile)
  const timeoutMs = opts.timeoutMs ?? 30_000
  const pending = new Map<number, Pending>()
  const listeners = new Set<(e: EngineEvent) => void>()
  let sock: Socket | null = null
  let closed = false
  let nextId = 1
  let backoff = 100
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const settle = (msg: Record<string, unknown>) => {
    const p = typeof msg.id === 'number' ? pending.get(msg.id) : undefined
    if (!p) return
    pending.delete(msg.id as number)
    clearTimeout(p.timer)
    if (isObject(msg.error)) {
      const code = typeof msg.error.code === 'number' ? msg.error.code : ErrorCode.engine
      p.reject(new RpcError(String(msg.error.message ?? 'unknown error'), code))
    } else p.resolve(msg.result)
  }

  const onLine = (line: string) => {
    let msg: unknown
    try {
      msg = decode(line)
    } catch {
      return
    }
    if (!isObject(msg)) return
    if (msg.method === 'event') {
      for (const l of listeners) l(msg.params as EngineEvent)
      return
    }
    settle(msg)
  }

  const attach = (s: Socket) => {
    sock = s
    // An oversized response is dropped; its request then times out.
    s.on('data', lineReader(MAX_RESPONSE_BYTES, onLine, () => {}))
    s.on('error', () => s.destroy())
    s.on('close', () => {
      if (sock !== s) return
      sock = null
      for (const [id, p] of pending) {
        if (p.line !== undefined) continue
        pending.delete(id)
        clearTimeout(p.timer)
        p.reject(new Error('connection to the trove daemon was lost'))
      }
      if (!closed && opts.reconnect) scheduleReconnect()
    })
  }

  const scheduleReconnect = () => {
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      open(socketFile).then(
        (s) => {
          if (closed) return s.destroy()
          backoff = 100
          attach(s)
          for (const p of pending.values()) {
            if (p.line === undefined) continue
            s.write(p.line)
            delete p.line
          }
          if (listeners.size > 0) call('subscribe').catch(() => {})
        },
        (err) => {
          const code = (err as NodeJS.ErrnoException).code
          if (!closed && (code === 'ENOENT' || code === 'ECONNREFUSED')) opts.onDown?.()
          backoff = Math.min(backoff * 2, 5000)
          if (!closed) scheduleReconnect()
        },
      )
    }, backoff)
  }

  const call = <T>(method: string, params?: object, wait = timeoutMs): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(new Error('trove client is closed'))
      if (!sock && !opts.reconnect) return reject(new Error('not connected to the trove daemon'))
      const id = nextId++
      const line = encode({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
      // wait 0: no limit.
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`trove daemon did not answer ${method} within ${wait} ms`))
      }, wait || 2 ** 31 - 1)
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      if (sock) sock.write(line)
      else pending.get(id)!.line = line
    })

  attach(await open(socketFile))

  return {
    search: (input) => call('search', input),
    status: () => call('status'),
    addFolder: (input) => call('addFolder', input),
    removeSource: (input) => call('removeSource', input),
    rescanSource: (input) => call('rescanSource', input),
    accountKinds: () => call('accountKinds'),
    addAccount: (input) => call('addAccount', input),
    getAccount: (input) => call('getAccount', input),
    updateAccount: (input) => call('updateAccount', input),
    getAccountFile: (input) => call('getAccountFile', input, 0),
    listContexts: () => call('listContexts'),
    saveContext: (input) => call('saveContext', input),
    removeContext: (input) => call('removeContext', input),
    setPaused: (input) => call('setPaused', input),
    getIndexing: () => call('getIndexing'),
    setIndexing: (input) => call('setIndexing', input),
    getMcp: () => call('getMcp'),
    setMcp: (input) => call('setMcp', input),
    setSourceIgnore: (input) => call('setSourceIgnore', input),
    setSourceReadAnyway: (input) => call('setSourceReadAnyway', input),
    listSkipped: (input) => call('listSkipped', input),
    listFailed: (input) => call('listFailed', input),
    recordOpen: (input) => call('recordOpen', input),
    recentOpens: (input) => call('recentOpens', input),
    recentSearches: (input) => call('recentSearches', input),
    history: (input) => call('history', input),
    given: (input) => call('given', input),
    recordGiven: (input) => call('recordGiven', input),
    updates: (input) => call('updates', input),
    getItemText: (input) => call('getItemText', input),
    getMessage: (input) => call('getMessage', input),
    thumbnail: (input) => call('thumbnail', input),
    p2pStatus: () => call('p2pStatus'),
    peerInvite: () => call('peerInvite'),
    // It waits for a person on the other device.
    peerJoin: (input) => call('peerJoin', input, 0),
    peerJoinCancel: () => call('peerJoinCancel'),
    peerAnswer: (input) => call('peerAnswer', input),
    removePeer: (input) => call('removePeer', input),
    peerRecovery: () => call('peerRecovery'),
    leaveGroup: () => call('leaveGroup'),
    setPeerAddress: (input) => call('setPeerAddress', input),
    setShared: (input) => call('setShared', input),
    getRemoteText: (input) => call('getRemoteText', input),
    // A large file over a slow link takes as long as it takes.
    getRemoteFile: (input) => call('getRemoteFile', input, 0),
    getRemoteMessage: (input) => call('getRemoteMessage', input),
    cancelRemoteFile: (input) => call('cancelRemoteFile', input),
    setKeepText: (input) => call('setKeepText', input),
    warm: () => call('warm'),
    shutdown: () => call('shutdown'),
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1 && sock) call('subscribe').catch(() => {})
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0 || !sock) return
        call('unsubscribe').catch(() => {})
      }
    },
    close() {
      if (closed) return
      closed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      for (const p of pending.values()) {
        clearTimeout(p.timer)
        p.reject(new Error('trove client is closed'))
      }
      pending.clear()
      sock?.destroy()
      sock = null
    },
  }
}
