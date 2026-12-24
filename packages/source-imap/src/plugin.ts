// Mail over IMAP as a source of items (packages/core/src/source/plugin.ts). A message is an item, and each attachment an item that came
// with it. Only envelopes and structures are fetched to list a mailbox; a body or an attachment is fetched when its
// content is asked for.
import { createWriteStream } from 'node:fs'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ImapFlow, type ListResponse } from 'imapflow'
import { type Change, type Collection, type Content, type Session, SignInFailed, SOURCE_API, type SourcePlugin, StaleCursor, type SyncRequest, type SyncResult, Unreachable } from '@trove/core/source/plugin'
import { itemId, itemsOf, linkFault, parseItemId, partsOf, visibleText, webLink, YOUR_SITE } from './message.ts'
import { formatUids, parseUids } from './uids.ts'

/** Mailboxes left out unless ticked: junk, deleted mail and drafts, and the views that repeat mail held elsewhere. */
const OFF_BY_DEFAULT = new Set(['\\Junk', '\\Trash', '\\Drafts', '\\All', '\\Flagged'])

/** The most text read from one message: past this it is a file someone pasted, not something they wrote. */
const MAX_TEXT_BYTES = 20_000_000

/** What the cursor holds for a mailbox. */
interface BoxState {
  /** UIDVALIDITY as it was: when it differs, the UIDs below name other messages. */
  v: string
  /** UIDNEXT and the count of messages when the mailbox was last read: both unchanged means nothing came or went. */
  next: number
  /** The UIDs trove has been given, as a sequence set. */
  known: string
}
interface Cursor {
  boxes: Record<string, BoxState>
}

function readCursor(cursor: string | null): Cursor {
  if (cursor === null) return { boxes: {} }
  try {
    const c = JSON.parse(cursor) as Cursor
    for (const b of Object.values(c.boxes)) parseUids(b.known)
    return c
  } catch {
    throw new StaleCursor('the cursor cannot be read')
  }
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|::1)$/i

function connect(host: string, port: number, user: string, pass: string): ImapFlow {
  // A bridge on this machine (Proton's, a test server) has a certificate no authority signed, and nothing between
  // trove and it to protect the password from.
  const local = LOOPBACK.test(host)
  const client = new ImapFlow({
    host,
    port,
    secure: port === 993,
    // Anywhere else the password never goes over a connection that is not encrypted.
    ...(port !== 993 && !local ? { doSTARTTLS: true } : {}),
    ...(local ? { tls: { rejectUnauthorized: false } } : {}),
    auth: { user, pass },
    logger: false,
    // How soon after a call the wait for what the server reports starts again.
    autoIdleDelay: 1000,
  })
  // Without a listener a dropped connection would be an uncaught error. The call in flight fails by itself.
  client.on('error', () => {})
  return client
}

/** Sign-in refusals and lost connections as the interface names them; anything else is a fault and stays itself. */
function named(err: unknown): unknown {
  const e = err as { authenticationFailed?: boolean; code?: string; message?: string; responseText?: string; response?: unknown }
  if (err instanceof StaleCursor || err instanceof SignInFailed || err instanceof Unreachable) return err
  if (e.authenticationFailed) {
    // The library's own message is "Command failed". What the server said is kept: some say an app password is needed.
    const said = e.responseText ?? (typeof e.response === 'string' ? e.response : '')
    return new SignInFailed(`the server refused the user name or password${said ? ` (${said.trim()})` : ''}`)
  }
  if (e.code && /^(NoConnection|EConnectionClosed|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE|ConnectTimeout|GreetingTimeout|UpgradeTimeout|ETIMEOUT)$/.test(e.code)) return new Unreachable(e.message ?? e.code)
  return err
}

const selectable = (m: ListResponse) => !m.flags.has('\\Noselect') && !m.flags.has('\\NonExistent')

