import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '@trove/core/engine'
import { type Change, type Item, type Session, StaleCursor, type SyncResult } from '@trove/core/source/plugin'
import { FakeEmbedder } from '@trove/core/testing/fake-embedder'
import { imap } from './plugin.ts'
import { FakeGmail } from './testing/fake-gmail.ts'

const ALL = '[Gmail]/All Mail'

describe('mail on a Gmail server', () => {
  let gmail: FakeGmail
  const open: Array<{ close(): Promise<void> }> = []
  beforeEach(() => {
    gmail = new FakeGmail()
  })
  afterEach(async () => {
    for (const s of open.splice(0)) await s.close()
    gmail.stop()
  })

  async function session(): Promise<Session> {
    const s = await imap.open({ host: '127.0.0.1', port: gmail.port, user: 'me@gmail.com' }, { password: 'made up' })
    open.push(s)
    return s
  }
  const ticked = (s: Session, over: Record<string, boolean> = {}) => s.account.collections.filter((c) => over[c.id] ?? !c.offByDefault).map((c) => c.id)
  const items = (r: { changes: Change[] }): Item[] => r.changes.flatMap((c) => ('item' in c ? [c.item] : []))
  const removed = (r: { changes: Change[] }) => r.changes.flatMap((c) => ('removed' in c ? [c.removed] : []))
  const shown = (r: { changes: Change[] }) => Object.fromEntries(items(r).map((i) => [i.name, i.trail.join('/')]))
  const id = (uid: number) => `m:9:${uid}:${ALL}`
  const sync = (s: Session, cursor: string | null, collections = ticked(s), limit = 100): Promise<SyncResult> => s.sync({ cursor, collections, limit })

  test('All Mail is read unless cleared, and the mailboxes that hold what is not wanted or repeat other mail are not', async () => {
    const s = await session()
    expect(s.account.collections.filter((c) => c.offByDefault).map((c) => c.id).sort()).toEqual(['[Gmail]/Drafts', '[Gmail]/Important', '[Gmail]/Spam', '[Gmail]/Starred', '[Gmail]/Trash'])
    expect(ticked(s).sort()).toEqual(['Clubs/Chess', 'INBOX', 'Receipts', ALL, '[Gmail]/Sent Mail'].sort())
  })

  test('a message is given once whatever its labels, archived mail too, and its trail is its label', async () => {
    gmail.add('In the inbox', ['\\Inbox', '\\Important'])
    gmail.add('Labelled', ['\\Inbox', 'Receipts', '\\Starred', 'Clubs/Chess'])
    gmail.add('Sent', ['\\Sent'])
    gmail.add('Archived')
    gmail.add('Archived and starred', ['\\Starred'])
    gmail.add('Label kept out of IMAP', ['Private'])
    gmail.add('Half written', ['\\Draft'])
    gmail.add('Unwanted', ['\\Junk'])
    gmail.add('Deleted', ['\\Trash', 'Receipts'])
    const s = await session()
    const r = await sync(s, null)
    expect(r).toMatchObject({ more: false, complete: true })
    expect(items(r)).toHaveLength(6)
    expect(shown(r)).toEqual({
      'In the inbox': 'Inbox',
      Labelled: 'Clubs/Chess',
      Sent: '[Gmail]/Sent Mail',
      Archived: ALL,
      'Archived and starred': ALL,
      'Label kept out of IMAP': ALL,
    })
    const labelled = items(r).find((i) => i.name === 'Labelled')!
    expect(labelled).toMatchObject({ id: id(2), collection: 'Clubs/Chess', link: 'mid:m2%40example.org' })
    // Its other mailboxes that are read: Starred is not.
    expect(labelled.also).toEqual([['Receipts'], ['Inbox']])
    expect(items(r).filter((i) => i.also).map((i) => i.name)).toEqual(['Labelled'])
    const link = String(imap.manifest.presets!.find((p) => p.id === 'gmail')!.values.link)
    expect(imap.webLink!(labelled, { link, user: 'me@gmail.com' })).toBe('https://mail.google.com/mail/u/?authuser=me%40gmail.com#search/rfc822msgid%3Am2%40example.org')
  })

  test('a first sync gives the newest first, a limit at a time, and then nothing is fetched while nothing changes', async () => {
    for (let n = 1; n <= 5; n++) gmail.add(`Message ${n}`, n % 2 ? ['\\Inbox'] : ['\\Draft'])
    const s = await session()
    const first = await sync(s, null, undefined, 3)
    expect(items(first).map((i) => i.name)).toEqual(['Message 5', 'Message 3'])
    expect(first.more).toBe(true)
    expect(first.complete).toBeUndefined()
    const second = await sync(s, first.cursor, undefined, 3)
    expect(items(second).map((i) => i.name)).toEqual(['Message 1'])
    expect(second).toMatchObject({ more: false, complete: true })
    gmail.log = []
    expect(await sync(s, second.cursor)).toEqual({ changes: [], cursor: second.cursor, more: false, complete: true })
    expect(gmail.log.filter((c) => /SEARCH|FETCH/.test(c))).toEqual([])
    expect(gmail.log.filter((c) => c.startsWith('STATUS'))).toHaveLength(1)
  })

  test('a label added or taken off moves the message under the same id, and only what changed is asked for', async () => {
    const uid = gmail.add('Lunch', ['\\Inbox'])
    const receipt = gmail.add('Receipt', ['\\Inbox', 'Receipts'])
    gmail.add('Other', ['\\Inbox'])
    const s = await session()
    const first = await sync(s, null)
    gmail.relabel(uid, [])
    // Starred, and still under its labels: nothing to say.
    gmail.relabel(receipt, ['\\Inbox', 'Receipts', '\\Starred'])
    gmail.log = []
    const next = await sync(s, first.cursor)
    expect(next.changes).toHaveLength(1)
    expect(items(next)[0]).toMatchObject({ id: id(uid), trail: ['[Gmail]', 'All Mail'], version: items(first)[0]!.version })
    expect(gmail.log.filter((c) => c.includes('ENVELOPE')).map((c) => c.split(' ')[2])).toEqual([String(uid)])
    expect(gmail.log.find((c) => c.includes('CHANGEDSINCE'))).toStartWith('UID FETCH 1:*')
    expect((await sync(s, next.cursor)).changes).toEqual([])
  })

  test('a label that changes without moving the message gives it again with its mailboxes, and its text is not asked for', async () => {
    const uid = gmail.add('Receipt', ['\\Inbox', 'Receipts'])
    gmail.add('Other', ['\\Inbox'])
    const s = await session()
    const first = await sync(s, null)
    expect(items(first).find((i) => i.name === 'Receipt')).toMatchObject({ trail: ['Receipts'], also: [['Inbox']] })
    gmail.relabel(uid, ['\\Inbox', 'Receipts', 'Clubs/Chess'])
    gmail.log = []
    const next = await sync(s, first.cursor)
    expect(next.changes).toHaveLength(1)
    expect(items(next)[0]).toMatchObject({ id: id(uid), trail: ['Clubs', 'Chess'], also: [['Receipts'], ['Inbox']], version: items(first)[0]!.version })
    // Archived: it stays where it is shown, and is in the inbox no more.
    gmail.relabel(uid, ['Receipts', 'Clubs/Chess'])
    const archived = await sync(s, next.cursor)
    expect(items(archived)).toHaveLength(1)
    expect(items(archived)[0]).toMatchObject({ id: id(uid), trail: ['Clubs', 'Chess'], also: [['Receipts']] })
    expect(gmail.log.filter((c) => c.includes('ENVELOPE')).map((c) => c.split(' ')[2])).toEqual([String(uid), String(uid)])
    expect(gmail.log.filter((c) => c.includes('BODY.PEEK'))).toEqual([])
    expect((await sync(s, archived.cursor)).changes).toEqual([])
  })

  test('a cursor from before every mailbox was kept gives again the messages that are in several', async () => {
    const uid = gmail.add('Receipt', ['\\Inbox', 'Receipts'])
    gmail.add('Other', ['\\Inbox'])
    const s = await session()
    const first = await sync(s, null)
    const { every: _every, ...all } = JSON.parse(first.cursor).all
    const old = JSON.stringify({ boxes: {}, all: { ...all, shown: { Receipts: String(uid), INBOX: '2' } } })
    gmail.log = []
    const next = await sync(s, old)
    expect(next.changes).toHaveLength(1)
    expect(items(next)[0]).toMatchObject({ id: id(uid), trail: ['Receipts'], also: [['Inbox']] })
    expect(gmail.log.filter((c) => c.includes('ENVELOPE')).map((c) => c.split(' ')[2])).toEqual([String(uid)])
    gmail.log = []
    expect((await sync(s, next.cursor)).changes).toEqual([])
    expect(gmail.log.filter((c) => /SEARCH|FETCH/.test(c))).toEqual([])
  })

  test('messages that move while the limit is reached are given by the answers after, and one deleted meanwhile is removed', async () => {
    const uids = [1, 2, 3].map((n) => gmail.add(`Message ${n}`, ['\\Inbox']))
    const s = await session()
    const first = await sync(s, null)
    for (const uid of uids) gmail.relabel(uid, ['Receipts'])
    const second = await sync(s, first.cursor, undefined, 1)
    expect(shown(second)).toEqual({ 'Message 3': 'Receipts' })
    expect(second.more).toBe(true)
    gmail.delete(uids[1]!)
    const third = await sync(s, second.cursor, undefined, 1)
    expect(removed(third)).toEqual([id(uids[1]!)])
    expect(shown(third)).toEqual({ 'Message 1': 'Receipts' })
    expect(third.complete).toBe(true)
  })

  test('mail deleted or sent to the trash leaves, and the trash is read by itself when ticked', async () => {
    const deleted = gmail.add('Deleted for good', ['\\Inbox'])
    const trashed = gmail.add('In the trash', ['\\Inbox'])
    const s = await session()
    const first = await sync(s, null)
    gmail.delete(deleted)
    gmail.relabel(trashed, ['\\Trash'])
    const next = await sync(s, first.cursor)
    expect(next.changes).toEqual([{ removed: id(deleted) }, { removed: id(trashed) }])
    const all = await sync(s, next.cursor, ticked(s, { '[Gmail]/Trash': true }))
    expect(items(all)).toHaveLength(1)
    expect(items(all)[0]).toMatchObject({ id: `m:9:${trashed}:[Gmail]/Trash`, name: 'In the trash' })
  })

  test('a mailbox that is cleared takes the mail that is in no other, and gives it back when ticked again', async () => {
    const only = gmail.add('Only a receipt', ['Receipts', '\\Starred'])
    gmail.add('Receipt in the inbox', ['Receipts', '\\Inbox'])
    const archived = gmail.add('Archived')
    const s = await session()
    const first = await sync(s, null)
    const cleared = await sync(s, first.cursor, ticked(s, { Receipts: false }))
    expect(removed(cleared)).toEqual([id(only)])
    expect(shown(cleared)).toEqual({ 'Receipt in the inbox': 'Inbox' })
    const back = await sync(s, cleared.cursor)
    expect(shown(back)).toEqual({ 'Only a receipt': 'Receipts', 'Receipt in the inbox': 'Receipts' })
    // Without All Mail, archived mail alone goes.
    const noArchive = await sync(s, back.cursor, ticked(s, { [ALL]: false }))
    expect(noArchive.changes).toEqual([{ removed: id(archived) }])
  })

  test('a label made after sign-in does not hide its mail, and is its trail from the next sign-in', async () => {
    const uid = gmail.add('Trip', ['\\Inbox'])
    const s = await session()
    const first = await sync(s, null)
    gmail.labels.push('Travel')
    gmail.relabel(uid, ['Travel'])
    const next = await sync(s, first.cursor)
    expect(shown(next)).toEqual({ Trip: ALL })
    expect(removed(next)).toEqual([])
    expect(shown(await sync(await session(), next.cursor))).toEqual({ Trip: 'Travel' })
  })

  test('new mail is reported from All Mail, wherever it goes', async () => {
    const s = await session()
    let reports = 0
    s.watch!(() => reports++)
    const first = await sync(s, null)
    for (let i = 0; i < 100 && !gmail.log.includes('IDLE'); i++) await Bun.sleep(50)
    expect(reports).toBe(0)
    gmail.add('Filtered', ['Receipts'])
    for (let i = 0; i < 100 && !reports; i++) await Bun.sleep(20)
    expect(reports).toBe(1)
    expect(shown(await sync(s, first.cursor))).toEqual({ Filtered: 'Receipts' })
  })

  test('an account that keeps All Mail out of IMAP is read by its mailboxes, and changing that starts over', async () => {
    gmail.add('Twice', ['\\Inbox', 'Receipts'])
    gmail.showsAllMail = false
    const plain = await session()
    const each = await sync(plain, null)
    expect(items(each).map((i) => i.collection).sort()).toEqual(['INBOX', 'Receipts'])
    // Each is an item of its own mailbox, as on any other server.
    expect(items(each).filter((i) => i.also)).toEqual([])
    gmail.showsAllMail = true
    const s = await session()
    await expect(sync(s, each.cursor)).rejects.toBeInstanceOf(StaleCursor)
    const once = await sync(s, null)
    expect(items(once)).toHaveLength(1)
    gmail.showsAllMail = false
    await expect(sync(s, once.cursor)).rejects.toBeInstanceOf(StaleCursor)
    await expect(sync(await session(), once.cursor)).rejects.toBeInstanceOf(StaleCursor)
  })

  test('All Mail made again on the server makes the cursor stale', async () => {
    gmail.add('Lunch')
    const s = await session()
    const first = await sync(s, null)
    gmail.validity++
    await expect(sync(s, first.cursor)).rejects.toBeInstanceOf(StaleCursor)
  })

  test('the engine finds a message once, and drops what it held from reading each mailbox', async () => {
    gmail.add('Invoice', ['\\Inbox', 'Receipts'], 'Total due: forty-two heron feathers.')
    gmail.add('Archived note', [], 'The plumber comes on Thursday.', { name: 'quote.txt', mime: 'text/plain', bytes: new TextEncoder().encode('Two brass taps and a washer.') })
    const dataDir = mkdtempSync(join(tmpdir(), 'trove-gmail-'))
    const engine = await createEngine({ dataDir, embedder: new FakeEmbedder(), volumes: { info: async () => { throw new Error('no folders') }, listMounted: async () => [], watch: () => ({ stop() {} }) }, power: null, secrets: null, plugins: [imap], log: () => {} })
    try {
      const settled = async () => {
        for (let i = 0; i < 200; i++) {
          const s = await engine.status()
          if (!s.indexing.active && s.stats.pending === 0) return s.sources[0]!
          await Bun.sleep(25)
        }
        throw new Error('indexing did not settle')
      }
      const hits = async (query: string) => (await engine.search({ query, limit: 20 })).hits
      const titles = async (query: string) => (await hits(query)).map((h) => h.title)
      gmail.showsAllMail = false
      const account = { host: '127.0.0.1', port: gmail.port, user: 'me@gmail.com', password: 'made up' }
      const source = await engine.addAccount({ plugin: 'imap', fields: account })
      expect(await settled()).toMatchObject({ items: 2, errors: 0 })
      expect(await hits('heron feathers')).toMatchObject([{ title: 'Invoice', copies: 1 }])
      expect(await titles('plumber')).toEqual([])

      gmail.showsAllMail = true
      await engine.updateAccount({ id: source.id, fields: account })
      expect(await settled()).toMatchObject({ items: 3, errors: 0 })
      const [invoice, ...others] = await hits('heron feathers')
      expect(others).toEqual([])
      expect(invoice!.title).toBe('Invoice')
      expect(invoice!.copies).toBeUndefined()
      expect(await titles('plumber')).toEqual(['Archived note'])
      // What came with it is read as a file is.
      expect(await titles('brass taps')).toEqual(['quote.txt'])

      // Under either of its labels, and under a label it is given later, for which its text is not fetched again.
      expect(invoice!.provenance.folder).toBe('Receipts')
      expect(await titles('path:receipts heron')).toEqual(['Invoice'])
      expect(await titles('path:inbox heron')).toEqual(['Invoice'])
      expect(await titles('path:chess heron')).toEqual([])
      expect((await engine.getMessage({ itemId: invoice!.itemId })).alsoIn).toEqual(['Inbox'])
      gmail.relabel(1, ['\\Inbox', 'Receipts', 'Clubs/Chess'])
      gmail.log = []
      await engine.rescanSource({ id: source.id })
      for (let i = 0; i < 200 && !(await titles('path:chess heron')).length; i++) await Bun.sleep(25)
      await settled()
      const [moved] = await hits('path:receipts heron')
      expect(moved).toMatchObject({ itemId: invoice!.itemId, provenance: { folder: 'Clubs/Chess' } })
      expect((await engine.getMessage({ itemId: moved!.itemId })).alsoIn).toEqual(['Inbox', 'Receipts'])
      expect(await titles('path:inbox heron')).toEqual(['Invoice'])
      expect(gmail.log.filter((c) => c.includes('BODY.PEEK'))).toEqual([])
    } finally {
      await engine.shutdown()
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})
