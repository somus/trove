// Reading an account through a plugin, into the real store: a fake account, a fake embedder and no folders.
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../db/store.ts'
import { SignInFailed, TryLater, Unreachable } from '../source/plugin.ts'
import { FakeAccount } from '../testing/fake-plugin.ts'
import { FakeEmbedder } from '../testing/fakes.ts'
import type { AccountSource } from '../types.ts'
import type { Extractor } from '../extract/extractor.ts'
import { indexingInForce } from '../settings.ts'
import { createIndexer, type IndexerOptions } from './indexer.ts'
import { kindOf } from './accounts.ts'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

function setup(collections: Record<string, boolean> = {}, more: Partial<IndexerOptions> = {}, local: string[] = []) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-acct-')))
  /** Seconds the store's clock is ahead: how long a failed item has waited. */
  const ahead = { s: 0 }
  const store = openStore(join(dir, 'index.db'), { now: () => Math.floor(Date.now() / 1000) + ahead.s })
  const account = new FakeAccount()
  const source = store.addSource({ kind: 'account', plugin: 'fake', name: 'me@example.org', enabled: true, config: { settings: { host: 'example.org' }, collections } }) as AccountSource
  const embedder = new FakeEmbedder()
  const logs: string[] = []
  const fetched = join(dir, 'fetched')
  const indexer = createIndexer({
    store, embedder, volumes: null, watch: false, power: null, heat: null, log: (l) => logs.push(l), embedderRetryMs: 20,
    accounts: { store, plugins: [account.plugin], secrets: async () => ({ password: 'pw' }), dir: fetched, pollMs: 3_600_000, retryMs: 30, local },
    ...more,
  })
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  cleanups.push(() => store.close())
  cleanups.push(() => indexer.stop())
  const item = (id: string) => store.getItemByExternalId(source.id, id)
  const text = (id: string) => (store.db.query('select text from chunks where item_id = ? order by ord').all(item(id)!.id) as Array<{ text: string }>).map((c) => c.text).join(' ')
  const again = async () => {
    await indexer.rescan(source.id)
    await indexer.idle()
  }
  return { store, account, source, embedder, indexer, logs, item, text, again, fetched, ahead }
}

async function until(ok: () => boolean, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs
  while (!ok()) {
    if (Date.now() > end) throw new Error('condition not reached')
    await Bun.sleep(10)
  }
}