export const imap: SourcePlugin = {
  manifest: {
    id: 'imap',
    name: 'Mail (IMAP)',
    api: SOURCE_API,
    fields: [
      { key: 'host', type: 'text', label: 'Server', placeholder: 'imap.example.org' },
      { key: 'port', type: 'number', label: 'Port', default: 993 },
      { key: 'user', type: 'text', label: 'User name', placeholder: 'you@example.org' },
      { key: 'password', type: 'secret', label: 'Password or app password' },
      { key: 'link', type: 'text', label: 'Webmail link to a message', placeholder: 'https://mail.example.org/?_mbox={mailbox}&_uid={uid}', optional: true },
    ],
    // In the order of their names. Each host is the one its provider documents for IMAP over TLS on 993.
    presets: [
      { id: 'fastmail', name: 'Fastmail', values: { host: 'imap.fastmail.com', port: 993 } },
      // Gmail has no address for a message by what IMAP knows of it: a search for the one message is the nearest.
      { id: 'gmail', name: 'Gmail', values: { host: 'imap.gmail.com', port: 993, link: 'https://mail.google.com/mail/u/?authuser={user}#search/rfc822msgid%3A{messageId}' } },
      { id: 'icloud', name: 'iCloud', values: { host: 'imap.mail.me.com', port: 993 } },
      { id: 'mailbox', name: 'mailbox.org', values: { host: 'imap.mailbox.org', port: 993 } },
      // Proton's mail is read through its Bridge on this machine: the user name and password are the ones Bridge shows.
      { id: 'proton', name: 'Proton Bridge', values: { host: '127.0.0.1', port: 1143 } },
      // Its webmail is Roundcube, at one address for everyone.
      { id: 'purelymail', name: 'Purelymail', values: { host: 'imap.purelymail.com', port: 993, link: 'https://inbox.purelymail.com/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show' } },
      { id: 'roundcube', name: 'Roundcube', values: { port: 993, link: `https://${YOUR_SITE}/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show` } },
      { id: 'yahoo', name: 'Yahoo', values: { host: 'imap.mail.yahoo.com', port: 993 } },
    ],
    watches: true,
  },

  webLink: (item, config) => (typeof config.link === 'string' && config.link ? webLink(config.link, String(config.user ?? ''), item) : undefined),

  async open(config, secrets): Promise<Session> {
    const user = String(config.user ?? '')
    const link = typeof config.link === 'string' && config.link ? config.link : undefined
    const fault = link ? linkFault(link) : null
    // Said before the server is asked: a wrong link is not a refused sign-in.
    if (fault) throw new Error(fault)
    const client = connect(String(config.host ?? ''), Number(config.port ?? 993), user, secrets.password ?? '')
    let boxes: Map<string, ListResponse>
    try {
      await client.connect()
      boxes = new Map((await client.list()).filter(selectable).map((m) => [m.path, m]))
    } catch (err) {
      client.close()
      throw named(err)
    }
    const collections = [...boxes.values()].map((m): Collection => ({ id: m.path, name: m.path.split(m.delimiter || '/').join('/'), ...(m.specialUse && OFF_BY_DEFAULT.has(m.specialUse) ? { offByDefault: true } : {}) }))

    let changed: (() => void) | null = null
    /** A call of this session is using the connection: what the server reports meanwhile is the call's own doing. */
    let busy = false
    const notice = () => {
      if (!busy) changed?.()
    }
    client.on('exists', notice)
    client.on('expunge', notice)

    /**
     * Runs one call. While watched, it leaves the inbox selected, so the server reports new mail while nothing is
     * asked. Otherwise it leaves none selected: a server may drop a connection whose selected mailbox is deleted.
     */
    async function call<T>(fn: () => Promise<T>): Promise<T> {
      busy = true
      try {
        const result = await fn()
        if (changed && boxes.has('INBOX')) {
          if (!client.mailbox || client.mailbox.path !== 'INBOX') await client.mailboxOpen('INBOX', { readOnly: true })
        } else if (client.mailbox) await client.mailboxClose()
        return result
      } catch (err) {
        throw named(err)
      } finally {
        busy = false
      }
    }

    /** With one mailbox selected read-only. */
    async function inBox<T>(path: string, fn: (validity: string) => Promise<T>): Promise<T> {
      const lock = await client.getMailboxLock(path, { readOnly: true })
      try {
        return await fn(String(client.mailbox ? client.mailbox.uidValidity : ''))
      } finally {
        lock.release()
      }
    }

    async function sync(request: SyncRequest): Promise<SyncResult> {
      const state = readCursor(request.cursor)
      const changes: Change[] = []
      // The server is not asked about a mailbox that is selected: its counts would be those of when it was selected.
      if (client.mailbox) await client.mailboxClose()
      boxes = new Map((await client.list()).filter(selectable).map((m) => [m.path, m]))
      const wanted = request.collections.filter((path) => boxes.has(path))

      // A mailbox that was unticked, or is gone from the account: trove forgets what it held.
      for (const [path, box] of Object.entries(state.boxes)) {
        if (wanted.includes(path)) continue
        for (const uid of parseUids(box.known)) changes.push({ removed: itemId({ validity: box.v, uid, part: null, path }) })
        delete state.boxes[path]
      }

      let left = request.limit
      let more = false
      // The inbox first: it is what a person looks for first.
      for (const path of wanted.sort((a, b) => Number(b === 'INBOX') - Number(a === 'INBOX'))) {
        const status = await client.status(path, { messages: true, uidNext: true, uidValidity: true })
        // Removed since the list was read: the next sync sees it gone.
        if (!status) continue
        const validity = String(status.uidValidity)
        const was = state.boxes[path]
        if (was && was.v !== validity) throw new StaleCursor(`${path} was made again on the server`)
        const known = new Set(was ? parseUids(was.known) : [])
        if (was && was.next === status.uidNext && known.size === status.messages) continue
        if (left <= 0) {
          more = true
          continue
        }
        await inBox(path, async () => {
          const present = new Set((await client.search({ all: true }, { uid: true })) || [])
          for (const uid of known) {
            if (present.has(uid)) continue
            known.delete(uid)
            changes.push({ removed: itemId({ validity, uid, part: null, path }) })
          }
          // The newest first, so a first sync of years of mail is useful from its first answer.
          const missing = [...present].filter((uid) => !known.has(uid)).sort((a, b) => b - a)
          const take = missing.slice(0, left)
          if (take.length) {
            const box = { path, delimiter: boxes.get(path)!.delimiter, validity }
            const found = await client.fetchAll(formatUids(take), { uid: true, envelope: true, bodyStructure: true, internalDate: true, size: true }, { uid: true })
            for (const m of found.sort((a, b) => b.uid - a.uid)) {
              for (const item of itemsOf(box, m)) changes.push({ item })
              known.add(m.uid)
            }
          }
          left -= take.length
          if (missing.length > take.length) more = true
        })
        // UIDNEXT as it was before the mailbox was read: mail that came while it was read is found next time.
        state.boxes[path] = { v: validity, next: status.uidNext ?? 0, known: formatUids(known) }
      }
      return { changes, cursor: JSON.stringify(state), more, ...(more ? {} : { complete: true }) }
    }

    async function content(id: string, into: string): Promise<Content> {
      const ref = parseItemId(id)
      if (!ref) throw new Error(`not an item of this account: ${id}`)
      return inBox(ref.path, async (validity) => {
        if (validity !== ref.validity) throw new Error(`${ref.path} was made again on the server`)
        const uid = String(ref.uid)
        if (ref.part !== null) {
          const got = await client.download(uid, ref.part, { uid: true })
          if (!got.content) throw new Error(`the message is no longer in ${ref.path}`)
          // The name is the sender's: only its last part is used, so it cannot name a place outside the folder.
          const file = join(into, basename((got.meta.filename || 'attachment').replaceAll('\\', '/')) || 'attachment')
          await pipeline(got.content, createWriteStream(file))
          return { file }
        }
        const m = await client.fetchOne(uid, { uid: true, bodyStructure: true }, { uid: true })
        if (!m) throw new Error(`the message is no longer in ${ref.path}`)
        const { body } = partsOf(m.bodyStructure)
        if (!body) return { text: '' }
        const got = await client.download(uid, body.part, { uid: true, maxBytes: MAX_TEXT_BYTES })
        if (!got.content) throw new Error(`the message is no longer in ${ref.path}`)
        // A message with no plain text is handed over as the page it is: trove reads HTML files already.
        if (body.html) {
          const file = join(into, 'message.html')
          await pipeline(got.content, createWriteStream(file))
          return { file }
        }
        const chunks: Buffer[] = []
        for await (const chunk of got.content) chunks.push(chunk as Buffer)
        return { text: visibleText(Buffer.concat(chunks).toString('utf8')) }
      })
    }

    return {
      account: { label: user, collections },
      sync: (request) => call(() => sync(request)),
      content: (id, into) => call(() => content(id, into)),
      watch(fn) {
        changed = fn
      },
      async close() {
        changed = null
        await client.logout().catch(() => client.close())
      },
    }
  },
}
