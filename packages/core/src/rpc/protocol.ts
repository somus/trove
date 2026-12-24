// Newline-delimited JSON-RPC 2.0 between the core daemon and its clients.
//
// One JSON object per line. Requests carry `id`, `method` and an optional
// `params` object (an Engine method's single input). The daemon pushes
// `{"jsonrpc":"2.0","method":"event","params":EngineEvent}` to connections
// that sent a `subscribe` request, until they send `unsubscribe`.
//
// Binary values: every Uint8Array (and Buffer) is sent as {"$bytes":"<base64>"}
// and decoded back to a Uint8Array, so Item.contentHash survives the trip.

import type { Engine } from '../types.ts'

/** Engine methods callable over RPC and whether they take an input object. `subscribe` is special-cased. */
export const ENGINE_METHODS: Record<Exclude<keyof Engine, 'subscribe'>, { input: boolean }> = {
  search: { input: true },
  status: { input: false },
  addFolder: { input: true },
  removeSource: { input: true },
  rescanSource: { input: true },
  accountKinds: { input: false },
  addAccount: { input: true },
  getAccount: { input: true },
  updateAccount: { input: true },
  getAccountFile: { input: true },
  listContexts: { input: false },
  saveContext: { input: true },
  removeContext: { input: true },
  setPaused: { input: true },
  getIndexing: { input: false },
  setIndexing: { input: true },
  getMcp: { input: false },
  setMcp: { input: true },
  setSourceIgnore: { input: true },
  setSourceReadAnyway: { input: true },
  listSkipped: { input: true },
  listFailed: { input: true },
  recordOpen: { input: true },
  recentOpens: { input: true },
  recentSearches: { input: true },
  history: { input: true },
  given: { input: true },
  recordGiven: { input: true },
  updates: { input: true },
  getItemText: { input: true },
  getMessage: { input: true },
  thumbnail: { input: true },
  p2pStatus: { input: false },
  peerInvite: { input: false },
  peerJoin: { input: true },
  peerJoinCancel: { input: false },
  peerAnswer: { input: true },
  removePeer: { input: true },
  peerRecovery: { input: false },
  leaveGroup: { input: false },
  setPeerAddress: { input: true },
  setShared: { input: true },
  getRemoteText: { input: true },
  getRemoteFile: { input: true },
  getRemoteMessage: { input: true },
  cancelRemoteFile: { input: true },
  setKeepText: { input: true },
  warm: { input: false },
  shutdown: { input: false },
}
export type EngineMethod = keyof typeof ENGINE_METHODS

export function isEngineMethod(name: string): name is EngineMethod {
  return Object.hasOwn(ENGINE_METHODS, name)
}

export const ErrorCode = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  /** The engine method threw; message carries its error message. */
  engine: -32000,
} as const

/** Largest request line the daemon accepts. */
export const MAX_REQUEST_BYTES = 1024 * 1024
/** Largest response or event line a client accepts (getItemText can be large). */
export const MAX_RESPONSE_BYTES = 64 * 1024 * 1024

export type Id = number | string

export interface RpcErrorBody {
  code: number
  message: string
}

/** An error reported by the other side of the connection. */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

export function encode(msg: unknown): string {
  return `${JSON.stringify(msg, function (this: Record<string, unknown>, key, value) {
    // Read the raw property: Buffer.toJSON has already run on `value`.
    const raw = this[key]
    return raw instanceof Uint8Array ? { $bytes: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') } : value
  })}\n`
}

export function decode(line: string): unknown {
  return JSON.parse(line, (_key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value)
      if (keys.length === 1 && keys[0] === '$bytes' && typeof value.$bytes === 'string') {
        return new Uint8Array(Buffer.from(value.$bytes, 'base64'))
      }
    }
    return value
  })
}

/** macOS limits a Unix socket path (sun_path) to 104 bytes including the terminating NUL. */
const MAX_SOCKET_PATH_BYTES = 103

/** Throws a readable error instead of the EINVAL that connect() and listen() give for a long path. */
export function assertSocketPath(socketFile: string): void {
  const n = Buffer.byteLength(socketFile)
  if (n > MAX_SOCKET_PATH_BYTES) {
    throw new Error(`socket path is ${n} bytes, longer than the ${MAX_SOCKET_PATH_BYTES} macOS allows: ${socketFile} (use a shorter TROVE_DATA_DIR)`)
  }
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * Splits a byte stream into lines. A line longer than maxBytes is dropped up
 * to its newline and reported once through onOversize; the stream continues.
 */
export function lineReader(maxBytes: number, onLine: (line: string) => void, onOversize: () => void): (chunk: Uint8Array) => void {
  let parts: Buffer[] = []
  let size = 0
  let discarding = false
  return (data) => {
    const chunk = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    let start = 0
    while (start <= chunk.length) {
      const nl = chunk.indexOf(10, start)
      const end = nl === -1 ? chunk.length : nl
      if (!discarding && end > start) {
        if (size + (end - start) > maxBytes) {
          discarding = true
          parts = []
          size = 0
          onOversize()
        } else {
          parts.push(Buffer.from(chunk.subarray(start, end)))
          size += end - start
        }
      }
      if (nl === -1) return
      if (!discarding) {
        const line = Buffer.concat(parts).toString('utf8')
        parts = []
        size = 0
        if (line.trim()) onLine(line)
      }
      discarding = false
      start = nl + 1
    }
  }
}