describe('reading an account', () => {
  test('a first sync stores every item and indexes what has content', async () => {
    const { account, store, source, indexer, item, text, fetched } = setup()
    account.put('m1', { name: 'Budget for the offsite', text: 'The venue costs four thousand.', mime: 'message/rfc822', author: { name: 'Priya', address: 'priya@example.org' }, recipients: [{ address: 'me@example.org' }], link: 'mid:1' })
    account.put('m1/a', { name: 'quote.txt', trail: ['Inbox', 'Budget for the offsite'], parent: 'm1', file: { name: 'quote.txt', body: 'Catering quote: nine hundred.' } })
    account.put('m2', { name: 'Empty', mime: 'message/rfc822' })
    account.put('m3', { name: 'photo.mov', parent: 'm2', file: { name: 'photo.mov', body: 'not a film' } })
    account.put('j1', { name: 'You won', collection: 'junk', text: 'Claim your prize.' })
    await indexer.start()
    await indexer.idle()

    expect(item('m1')).toMatchObject({ state: 'indexed', kind: 'message', ext: '', title: 'Budget for the offsite', path: 'Inbox/Budget for the offsite', link: 'mid:1', author: { name: 'Priya', address: 'priya@example.org' } })
    expect(text('m1')).toBe('The venue costs four thousand.')
    expect(item('m1/a')).toMatchObject({ state: 'indexed', kind: 'text', ext: 'txt', parentId: item('m1')!.id })
    expect(text('m1/a')).toBe('Catering quote: nine hundred.')
    // Nothing to read, and a film that came with a message: both are found by name.
    expect(item('m2')!.state).toBe('meta_only')
    expect(item('m3')!.state).toBe('meta_only')
    // Junk is left out unless it is ticked.
    expect(item('j1')).toBeNull()
    expect(account.requests[0]).toMatchObject({ cursor: null, collections: ['inbox'] })
    expect(store.syncState(source.id)).toMatchObject({ complete: true, error: null, signInFailed: false, account: { label: 'pw@example.org' } })
    expect(indexer.status().sources[source.id]).toEqual({ state: 'idle', lastError: null })
    // The file a plugin wrote is removed once it is read.
    expect(readdirSync(fetched)).toEqual([])
  })

  test('what came, changed and went since the last answer', async () => {
    const { account, embedder, indexer, item, text, again } = setup()
    account.put('m1', { text: 'first words' })
    account.put('m2', { text: 'stays as it is' })
    await indexer.start()
    await indexer.idle()
    const fetchedBefore = account.fetched.length
    const callsBefore = embedder.calls.length

    account.put('m1', { text: 'second words', version: '2' })
    account.held.delete('m2')
    account.put('m3', { text: 'a new message' })
    await again()
    expect(text('m1')).toBe('second words')
    expect(item('m2')).toBeNull()
    expect(text('m3')).toBe('a new message')
    expect(account.fetched.slice(fetchedBefore).sort()).toEqual(['m1', 'm3'])

    // Nothing changed: nothing is fetched or embedded.
    const calls = embedder.calls.length
    expect(calls).toBeGreaterThan(callsBefore)
    await again()
    expect(account.fetched.length).toBe(fetchedBefore + 2)
    expect(embedder.calls.length).toBe(calls)
  })

  test('an account with more than one answer holds is asked until it has named everything', async () => {
    const { account, store, source, indexer } = setup()
    for (let i = 0; i < 1100; i++) account.put(`m${i}`)
    await indexer.start()
    await indexer.idle()
    expect(account.requests.length).toBe(3)
    expect(account.requests.map((r) => r.limit)).toEqual([500, 500, 500])
    expect(store.sourceStats(source.id).items).toBe(1100)
    expect(store.syncState(source.id).complete).toBe(true)
  })

  test('a plugin that says something changed is asked at once', async () => {
    const { account, indexer, item } = setup()
    await indexer.start()
    await indexer.idle()
    account.put('m1', { text: 'just arrived' })
    account.notify()
    await until(() => item('m1')?.state === 'indexed')
  })

  test('a stale cursor lists the account from its start and drops what it no longer holds', async () => {
    const { account, embedder, indexer, item, text, again, logs } = setup()
    account.put('m1', { text: 'kept through it' })
    account.put('m2', { text: 'gone by then' })
    await indexer.start()
    await indexer.idle()
    const calls = embedder.calls.length

    account.generation++
    account.held.delete('m2')
    await again()
    expect(item('m1')).toMatchObject({ state: 'indexed', version: '1' })
    expect(text('m1')).toBe('kept through it')
    expect(item('m2')).toBeNull()
    // What is named again at the version it has is not fetched again.
    expect(account.fetched).toEqual(['m2', 'm1'])
    expect(embedder.calls.length).toBe(calls)
    expect(logs.some((l) => l.includes('read from the start'))).toBe(true)
  })

  test('a listing that is not whole drops nothing, and starts over when it was cut short', async () => {
    const { account, store, source, indexer, item, again } = setup()
    for (let i = 0; i < 600; i++) account.put(`m${i}`)
    account.put('kept', { text: 'still held' })
    account.put('gone', { text: 'deleted on the server' })
    await indexer.start()
    await indexer.idle()

    // Listed from the start again, and cut off after its first answer.
    account.generation++
    account.held.delete('gone')
    let asked = 0
    account.before = (request) => {
      // The stale cursor, the first answer without one, then this.
      if (++asked === 3) throw new Unreachable('cut off')
      if (asked === 2) expect(request.cursor).toBeNull()
    }
    await again()
    await until(() => store.syncState(source.id).error === 'cut off')
    // Nothing was dropped on half a listing, and no cursor of it is kept: what it named is known to this process alone.
    expect(item('gone')).not.toBeNull()
    expect(store.syncState(source.id)).toMatchObject({ cursor: null, complete: false })

    account.before = null
    await until(() => store.syncState(source.id).complete)
    expect(item('gone')).toBeNull()
    expect(item('kept')!.state).toBe('indexed')
    expect(store.sourceStats(source.id).items).toBe(601)
    // Nothing was fetched a second time.
    expect(account.fetched.filter((id) => id === 'kept')).toHaveLength(1)
  })

  test('what a whole listing could not list keeps its items', async () => {
    const { account, indexer, item, again } = setup()
    account.put('a', { trail: ['Shared', 'Budgets'], text: 'in a folder that cannot be read now' })
    account.put('b', { trail: ['Shared', 'Budgets 2'], text: 'beside it, and deleted' })
    account.put('c', { text: 'listed as ever' })
    await indexer.start()
    await indexer.idle()

    account.generation++
    account.held.delete('a')
    account.held.delete('b')
    account.unlisted = [['Shared', 'Budgets']]
    await again()
    expect(item('a')!.state).toBe('indexed')
    expect(item('b')).toBeNull()
    expect(item('c')!.state).toBe('indexed')

    // Listed again once it can be read: what is not there is gone.
    account.generation++
    account.unlisted = []
    await again()
    expect(item('a')).toBeNull()
  })

  test('an item that goes and comes with the same key is one item, which keeps what was read of it', async () => {
    const { account, embedder, indexer, item, text, again, store, source } = setup()
    account.put('notes/a.txt', { name: 'a.txt', trail: ['notes'], key: '7', text: 'the same words before and after' })
    account.put('other.txt', { key: '8', text: 'untouched' })
    await indexer.start()
    await indexer.idle()
    const before = item('notes/a.txt')!
    const calls = embedder.calls.length

    // Renamed: the plugin says the old id went and gives the new one, in one sync.
    const held = account.held.get('notes/a.txt')!
    account.held.delete('notes/a.txt')
    account.put('archive/b.txt', { ...held.item, id: 'archive/b.txt', name: 'b.txt', trail: ['archive'], text: held.text! })
    await again()
    expect(item('notes/a.txt')).toBeNull()
    expect(item('archive/b.txt')).toMatchObject({ id: before.id, state: 'indexed', path: 'archive/b.txt', title: 'b.txt', indexedAt: before.indexedAt })
    expect(text('archive/b.txt')).toBe('the same words before and after')
    expect(account.fetched.filter((id) => id === 'archive/b.txt')).toEqual([])
    expect(embedder.calls.length).toBe(calls)
    expect(store.stats().queued).toBe(0)
    expect(store.sourceStats(source.id).items).toBe(2)

    // Moved while the whole account is listed again: the old id is not named, and the new one has its key.
    account.generation++
    const moved = account.held.get('archive/b.txt')!
    account.held.delete('archive/b.txt')
    account.put('c.txt', { ...moved.item, id: 'c.txt', name: 'c.txt', trail: [], text: moved.text! })
    await again()
    expect(item('c.txt')).toMatchObject({ id: before.id, state: 'indexed', path: 'c.txt' })
    expect(account.fetched.filter((id) => id === 'c.txt')).toEqual([])
    expect(store.sourceStats(source.id).items).toBe(2)

    // With other content it is another item: the one that went is dropped and the one that came is read.
    const changed = account.held.get('c.txt')!
    account.held.delete('c.txt')
    account.put('d.txt', { ...changed.item, id: 'd.txt', name: 'd.txt', version: '2', text: 'edited on the way' })
    await again()
    expect(item('c.txt')).toBeNull()
    expect(item('d.txt')!.id).not.toBe(before.id)
    expect(text('d.txt')).toBe('edited on the way')
  })

  test('everything below a trail that is gone leaves the index, and what comes back elsewhere keeps its text', async () => {
    const { account, indexer, item, again } = setup()
    account.put('old/a.txt', { name: 'a.txt', trail: ['old'], key: '11', text: 'moved with its folder' })
    account.put('old/deep/b.txt', { name: 'b.txt', trail: ['old', 'deep'], key: '12', text: 'deleted with its folder' })
    account.put('older/c.txt', { name: 'c.txt', trail: ['older'], key: '13', text: 'in a folder with a name that starts the same' })
    await indexer.start()
    await indexer.idle()
    const a = item('old/a.txt')!

    // The folder was renamed and one file in it deleted: the plugin knows the folder went, not what trove holds below it.
    const held = account.held.get('old/a.txt')!
    for (const id of ['old/a.txt', 'old/deep/b.txt']) account.held.delete(id)
    account.put('new/a.txt', { ...held.item, id: 'new/a.txt', trail: ['new'], text: held.text! })
    // The fake account forgets what it listed there, as a folder's watcher never knew it.
    const cut = account.cut
    account.cut = ['old/a.txt', 'old/deep/b.txt']
    account.extra = [{ removedUnder: ['old'] }]
    await again()
    account.cut = cut
    expect(item('old/a.txt')).toBeNull()
    expect(item('old/deep/b.txt')).toBeNull()
    expect(item('new/a.txt')).toMatchObject({ id: a.id, state: 'indexed' })
    expect(item('older/c.txt')!.state).toBe('indexed')
    expect(account.fetched.filter((id) => id === 'new/a.txt')).toEqual([])
  })

  test('ticked and unticked parts', async () => {
    const { account, indexer, item } = setup({ junk: true, inbox: false })
    account.put('m1', { text: 'in the inbox' })
    account.put('j1', { collection: 'junk', text: 'in junk' })
    await indexer.start()
    await indexer.idle()
    expect(item('m1')).toBeNull()
    expect(item('j1')!.state).toBe('indexed')
  })
})

