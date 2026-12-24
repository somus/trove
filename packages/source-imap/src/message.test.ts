import { describe, expect, test } from 'bun:test'
import type { FetchMessageObject, MessageStructureObject } from 'imapflow'
import { imap } from './plugin.ts'
import { itemId, itemsOf, linkFault, parseItemId, partsOf, visibleText } from './message.ts'

const leaf = (part: string, type: string, over: Partial<MessageStructureObject> = {}): MessageStructureObject => ({ part, type, size: 100, ...over }) as MessageStructureObject
const multi = (type: string, childNodes: MessageStructureObject[], part?: string): MessageStructureObject => ({ type, childNodes, ...(part ? { part } : {}) }) as MessageStructureObject

describe('the parts of a message', () => {
  test('a message of one part is its own text', () => {
    expect(partsOf({ type: 'text/plain', size: 10 } as MessageStructureObject)).toEqual({ body: { part: '1', html: false }, attachments: [] })
    expect(partsOf({ type: 'text/html', size: 10 } as MessageStructureObject)).toEqual({ body: { part: '1', html: true }, attachments: [] })
    expect(partsOf(undefined)).toEqual({ body: null, attachments: [] })
  })

  test('plain text is preferred to HTML, wherever each is', () => {
    const s = multi('multipart/mixed', [
      multi('multipart/alternative', [leaf('1.1', 'text/html'), leaf('1.2', 'text/plain')], '1'),
      leaf('2', 'application/pdf', { disposition: 'attachment', dispositionParameters: { filename: 'menu.pdf' }, size: 2048 }),
    ])
    expect(partsOf(s)).toEqual({ body: { part: '1.2', html: false }, attachments: [{ part: '2', name: 'menu.pdf', mime: 'application/pdf', size: 2048 }] })
  })

  test('a named part is an attachment however it is marked, a picture shown in the page is not', () => {
    const s = multi('multipart/related', [
      leaf('1', 'text/html'),
      leaf('2', 'image/png', { id: '<logo@x>', disposition: 'inline', dispositionParameters: { filename: 'logo.png' } }),
      leaf('3', 'application/pdf', { disposition: 'inline', parameters: { name: 'scan.pdf' } }),
      leaf('4', 'text/plain', { disposition: 'attachment' }),
      leaf('5', 'image/jpeg', { id: '<p@x>', disposition: 'attachment', dispositionParameters: { filename: 'photo.jpg' } }),
    ])
    expect(partsOf(s)).toEqual({
      body: { part: '1', html: true },
      attachments: [
        { part: '3', name: 'scan.pdf', mime: 'application/pdf', size: 100 },
        { part: '4', name: 'attachment', mime: 'text/plain', size: 100 },
        { part: '5', name: 'photo.jpg', mime: 'image/jpeg', size: 100 },
      ],
    })
  })

  test('a message sent along inside is a file, and its text is not this message\'s', () => {
    const s = multi('multipart/mixed', [leaf('1', 'text/plain'), { part: '2', type: 'message/rfc822', size: 900, childNodes: [leaf('2.1', 'text/plain')] } as MessageStructureObject])
    expect(partsOf(s)).toEqual({ body: { part: '1', html: false }, attachments: [{ part: '2', name: 'message.eml', mime: 'message/rfc822', size: 900 }] })
  })
})

