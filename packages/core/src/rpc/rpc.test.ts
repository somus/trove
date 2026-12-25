import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '../types.ts'
import { DaemonRunningError, RpcError, connectEngine, ensureDaemon, rotateLog, serveEngine } from './index.ts'
import { MAX_REQUEST_BYTES, decode, encode } from './protocol.ts'
import { createFakeEngine, type FakeEngine } from '../testing/fake-engine.ts'

let dir: string
let socketFile: string
const cleanups: Array<() => unknown> = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trove-rpc-'))
  socketFile = join(dir, 'core.sock')
})

afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
  rmSync(dir, { recursive: true, force: true })
})

async function serve(engine: FakeEngine = createFakeEngine(), opts: Parameters<typeof serveEngine>[2] = {}) {
  const server = await serveEngine(engine, socketFile, opts)
  cleanups.push(() => server.close())
  return { engine, server }
}

async function client(opts?: Parameters<typeof connectEngine>[1]) {
  const c = await connectEngine(socketFile, opts)
  cleanups.push(() => c.close())
  return c
}

/** A raw socket that collects decoded lines. */
async function raw() {
  const sock: Socket = createConnection(socketFile)
  await new Promise((r) => sock.once('connect', r))
  cleanups.push(() => sock.destroy())
  const lines: unknown[] = []
  let buf = ''
  sock.on('data', (d) => {
    buf += d.toString()
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(decode(buf.slice(0, i)))
      buf = buf.slice(i + 1)
    }
  })
  const next = async (n: number) => {
    for (let t = 0; t < 200 && lines.length < n; t++) await Bun.sleep(5)
    return lines.slice(0, n)
  }
  return { sock, lines, next }
}

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await Bun.sleep(10)
  }
}

describe('protocol encoding', () => {
  test('Uint8Array and Buffer round trip as bytes', () => {
    const msg = decode(encode({ a: new Uint8Array([1, 2, 255]), b: Buffer.from([9]), c: { $bytes: 1 } })) as Record<string, unknown>
    expect(msg.a).toEqual(new Uint8Array([1, 2, 255]))
    expect(msg.b).toBeInstanceOf(Uint8Array)
    expect(msg.c).toEqual({ $bytes: 1 })
  })
})