describe('a recording that came with a message', () => {
  /** A recording of 30 seconds: six windows of sound, and one stretch to write down. */
  const reads: Array<[part: string, from: number]> = []
  const extractor: Extractor = {
    audioExts: new Set(['m4a']),
    extract: async (file) => ({
      text: '',
      ocrPages: 0,
      truncated: false,
      sound: async function* (from) {
        reads.push(['sound', from])
        // The file is there for as long as it is read.
        for (let i = from / 5; i < 6; i++) if (existsSync(file)) yield { start: i * 5, data: new Uint8Array([i]), duration: 30 }
      },
      speech: async function* (from) {
        reads.push(['speech', from])
        if (from < 30) yield { start: 0, data: new Uint8Array([0]), duration: 30 }
      },
    }),
    close: async () => {},
  }
  const transcriber = { transcribe: async () => 'the heron lands at noon', stop: async () => {} }
  const heard = () => new Float32Array(768).fill(1 / Math.sqrt(768))
  const memo = { name: 'memo.m4a', parent: 'm1', file: { name: 'memo.m4a', body: new Uint8Array(2000) } }
  const seconds = (store: ReturnType<typeof setup>['store'], id: number) => store.mediaVectors(id).map((m) => [m.media, m.second])
  const windows = [0, 5, 10, 15, 20, 25].map((second) => ['audio' as const, second])

  test('is read as one in a folder is, for what is said in it and how it sounds, and its file is removed', async () => {
    reads.length = 0
    const { account, store, embedder, indexer, item, text, fetched } = setup({}, { extractor, transcriber, policy: () => ({ ...indexingInForce(), audio: true, transcripts: true }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    account.put('m1', { name: 'Voice memo', mime: 'message/rfc822' })
    account.put('m1/a', memo)
    await indexer.start()
    await indexer.idle()
    expect(item('m1/a')).toMatchObject({ state: 'indexed', kind: 'audio', error: null })
    expect(text('m1/a').trim()).toBe('the heron lands at noon')
    expect(seconds(store, item('m1/a')!.id)).toEqual(windows)
    expect(store.untranscribed()).toEqual([])
    expect(readdirSync(fetched)).toEqual([])
  })

  test('is listed by name while recordings are turned off', async () => {
    const { account, embedder, indexer, item } = setup({}, { extractor, transcriber, policy: () => ({ ...indexingInForce(), audio: false }) })
    embedder.embedSounds = async (wavs) => wavs.map(heard)
    account.put('m1', { name: 'Voice memo', mime: 'message/rfc822' })
    account.put('m1/a', memo)
    await indexer.start()
    await indexer.idle()
    expect(item('m1/a')!.state).toBe('meta_only')
  })

  test('stopped part way, it is fetched again and read on from where it was', async () => {
    reads.length = 0
    const { account, store, embedder, indexer, item, fetched } = setup({}, { extractor, transcriber, policy: () => ({ ...indexingInForce(), audio: true, transcripts: true }) })
    let sounds = 0
    let stopping: Promise<void> | undefined
    embedder.embedSounds = async (wavs) => {
      if (++sounds === 3) stopping = indexer.stop()
      return wavs.map(heard)
    }
    account.put('m1', { name: 'Voice memo', mime: 'message/rfc822' })
    account.put('m1/a', memo)
    await indexer.start()
    await until(() => stopping !== undefined)
    await stopping
    expect(item('m1/a')!.state).toBe('pending')
    expect(readdirSync(fetched)).toEqual([])

    await indexer.start()
    await indexer.idle()
    expect(item('m1/a')).toMatchObject({ state: 'indexed', error: null })
    expect(account.fetched).toEqual(['m1/a', 'm1/a'])
    // Its words were written down before the stop, and three of its six windows were heard.
    expect(reads).toEqual([['speech', 0], ['sound', 0], ['sound', 15]])
    expect(sounds).toBe(6)
    expect(seconds(store, item('m1/a')!.id)).toEqual(windows)
    expect(readdirSync(fetched)).toEqual([])
  })
})

describe('an account that cannot be read', () => {
  test('a refused sign-in is not tried again until asked', async () => {
    const { account, store, source, indexer, item } = setup()
    account.put('m1', { text: 'behind the sign-in' })
    account.failOpen = new SignInFailed('the password is wrong')
    await indexer.start()
    await indexer.idle()
    expect(store.syncState(source.id)).toMatchObject({ signInFailed: true, error: 'the password is wrong' })
    expect(indexer.status().sources[source.id]).toEqual({ state: 'error', lastError: 'the password is wrong' })
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(account.opens).toBe(1)

    account.failOpen = null
    await indexer.rescan(source.id, { retryErrors: true })
    await indexer.idle()
    expect(item('m1')!.state).toBe('indexed')
    expect(store.syncState(source.id)).toMatchObject({ signInFailed: false, error: null })
  })

  test('one that is not reached is tried again, and keeps what is indexed', async () => {
    const { account, store, source, indexer, item, again } = setup()
    account.put('m1', { text: 'indexed before the outage' })
    await indexer.start()
    await indexer.idle()

    account.failCall = new Unreachable('no route to the server')
    account.put('m2', { text: 'arrived during it' })
    await again()
    expect(store.syncState(source.id).error).toBe('no route to the server')
    expect(indexer.status().sources[source.id]!.state).toBe('offline')
    expect(item('m1')!.state).toBe('indexed')

    account.failCall = null
    await until(() => item('m2')?.state === 'indexed')
    expect(store.syncState(source.id).error).toBeNull()
  })

  test('a file where it lives is read there and left, from a plugin said to run in the daemon', async () => {
    const { account, indexer, item, text, fetched } = setup({}, {}, ['fake'])
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-acct-file-')))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'notes.txt')
    writeFileSync(path, 'The pump is serviced in March.')
    account.put('f1', { name: 'notes.txt', path })
    await indexer.start()
    await indexer.idle()
    expect(item('f1')!.state).toBe('indexed')
    expect(text('f1')).toBe('The pump is serviced in March.')
    expect(readFileSync(path, 'utf8')).toBe('The pump is serviced in March.')
    expect(readdirSync(fetched)).toEqual([])
  })

  test('a plugin that is not said to run in the daemon cannot name a file where it lives', async () => {
    const { account, indexer, item } = setup()
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'trove-acct-file-')))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'notes.txt'), 'The pump is serviced in March.')
    account.put('f1', { name: 'notes.txt', path: join(dir, 'notes.txt') })
    await indexer.start()
    await indexer.idle()
    expect(item('f1')).toMatchObject({ state: 'error', error: 'only a plugin that runs in the daemon may name a file where it lives' })
  })

  test('an item whose content cannot be fetched is an error of that item alone', async () => {
    const { account, indexer, item, again, source, store } = setup()
    account.put('m1', { text: 'fine' })
    await indexer.start()
    await indexer.idle()
    account.put('m3', { file: { name: 'x.txt', body: 'outside', outside: join(tmpdir(), `trove-outside-${process.pid}.txt`) } })
    await again()
    expect(item('m1')!.state).toBe('indexed')
    expect(item('m3')).toMatchObject({ state: 'error', error: 'the plugin gave a file outside the folder it was given' })
    rmSync(join(tmpdir(), `trove-outside-${process.pid}.txt`), { force: true })

    // Asked to read it again, once the plugin behaves.
    account.put('m3', { file: { name: 'x.txt', body: 'inside now' } })
    await indexer.rescan(source.id, { retryErrors: true })
    await indexer.idle()
    expect(item('m3')!.state).toBe('indexed')
    expect(store.sourceStats(source.id).errors).toBe(0)
  })

  test('an item that could not be fetched is tried again after a wait, as a file is', async () => {
    const { account, indexer, item, store, ahead } = setup()
    const outside = join(tmpdir(), `trove-outside-again-${process.pid}.txt`)
    cleanups.push(() => rmSync(outside, { force: true }))
    account.put('m1', { file: { name: 'x.txt', body: 'outside', outside } })
    await indexer.start()
    await indexer.idle()
    expect(item('m1')!.state).toBe('error')
    expect(store.stats().queued).toBe(1)
    expect(account.fetched).toEqual(['m1'])

    // The account was not listed again: the queue tries the item once its wait is over.
    account.put('m1', { file: { name: 'x.txt', body: 'The well is inspected in May.' } })
    ahead.s = 61
    indexer.wake()
    await until(() => item('m1')!.state === 'indexed')
    expect(account.fetched).toEqual(['m1', 'm1'])
    expect(store.stats().queued).toBe(0)
  })

  test('an item its plugin cannot hand over now waits as it is, and is asked for again later', async () => {
    const { account, indexer, item, store, ahead, logs } = setup()
    account.put('m1', { text: 'The pump is serviced in June.' })
    account.failContent = new TryLater('the disk did not say')
    await indexer.start()
    await indexer.idle()
    expect(item('m1')).toMatchObject({ state: 'pending', error: null })
    expect(store.db.query('select attempts from index_queue').all()).toEqual([{ attempts: 1 }])
    expect(logs.some((l) => l.includes('not indexed'))).toBe(false)

    account.failContent = null
    ahead.s = 61
    indexer.wake()
    await until(() => item('m1')!.state === 'indexed')
    expect(store.stats().queued).toBe(0)
  })

  test('an item that is not what was listed any more is not read and not blamed', async () => {
    const { account, indexer, item, store, logs } = setup()
    account.put('m1', { text: 'The pump is serviced in June.' })
    account.none.add('m1')
    await indexer.start()
    await indexer.idle()
    expect(item('m1')).toMatchObject({ state: 'pending', error: null })
    expect(store.stats().queued).toBe(0)
    expect(logs.some((l) => l.includes('not indexed'))).toBe(false)
  })

  test('what a whole listing did not name stays unless a plugin that can look says it is gone', async () => {
    const { account, indexer, item, source, store } = setup()
    account.put('m1', { text: 'one' })
    account.put('m2', { text: 'two' })
    account.put('m3', { text: 'three' })
    await indexer.start()
    await indexer.idle()
    // The listing misses two, and the plugin is sure of one of them.
    account.sure = ['m2']
    account.held.delete('m2')
    account.held.delete('m3')
    account.generation++
    await indexer.forgetAccount(source.id)
    await indexer.rescan(source.id)
    await indexer.idle()
    expect(item('m1')!.state).toBe('indexed')
    expect(item('m2')).toBeNull()
    expect(item('m3')!.state).toBe('indexed')
    expect(store.syncState(source.id).complete).toBe(true)
  })

  test('a long message has its opening indexed first, and the rest once the others are read', async () => {
    const { account, indexer, item, store, embedder } = setup()
    const long = Array.from({ length: 4000 }, (_, i) => `Sentence number ${i} of a very long report about nothing in particular.`).join(' ')
    const titles: string[] = []
    const embed = embedder.embedDocuments.bind(embedder)
    embedder.embedDocuments = async (inputs) => {
      titles.push(inputs[0]!.title!)
      return embed(inputs)
    }
    for (let i = 0; i < 3; i++) account.put(`m${i}`, { name: `Short ${i}`, text: `A short note, number ${i}.`, modifiedAt: 1_600_000_000_000 + i })
    account.put('long', { name: 'Report', text: long, modifiedAt: 1_700_000_000_000 })
    await indexer.start()
    await indexer.idle()
    expect(item('long')!.state).toBe('indexed')
    expect(item('long')!.error).toBeNull()
    expect((store.db.query('select count(*) n from chunks where item_id = ?').get(item('long')!.id) as { n: number }).n).toBeGreaterThan(128)
    // Its opening, then the short ones, then all of it: fetched twice, and embedded once more for what was left.
    expect(account.fetched.filter((id) => id === 'long')).toHaveLength(2)
    expect(titles.indexOf('Short 0')).toBeGreaterThan(titles.indexOf('Report'))
    expect(titles.lastIndexOf('Report')).toBeGreaterThan(titles.indexOf('Short 0'))
  })

  test('the items of an account that is signed out of leave the queue, and are queued again when it is signed in to', async () => {
    const { account, indexer, item, store, source } = setup()
    account.put('m1', { text: 'fine' })
    // Listed while it could be reached, and gone by the time its item is read.
    account.failContent = new Unreachable('no route')
    await indexer.start()
    await until(() => item('m1')?.state === 'pending' && store.stats().queued === 0 && store.syncState(source.id).error === 'no route')
    expect(account.fetched).toEqual([])
    account.failContent = null
    await indexer.rescan(source.id)
    await until(() => item('m1')!.state === 'indexed')
    expect(account.fetched).toEqual(['m1'])
    expect(store.stats().queued).toBe(0)
  })

  test('items wait while the embedder is away', async () => {
    const { account, embedder, indexer, item } = setup()
    account.put('m1', { text: 'waits for the model' })
    embedder.unavailable = 'the model is not running'
    await indexer.start()
    await until(() => indexer.status().pauseReason === 'embedder')
    expect(item('m1')!.state).toBe('pending')
    embedder.unavailable = null
    indexer.wake()
    await until(() => item('m1')?.state === 'indexed')
  })

  test('nothing is read while indexing is paused', async () => {
    const { account, indexer, item } = setup()
    account.put('m1', { text: 'not yet' })
    indexer.setPaused(true)
    await indexer.start()
    await Bun.sleep(100)
    expect(account.opens).toBe(0)
    expect(item('m1')).toBeNull()
  })

  test('a removed account is signed out of', async () => {
    const { account, store, source, indexer } = setup()
    account.put('m1', { text: 'soon forgotten' })
    await indexer.start()
    await indexer.idle()
    await indexer.removeSource(source.id)
    expect(account.closes).toBe(1)
    expect(store.getSource(source.id)).toBeNull()
    expect(store.stats().items).toBe(0)
  })
})

test('what an item is filed as', () => {
  expect(kindOf({ name: 'Re: report.pdf', mime: 'message/rfc822' })).toEqual({ kind: 'message', ext: '' })
  expect(kindOf({ name: 'report.PDF', size: 10 })).toEqual({ kind: 'pdf', ext: 'pdf' })
  expect(kindOf({ name: 'notes' })).toEqual({ kind: 'other', ext: '' })
})