describe('the items of a message', () => {
  const fetched = (over: Partial<FetchMessageObject> = {}): FetchMessageObject =>
    ({
      seq: 1,
      uid: 7,
      size: 5000,
      internalDate: new Date('2024-03-02T08:00:00Z'),
      envelope: {
        date: new Date('2024-03-01T10:00:00Z'),
        subject: ' Lunch on Friday ',
        messageId: '<abc+1@example.org>',
        from: [{ name: 'Priya Nair', address: 'priya@example.org' }],
        to: [{ name: '', address: 'me@example.org' }],
        cc: [{ name: 'Tom', address: 'tom@example.org' }],
      },
      bodyStructure: multi('multipart/mixed', [leaf('1', 'text/plain'), leaf('2', 'application/pdf', { disposition: 'attachment', dispositionParameters: { filename: 'menu.pdf' }, size: 2048 })]),
      ...over,
    }) as FetchMessageObject
  const box = { path: 'INBOX/Clubs', delimiter: '/', validity: '99' }

  test('a message is an item, and an attachment an item that came with it', () => {
    const [message, file, ...rest] = itemsOf(box, fetched(), { platform: 'linux' })
    expect(rest).toEqual([])
    expect(message).toEqual({
      id: 'm:99:7:INBOX/Clubs',
      version: '1',
      name: 'Lunch on Friday',
      trail: ['Inbox', 'Clubs'],
      collection: 'INBOX/Clubs',
      modifiedAt: Date.parse('2024-03-01T10:00:00Z'),
      size: 5000,
      mime: 'message/rfc822',
      author: { name: 'Priya Nair', address: 'priya@example.org' },
      recipients: [{ address: 'me@example.org' }, { name: 'Tom', address: 'tom@example.org' }],
      link: 'mid:abc%2B1%40example.org',
      content: 'text',
    })
    expect(file).toMatchObject({ id: 'a:99:7:2:INBOX/Clubs', name: 'menu.pdf', trail: ['Inbox', 'Clubs', 'Lunch on Friday'], parent: 'm:99:7:INBOX/Clubs', size: 2048, mime: 'application/pdf', content: 'file', author: { name: 'Priya Nair', address: 'priya@example.org' }, link: 'mid:abc%2B1%40example.org' })
  })

  test('Mail on a Mac opens its own kind of link', () => {
    expect(itemsOf(box, fetched(), { platform: 'darwin' })[0]!.link).toBe('message://%3Cabc%2B1%40example.org%3E')
  })

  test("an account's own link opens the message on its webmail, and the file that came with it too", () => {
    const link = 'https://mail.example.org/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show'
    const [message, file] = itemsOf(box, fetched(), { link, platform: 'darwin' })
    expect(message!.link).toBe('https://mail.example.org/?_task=mail&_mbox=INBOX%2FClubs&_uid=7&_action=show')
    expect(file!.link).toBe(message!.link)
    // A message with no ID still has a place in its mailbox, and none where the link asks for the ID.
    expect(itemsOf(box, fetched({ envelope: {} }), { link })[0]!.link).toBe(message!.link)
    expect(itemsOf(box, fetched({ envelope: {} }), { link: 'https://mail.example.org/m/{messageId}' })[0]!.link).toBeUndefined()
    expect(itemsOf(box, fetched(), { link: 'https://mail.example.org/m/{messageId}' })[0]!.link).toBe('https://mail.example.org/m/abc%2B1%40example.org')
  })

  test('a link that is not a web page of a named site, or opens one page for every message, is refused', () => {
    expect(linkFault('https://mail.example.org/?_mbox={mailbox}&_uid={uid}')).toBeNull()
    expect(linkFault('http://mail.example.org/{uid}')).toContain('https://')
    expect(linkFault('file:///tmp/{uid}')).toContain('https://')
    expect(linkFault('https://{mailbox}/{uid}')).toContain('https://')
    expect(linkFault('https://mail.example.org/inbox')).toContain('{uid}')
    expect(linkFault('https://mail.example.org/{uid}/{folder}')).toContain('no other braces')
    // What a preset fills in for the site is not a site.
    expect(linkFault('https://webmail.example.org/?_uid={uid}')).toContain('your webmail site')
  })

  test('every preset of the plugin gives a link that reads, once it names a site', () => {
    for (const p of imap.manifest.presets!) {
      if (p.values.link !== undefined) expect(linkFault(String(p.values.link).replace('webmail.example.org', 'mail.example.net'))).toBeNull()
      for (const key of Object.keys(p.values)) expect(imap.manifest.fields.map((f) => f.key)).toContain(key)
    }
    const gmail = String(imap.manifest.presets!.find((p) => p.id === 'gmail')!.values.link)
    expect(itemsOf(box, fetched(), { link: gmail, user: 'me@gmail.com' })[0]!.link).toBe('https://mail.google.com/mail/u/?authuser=me%40gmail.com#search/rfc822msgid%3Aabc%2B1%40example.org')
  })

  test('a message with little in its envelope is still an item', () => {
    const [m] = itemsOf({ path: 'Archive.2019', delimiter: '.', validity: '1' }, fetched({ envelope: {}, bodyStructure: leaf('1', 'text/html') }), { platform: 'linux' })
    expect(m).toEqual({ id: 'm:1:7:Archive.2019', version: '1', name: 'No subject', trail: ['Archive', '2019'], collection: 'Archive.2019', modifiedAt: Date.parse('2024-03-02T08:00:00Z'), size: 5000, mime: 'message/rfc822', content: 'file' })
  })

  test('an id is read back, with a colon in the name of the mailbox', () => {
    for (const ref of [{ validity: '99', uid: 7, part: null, path: 'Lists: dev' }, { validity: '99', uid: 7, part: '2.1', path: 'a:1:2:b' }]) expect(parseItemId(itemId(ref))).toEqual(ref)
    expect(parseItemId('m:99:x:INBOX')).toBeNull()
    expect(parseItemId('report.pdf')).toBeNull()
  })
})

describe('the words of a message', () => {
  test('what a reply quotes and its signature are left out', () => {
    const text = 'Friday works for me.\n\nShall I book?\n\nOn Mon, 1 Jan 2024 at 10:00, Tom <tom@example.org> wrote:\n> How about Friday?\n> Or Thursday.\n\n-- \nPriya Nair\nTreasurer'
    expect(visibleText(text)).toBe('Friday works for me.\n\nShall I book?')
  })

  test('a message that is all quotation keeps its words', () => {
    expect(visibleText('> a line someone sent on\n> and another')).toBe('> a line someone sent on\n> and another')
  })
})
