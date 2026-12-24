// The plugin against a real IMAP server: Dovecot in a container, which takes any user name with one password and
// keeps each user's mail apart. Needs Docker; run with TROVE_REAL_IMAP=1.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { ImapFlow } from 'imapflow'
import { type Change, type Item, type Session, SignInFailed, StaleCursor, Unreachable } from '@trove/core/source/plugin'
import { createEngine } from '@trove/core/engine'
import { FakeEmbedder } from '@trove/core/testing/fake-embedder'
import { imap } from './plugin.ts'

const enabled = process.env.TROVE_REAL_IMAP === '1'
const IMAGE = 'dovecot/dovecot:2.4.2@sha256:3fe299453447826694a42f7bb04b8ea12bc36bbc353fac154df05a0e7d6eaf48'
const PASSWORD = 'correct horse'

const docker = (...args: string[]) => {
  const p = Bun.spawnSync(['docker', ...args])
  if (p.exitCode !== 0) throw new Error(`docker ${args[0]} failed: ${p.stderr.toString()}`)
  return p.stdout.toString().trim()
}

describe.skipIf(!enabled)('mail over IMAP, against Dovecot', () => {
  let container = ''
  let port = 0
  let users = 0
  const dir = mkdtempSync(join(tmpdir(), 'trove-imap-'))
  const open: Array<{ close(): Promise<void> } | ImapFlow> = []

  beforeAll(async () => {
    container = docker('run', '-d', '--rm', '-e', `USER_PASSWORD=${PASSWORD}`, '-p', '127.0.0.1::31143', IMAGE)
    port = Number(docker('port', container, '31143').split('\n')[0]!.split(':').pop())
    // The port answers before Dovecot does.
    for (let i = 0; ; i++) {
      try {
        const probe = await direct('probe@example.org')
        await probe.logout()
        break
      } catch (err) {
        if (i === 50) throw err
        await Bun.sleep(200)
      }
    }
  }, 120_000)
  afterEach(async () => {
    for (const c of open.splice(0)) await ('logout' in c ? c.logout() : c.close()).catch(() => {})
  })
  afterAll(() => {
    if (container) docker('rm', '-f', container)
    rmSync(dir, { recursive: true, force: true })
  })

  /** A connection of the test's own, to put mail into the account and take it out. */
  async function direct(user: string): Promise<ImapFlow> {
    const c = new ImapFlow({ host: '127.0.0.1', port, secure: false, tls: { rejectUnauthorized: false }, auth: { user, pass: PASSWORD }, logger: false })
    c.on('error', () => {})
    await c.connect()
    open.push(c)
    // A new account has an inbox and nothing else.
    if (!(await c.list()).some((m) => m.path === 'Sent')) await c.mailboxCreate('Sent')
    return c
  }
  const newUser = () => `user${++users}@example.org`
  async function session(user: string, password = PASSWORD, link?: string): Promise<Session> {
    const s = await imap.open({ host: '127.0.0.1', port, user, ...(link ? { link } : {}) }, { password })
    open.push(s)
    return s
  }
  const mail = (n: number, body = `Body of message ${n}.`) =>
    [`From: Priya Nair <priya@example.org>`, `To: me@example.org`, `Subject: Message ${n}`, `Message-ID: <m${n}@example.org>`, `Date: ${new Date(Date.UTC(2024, 0, n, 10)).toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\r\n')
  const items = (changes: Change[]) => changes.flatMap((c) => ('item' in c ? [c.item] : []))
  const names = (changes: Change[]) => items(changes).map((i: Item) => i.name)
  const removed = (changes: Change[]) => changes.flatMap((c) => ('removed' in c ? [c.removed] : []))
  const into = () => mkdtempSync(join(dir, 'content-'))

  test('signing in finds the mailboxes, and leaves junk, trash and drafts unticked', async () => {
    const user = newUser()
    const d = await direct(user)
    for (const path of ['Clubs/Chess', 'Junk', 'Trash', 'Drafts']) await d.mailboxCreate(path)
    const s = await session(user)
    expect(s.account.label).toBe(user)
    const byId = new Map(s.account.collections.map((c) => [c.id, c]))
    expect(byId.get('INBOX')).toEqual({ id: 'INBOX', name: 'INBOX' })
    expect(byId.get('Clubs/Chess')).toEqual({ id: 'Clubs/Chess', name: 'Clubs/Chess' })
    for (const off of ['Junk', 'Trash', 'Drafts']) expect(byId.get(off)).toMatchObject({ offByDefault: true })
    expect(byId.get('Sent')?.offByDefault).toBeUndefined()
  })

  test('a wrong password is a refused sign-in, and a server that is not there is unreachable', async () => {
    await expect(session(newUser(), 'wrong')).rejects.toBeInstanceOf(SignInFailed)
    await expect(imap.open({ host: '127.0.0.1', port: 1, user: 'a' }, { password: 'b' })).rejects.toBeInstanceOf(Unreachable)
  })

  test('a first sync gives the newest mail first, a limit at a time, then says it is complete', async () => {
    const user = newUser()
    const d = await direct(user)
    for (let n = 1; n <= 5; n++) await d.append('INBOX', mail(n))
    await d.append('Sent', mail(6))
    const s = await session(user)
    const collections = ['Sent', 'INBOX']

    const first = await s.sync({ cursor: null, collections, limit: 3 })
    expect(names(first.changes)).toEqual(['Message 5', 'Message 4', 'Message 3'])
    expect(first).toMatchObject({ more: true })
    expect(first.complete).toBeUndefined()
    expect(items(first.changes)[0]).toMatchObject({ trail: ['Inbox'], collection: 'INBOX', author: { name: 'Priya Nair', address: 'priya@example.org' }, recipients: [{ address: 'me@example.org' }], modifiedAt: Date.UTC(2024, 0, 5, 10), content: 'text', mime: 'message/rfc822' })

    const second = await s.sync({ cursor: first.cursor, collections, limit: 3 })
    expect(names(second.changes)).toEqual(['Message 2', 'Message 1', 'Message 6'])
    expect(second).toMatchObject({ more: false, complete: true })

    const third = await s.sync({ cursor: second.cursor, collections, limit: 3 })
    expect(third).toEqual({ changes: [], cursor: second.cursor, more: false, complete: true })
  })

  test("an account's own link is on each message, and another link lists them again", async () => {
    const user = newUser()
    const d = await direct(user)
    await d.append('INBOX', mail(1))
    const link = 'https://mail.example.org/?_mbox={mailbox}&_uid={uid}'
    await expect(session(user, PASSWORD, 'http://mail.example.org/{uid}')).rejects.toThrow('https://')

    const plain = await session(user)
    const first = await plain.sync({ cursor: null, collections: ['INBOX'], limit: 10 })
    expect(items(first.changes)[0]!.link).toMatch(/^(mid:|message:)/)

    const web = await session(user, PASSWORD, link)
    await expect(web.sync({ cursor: first.cursor, collections: ['INBOX'], limit: 10 })).rejects.toBeInstanceOf(StaleCursor)
    const again = await web.sync({ cursor: null, collections: ['INBOX'], limit: 10 })
    const uid = items(again.changes)[0]!.id.split(':')[2]
    expect(items(again.changes)[0]!.link).toBe(`https://mail.example.org/?_mbox=INBOX&_uid=${uid}`)
    // The same link: nothing is listed again. Taken away: everything is.
    expect((await web.sync({ cursor: again.cursor, collections: ['INBOX'], limit: 10 })).changes).toEqual([])
    await expect(plain.sync({ cursor: again.cursor, collections: ['INBOX'], limit: 10 })).rejects.toBeInstanceOf(StaleCursor)
  })

  test('later syncs give what came and name what went', async () => {
    const user = newUser()
    const d = await direct(user)
    for (let n = 1; n <= 3; n++) await d.append('INBOX', mail(n))
    const s = await session(user)
    const first = await s.sync({ cursor: null, collections: ['INBOX'], limit: 100 })
    const second = items(first.changes).find((i) => i.name === 'Message 2')!

    await d.append('INBOX', mail(4))
    const lock = await d.getMailboxLock('INBOX')
    await d.messageDelete({ header: { 'message-id': '<m2@example.org>' } })
    lock.release()

    const next = await s.sync({ cursor: first.cursor, collections: ['INBOX'], limit: 100 })
    expect(names(next.changes)).toEqual(['Message 4'])
    expect(removed(next.changes)).toEqual([second.id])
    expect(next.complete).toBe(true)

    // The same from a new session, as after a restart: the cursor is all that is carried over.
    const again = await session(user)
    expect((await again.sync({ cursor: next.cursor, collections: ['INBOX'], limit: 100 })).changes).toEqual([])
  })

  test('a mailbox that is unticked takes its mail with it', async () => {
    const user = newUser()
    const d = await direct(user)
    await d.append('INBOX', mail(1))
    await d.append('Sent', mail(2))
    const s = await session(user)
    const first = await s.sync({ cursor: null, collections: ['INBOX', 'Sent'], limit: 100 })
    const sent = items(first.changes).find((i) => i.collection === 'Sent')!
    const next = await s.sync({ cursor: first.cursor, collections: ['INBOX'], limit: 100 })
    expect(next.changes).toEqual([{ removed: sent.id }])
    expect(JSON.parse(next.cursor).boxes.Sent).toBeUndefined()
  })

  test('a mailbox made again on the server makes the cursor stale', async () => {
    const user = newUser()
    const d = await direct(user)
    await d.mailboxCreate('Lists')
    await d.append('Lists', mail(1))
    const s = await session(user)
    const first = await s.sync({ cursor: null, collections: ['Lists'], limit: 100 })
    await d.mailboxDelete('Lists')
    await d.mailboxCreate('Lists')
    await d.append('Lists', mail(2))
    await expect(s.sync({ cursor: first.cursor, collections: ['Lists'], limit: 100 })).rejects.toBeInstanceOf(StaleCursor)
    await expect(s.sync({ cursor: 'not a cursor', collections: ['Lists'], limit: 100 })).rejects.toBeInstanceOf(StaleCursor)
    expect(names((await s.sync({ cursor: null, collections: ['Lists'], limit: 100 })).changes)).toEqual(['Message 2'])
  })

  test('the text of a reply comes without what it quotes, in whatever it was written', async () => {
    const user = newUser()
    const d = await direct(user)
    const body = Buffer.from('Vendredi me va très bien.\r\n\r\nOn Mon, 1 Jan 2024 at 10:00, Tom <tom@example.org> wrote:\r\n> Vendredi ?\r\n', 'latin1').toString('base64')
    await d.append('INBOX', ['From: Priya <priya@example.org>', 'Subject: =?iso-8859-1?Q?D=E9jeuner?=', 'Message-ID: <fr@example.org>', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=iso-8859-1', 'Content-Transfer-Encoding: base64', '', body, ''].join('\r\n'))
    const s = await session(user)
    const [item] = items((await s.sync({ cursor: null, collections: ['INBOX'], limit: 10 })).changes)
    expect(item).toMatchObject({ name: 'Déjeuner', content: 'text' })
    expect(await s.content(item!.id, into())).toEqual({ text: 'Vendredi me va très bien.' })
  })

  test('a message of HTML alone is handed over as a page, and an attachment as its file', async () => {
    const user = newUser()
    const d = await direct(user)
    const pdf = Buffer.from('%PDF-1.4 not really a pdf, but these bytes exactly')
    await d.append(
      'INBOX',
      [
        'From: Shop <shop@example.org>',
        'Subject: Your receipt',
        'Message-ID: <r@example.org>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary=b',
        '',
        '--b',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<p>Thank you for your <b>order</b>.</p>',
        '--b',
        'Content-Type: application/pdf; name="../../receipt 42.pdf"',
        'Content-Disposition: attachment; filename="../../receipt 42.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        pdf.toString('base64'),
        '--b--',
        '',
      ].join('\r\n'),
    )
    const s = await session(user)
    const [message, file] = items((await s.sync({ cursor: null, collections: ['INBOX'], limit: 10 })).changes)
    expect(message).toMatchObject({ name: 'Your receipt', content: 'file' })
    expect(file).toMatchObject({ name: '../../receipt 42.pdf', parent: message!.id, trail: ['Inbox', 'Your receipt'], mime: 'application/pdf', content: 'file' })

    const page = into()
    const html = (await s.content(message!.id, page)) as { file: string }
    expect(html.file).toBe(join(page, 'message.html'))
    expect(readFileSync(html.file, 'utf8')).toContain('<p>Thank you for your <b>order</b>.</p>')

    // The sender's name for the file cannot put it outside the folder trove gave.
    const folder = into()
    const got = (await s.content(file!.id, folder)) as { file: string }
    expect(got.file).toBe(join(folder, 'receipt 42.pdf'))
    expect(readdirSync(folder)).toEqual([basename(got.file)])
    expect(readFileSync(got.file).equals(pdf)).toBe(true)
  })

  test('content of a message that is gone is an error, not empty text', async () => {
    const user = newUser()
    const d = await direct(user)
    await d.append('INBOX', mail(1))
    const s = await session(user)
    const [item] = items((await s.sync({ cursor: null, collections: ['INBOX'], limit: 10 })).changes)
    const lock = await d.getMailboxLock('INBOX')
    await d.messageDelete('1:*')
    lock.release()
    await expect(s.content(item!.id, into())).rejects.toThrow('no longer in INBOX')
    await expect(s.content('report.pdf', into())).rejects.toThrow('not an item of this account')
  })

  test('while watched, new mail is reported without being asked for', async () => {
    const user = newUser()
    const d = await direct(user)
    await d.append('Sent', mail(1))
    const s = await session(user)
    let reports = 0
    s.watch!(() => reports++)
    const first = await s.sync({ cursor: null, collections: ['INBOX', 'Sent'], limit: 10 })
    // The session's own reading reported nothing.
    expect(reports).toBe(0)
    await d.append('INBOX', mail(2))
    for (let i = 0; i < 100 && reports === 0; i++) await Bun.sleep(100)
    expect(reports).toBeGreaterThan(0)
    expect(names((await s.sync({ cursor: first.cursor, collections: ['INBOX', 'Sent'], limit: 10 })).changes)).toEqual(['Message 2'])
  })

  test('a connection that drops is unreachable, and a new session carries on from the cursor', async () => {
    const user = newUser()
    const d = await direct(user)
    await d.append('INBOX', mail(1))
    const s = await session(user)
    const first = await s.sync({ cursor: null, collections: ['INBOX'], limit: 10 })
    docker('exec', container, 'doveadm', 'kick', user)
    await Bun.sleep(300)
    await expect(s.sync({ cursor: first.cursor, collections: ['INBOX'], limit: 10 })).rejects.toBeInstanceOf(Unreachable)
    const d2 = await direct(user)
    await d2.append('INBOX', mail(2))
    const again = await session(user)
    expect(names((await again.sync({ cursor: first.cursor, collections: ['INBOX'], limit: 10 })).changes)).toEqual(['Message 2'])
  })

  test('the engine reads an account: mail is found by its words, replies without what they quote, attachments by theirs', async () => {
    const user = newUser()
    const d = await direct(user)
    await d.append('INBOX', mail(1, 'The plumber comes on Thursday.'))
    await d.append('INBOX', mail(2, ['Thursday works for me.', '', 'On Monday Priya wrote:', '> The quoted walrus never shows up in search.'].join('\r\n')))
    await d.append(
      'INBOX',
      [
        'From: Priya Nair <priya@example.org>', 'To: me@example.org', 'Subject: Invoice attached', 'Message-ID: <m3@example.org>', `Date: ${new Date(Date.UTC(2024, 0, 3, 10)).toUTCString()}`,
        'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b', '',
        '--b', 'Content-Type: text/html; charset=utf-8', '', '<html><body><p>Please find the <b>pelican</b> invoice.</p></body></html>',
        '--b', 'Content-Type: text/plain; name="invoice.txt"', 'Content-Disposition: attachment; filename="invoice.txt"', '', 'Total due: forty-two heron feathers.',
        '--b--', '',
      ].join('\r\n'),
    )
    const dataDir = mkdtempSync(join(dir, 'data-'))
    const engine = await createEngine({ dataDir, embedder: new FakeEmbedder(), volumes: { info: async () => { throw new Error('no folders') }, listMounted: async () => [], watch: () => ({ stop() {} }) }, power: null, secrets: null, plugins: [imap], log: () => {} })
    open.push({ close: () => engine.shutdown() })
    const settled = async () => {
      for (let i = 0; ; i++) {
        const s = await engine.status()
        if (!s.indexing.active && s.stats.pending === 0) return s
        if (i === 300) throw new Error(`indexing did not settle: ${JSON.stringify(s.stats)}`)
        await Bun.sleep(50)
      }
    }
    const titles = async (query: string) => (await engine.search({ query, limit: 20 })).hits.map((h) => h.title).sort()

    await expect(engine.addAccount({ plugin: 'imap', fields: { host: '127.0.0.1', port, user, password: 'wrong' } })).rejects.toThrow()
    const source = await engine.addAccount({ plugin: 'imap', fields: { host: '127.0.0.1', port, user, password: PASSWORD } })
    expect(source.name).toBe(user)
    const status = await settled()
    expect(status.sources[0]).toMatchObject({ items: 4, indexed: 4, errors: 0, state: 'idle' })
    expect(await titles('plumber')).toEqual(['Message 1'])
    expect(await titles('walrus')).toEqual([])
    // The page of a message with no plain text, and the file that came with it.
    expect(await titles('pelican')).toEqual(['Invoice attached'])
    expect(await titles('heron feathers')).toEqual(['invoice.txt'])
    expect(readdirSync(join(dataDir, 'fetched'))).toEqual([])

    // What came and went is found when the server says so, without being asked.
    await d.append('INBOX', mail(4, 'The gardener comes on Friday.'))
    const lock = await d.getMailboxLock('INBOX')
    await d.messageDelete('1', { uid: true })
    lock.release()
    for (let i = 0; i < 200 && !(await titles('gardener')).length; i++) await Bun.sleep(100)
    expect(await titles('gardener')).toEqual(['Message 4'])
    await engine.rescanSource({ id: source.id })
    await settled()
    expect(await titles('plumber')).toEqual([])
  }, 60_000)
})