describe('serveEngine and connectEngine', () => {
  test('a socket path longer than macOS allows fails with a readable error', async () => {
    const long = join(tmpdir(), 'x'.repeat(120), 'core.sock')
    await expect(serveEngine(createFakeEngine(), long)).rejects.toThrow('longer than the 103 macOS allows')
    await expect(connectEngine(long)).rejects.toThrow('use a shorter TROVE_DATA_DIR')
  })

  test('every Engine method round trips', async () => {
    const { engine } = await serve()
    const c = await client()

    const res = await c.search({ query: 'budget pdfs in ngo', limit: 5, mode: 'keyword' })
    expect(res.hits.map((h) => h.itemId)).toEqual([200])
    expect(res.parsed.chips.map((ch) => ch.label)).toEqual(['PDF', 'In: NGO'])
    expect(res.keywordOnly).toBe(true)

    const status = await c.status()
    expect(status.sources).toHaveLength(3)
    expect(status.version).toBe('0.0.1-test')

    const added = await c.addSource({ plugin: 'folder', name: 'Projects', fields: { folder: '/Users/me/Projects', includeCode: true } })
    expect(added).toMatchObject({ id: 4, name: 'Projects', plugin: 'folder', config: { settings: { includeCode: true } } })
    expect(await c.removeSource({ id: 4 })).toBeNull()
    await c.rescanSource({ id: 1 })
    expect(await c.listContexts()).toEqual([{ id: 10, name: 'NGO', sourceIds: [2] }])
    expect(await c.saveContext({ name: 'Home', sourceIds: [1, 3] })).toEqual({ id: 11, name: 'Home', sourceIds: [1, 3] })
    await c.removeContext({ id: 11 })
    await c.setPaused({ paused: true })
    expect((await c.status()).indexing.paused).toBe(true)

    const text = await c.getItemText({ itemId: 100, maxChars: 10 })
    expect(text.text).toHaveLength(10)
    expect(text.truncated).toBe(true)
    // Binary contentHash survives.
    expect(text.item.contentHash).toBeInstanceOf(Uint8Array)
    expect(text.item.contentHash).toEqual(new Uint8Array([100, 0, 255, 128]))

    await c.shutdown()
    expect(engine.shutdownCalled).toBe(true)
    expect(engine.calls.map(([m]) => m)).toEqual([
      'search', 'status', 'addSource', 'removeSource', 'rescanSource', 'listContexts',
      'saveContext', 'removeContext', 'setPaused', 'status', 'getItemText', 'shutdown',
    ])
  })

  // Windows has no file modes: the pipe is the user's own.
  test.skipIf(process.platform === 'win32')('socket is owner-only', async () => {
    await serve()
    expect(statSync(socketFile).mode & 0o777).toBe(0o600)
  })

  test('engine errors propagate with their message, and the daemon is told of each for its log', async () => {
    const failures: string[] = []
    await serve(undefined, { onFailure: (method, message) => void failures.push(`${method}: ${message}`) })
    const c = await client()
    const err = await c.search({ query: 'boom' }).catch((e) => e)
    expect(err).toBeInstanceOf(RpcError)
    expect(err.message).toBe('search exploded: boom')
    expect(await c.removeSource({ id: 99 }).catch((e) => e.message)).toBe('no source with id 99')
    // The connection is still usable.
    expect((await c.status()).version).toBe('0.0.1-test')
    expect(failures).toEqual(['search: search exploded: boom', 'removeSource: no source with id 99'])
  })

  test('the socket is taken before the engine is made: a second daemon is refused, and requests wait for the engine', async () => {
    const made = Promise.withResolvers<FakeEngine>()
    const server = await serveEngine(made.promise, socketFile)
    cleanups.push(() => server.close())
    // One started at the same moment is turned away while the first has yet to open anything.
    const second = await serveEngine(createFakeEngine(), socketFile).catch((e) => e)
    expect(second.message).toContain('another trove daemon is already running')
    const c = await client()
    let answered = false
    const version = c.status().then((s) => ((answered = true), s.version))
    await Bun.sleep(50)
    expect(answered).toBe(false)
    made.resolve(createFakeEngine())
    expect(await version).toBe('0.0.1-test')
  })

  test('a request that waited for an engine that could not be made is told why', async () => {
    const made = Promise.withResolvers<FakeEngine>()
    const server = await serveEngine(made.promise, socketFile)
    cleanups.push(() => server.close())
    const c = await client()
    const asked = c.status().catch((e) => e.message)
    made.reject(new Error('the index is from a newer trove'))
    expect(await asked).toBe('the trove daemon did not start: the index is from a newer trove')
  })

  test('concurrent requests resolve to their own results', async () => {
    await serve()
    const c = await client()
    const ids = [100, 200, 300, 100, 200, 300, 100, 200]
    const results = await Promise.all([...ids.map((itemId) => c.getItemText({ itemId })), c.status(), c.listContexts()])
    expect(results.slice(0, ids.length).map((r) => (r as { item: { id: number } }).item.id)).toEqual(ids)
  })

  test('events reach subscribed clients only, and unsubscribe stops them', async () => {
    const { engine } = await serve()
    const a = await client()
    const b = await client()
    const got: EngineEvent[] = []
    const unsubscribe = a.subscribe((e) => got.push(e))
    await until(() => engine.listenerCount() === 1)
    const event: EngineEvent = { type: 'volume', volume: (await b.status()).sources[2]!.volume! }
    engine.emit(event)
    await until(() => got.length === 1)
    expect(got[0]).toEqual(event)

    unsubscribe()
    await until(() => engine.listenerCount() === 0)
    engine.emit(event)
    await Bun.sleep(30)
    expect(got).toHaveLength(1)
  })

  test('a closed connection releases its engine subscription', async () => {
    const { engine } = await serve()
    const c = await connectEngine(socketFile)
    c.subscribe(() => {})
    await until(() => engine.listenerCount() === 1)
    c.close()
    await until(() => engine.listenerCount() === 0)
  })

  test('a window is told apart by its connection, and is off the screen once that connection closes', async () => {
    const { engine } = await serve()
    const shown = () => engine.calls.filter(([m]) => m === 'updates').map(([, input]) => input)
    const settings = await connectEngine(socketFile)
    await settings.updates({ panel: true })
    await settings.updates({ check: true })
    const panel = await client()
    await panel.updates({ panel: true })
    expect(shown()).toEqual([{ panel: true, window: 'connection 1' }, { check: true }, { panel: true, window: 'connection 2' }])
    settings.close()
    await until(() => shown().length === 4)
    expect(shown()[3]).toEqual({ panel: false, window: 'connection 1' })
  })

  test('malformed messages get errors and never kill the connection', async () => {
    await serve()
    const r = await raw()
    r.sock.write('this is not json\n')
    r.sock.write('[1,2]\n')
    r.sock.write('{"jsonrpc":"2.0","id":2,"method":"constructor"}\n')
    r.sock.write('{"jsonrpc":"2.0","id":3,"method":"__proto__"}\n')
    r.sock.write('{"jsonrpc":"2.0","id":4,"method":"search","params":"nope"}\n')
    r.sock.write('{"jsonrpc":"2.0","id":5,"method":"search"}\n')
    r.sock.write('{"jsonrpc":"1.0","id":6,"method":"status"}\n')
    r.sock.write('\n\n')
    r.sock.write('{"jsonrpc":"2.0","id":7,"method":"status"}\n')
    const lines = (await r.next(8)) as Array<{ id: unknown; error?: { code: number }; result?: unknown }>
    expect(lines.map((l) => [l.id, l.error?.code ?? 'ok'])).toEqual([
      [null, -32700],
      [null, -32600],
      [2, -32601],
      [3, -32601],
      [4, -32602],
      [5, -32602],
      [6, -32600],
      [7, 'ok'],
    ])
  })

  test('oversized frames are rejected and the connection survives', async () => {
    await serve()
    const r = await raw()
    const big = `{"jsonrpc":"2.0","id":1,"method":"search","params":{"query":"${'x'.repeat(MAX_REQUEST_BYTES)}"}}\n`
    r.sock.write(big)
    r.sock.write('{"jsonrpc":"2.0","id":2,"method":"status"}\n')
    const lines = (await r.next(2)) as Array<{ id: unknown; error?: { message: string } }>
    expect(lines[0]).toMatchObject({ id: null, error: { code: -32600 } })
    expect(lines[1]).toMatchObject({ id: 2 })
  })

  test('a stale socket file is replaced', async () => {
    // A daemon killed with SIGKILL leaves its socket file behind with nothing listening.
    const crashed = Bun.spawn([process.execPath, '-e', `require('node:net').createServer().listen(${JSON.stringify(socketFile)})`])
    await until(() => existsSync(socketFile))
    crashed.kill('SIGKILL')
    await crashed.exited
    if (process.platform !== 'win32') expect(statSync(socketFile).isSocket()).toBe(true)
    await serve()
    const c = await client()
    expect((await c.status()).version).toBe('0.0.1-test')
  })

  test('refuses to start when another daemon answers', async () => {
    await serve()
    const err = await serveEngine(createFakeEngine(), socketFile).catch((e) => e)
    expect(err).toBeInstanceOf(DaemonRunningError)
    // The first daemon is untouched.
    const c = await client()
    expect((await c.status()).version).toBe('0.0.1-test')
  })

  test('refuses to replace a regular file', async () => {
    writeFileSync(socketFile, 'not a socket')
    expect(await serveEngine(createFakeEngine(), socketFile).catch((e) => e.message)).toContain('not a socket')
  })

  test('connectEngine rejects with ENOENT when no daemon runs', async () => {
    const err = await connectEngine(socketFile).catch((e) => e)
    expect(err.code).toBe('ENOENT')
  })

  test('requests time out', async () => {
    const engine = createFakeEngine()
    engine.status = () => new Promise(() => {})
    await serve(engine)
    const c = await client({ timeoutMs: 50 })
    expect(await c.status().catch((e) => e.message)).toContain('did not answer status')
  })

  test('without reconnect, a lost connection fails requests', async () => {
    const { server } = await serve()
    const c = await client()
    await server.close()
    await Bun.sleep(20)
    expect(await c.status().catch((e) => e.message)).toBe('not connected to the trove daemon')
  })

  test('client reconnects with backoff, replays waiting requests and resubscribes', async () => {
    const first = await serveEngine(createFakeEngine(), socketFile)
    const c = await client({ reconnect: true, timeoutMs: 5000 })
    const got: EngineEvent[] = []
    c.subscribe((e) => got.push(e))
    await Bun.sleep(30)
    await first.close()

    // Issued while the daemon is down; answered by the next one.
    const pending = c.status()
    await Bun.sleep(150)
    const { engine } = await serve()
    expect((await pending).version).toBe('0.0.1-test')

    await until(() => engine.listenerCount() === 1)
    const event: EngineEvent = { type: 'status', status: await engine.status() }
    engine.emit(event)
    await until(() => got.length === 1)
    expect(got[0]).toEqual(event)
  })
})

describe('rotateLog', () => {
  test('a log that has got large is put aside and started over, under the handle that is writing to it', () => {
    const logFile = join(dir, 'trove.log')
    writeFileSync(`${logFile}.1`, 'an older log\n')
    const fd = openSync(logFile, 'a')
    try {
      writeSync(fd, 'first line\n')
      expect(rotateLog(logFile, 100)).toBe(false)
      writeSync(fd, `${'x'.repeat(200)}\n`)
      expect(rotateLog(logFile, 100)).toBe(true)
      writeSync(fd, 'a line after\n')
    } finally {
      closeSync(fd)
    }
    expect(readFileSync(`${logFile}.1`, 'utf8')).toBe(`first line\n${'x'.repeat(200)}\n`)
    // At the start of the emptied file, not after a gap as long as what was taken out.
    expect(readFileSync(logFile, 'utf8')).toBe('a line after\n')
  })
})

describe('ensureDaemon', () => {
  const fakeDaemon = join(import.meta.dir, '..', 'testing', 'fake-daemon.ts')

  test('connects to a running daemon without spawning', async () => {
    await serve()
    const c = await ensureDaemon({ command: ['/nonexistent/trove', 'daemon'], dataDir: dir })
    cleanups.push(() => c.close())
    expect((await c.status()).version).toBe('0.0.1-test')
  })

  test('spawns a detached daemon and waits for it', async () => {
    const c = await ensureDaemon({ command: [process.execPath, fakeDaemon], dataDir: dir, startTimeoutMs: 10_000 })
    cleanups.push(() => c.close())
    expect((await c.status()).version).toBe('0.0.1-test')
    await c.shutdown()
    await until(() => !existsSync(socketFile))
  })

  test('a reconnecting client starts the daemon again after it dies', async () => {
    const c = await ensureDaemon({
      command: [process.execPath, fakeDaemon],
      dataDir: dir,
      startTimeoutMs: 10_000,
      client: { reconnect: true, timeoutMs: 10_000 },
    })
    cleanups.push(() => c.close())
    await c.shutdown().catch(() => {})
    await until(() => !existsSync(socketFile))
    await Bun.sleep(50)
    // Issued while the daemon is down; the client starts a new one.
    expect((await c.status()).version).toBe('0.0.1-test')
    await c.shutdown().catch(() => {})
    c.close()
    await until(() => !existsSync(socketFile))
  })

  test('reports a daemon that exits during start', async () => {
    const err = await ensureDaemon({ command: [process.execPath, '-e', 'process.exit(3)'], dataDir: dir }).catch((e) => e)
    expect(err.message).toContain('exited (code 3)')
    expect(err.message).toContain('trove.log')
  })
})
