// What a message in a mailbox is to trove: the items it makes, which of its parts is its text, and the text of a
// reply without what it quotes. Nothing here talks to a server.
import EmailReplyParser from 'email-reply-parser'
import type { FetchMessageObject, MessageAddressObject, MessageStructureObject } from 'imapflow'
import type { Item, Person } from '@trove/core/source/plugin'

/** Raised when a message would be read differently, so that every one is read again. */
const VERSION = '1'

export interface ItemRef {
  /** The mailbox's UIDVALIDITY: a UID names a message only while this holds. */
  validity: string
  uid: number
  /** The part of the message an attachment is, null for the message. */
  part: string | null
  path: string
}

// The path comes last: it is the one field that may hold a colon.
export const itemId = (r: ItemRef): string => (r.part === null ? `m:${r.validity}:${r.uid}:${r.path}` : `a:${r.validity}:${r.uid}:${r.part}:${r.path}`)

export function parseItemId(id: string): ItemRef | null {
  const m = /^m:(\d+):(\d+):(.*)$/s.exec(id)
  if (m) return { validity: m[1]!, uid: Number(m[2]), part: null, path: m[3]! }
  const a = /^a:(\d+):(\d+):([\d.]+):(.*)$/s.exec(id)
  return a ? { validity: a[1]!, uid: Number(a[2]), part: a[3]!, path: a[4]! } : null
}

export interface Parts {
  /** The part that is the message's words: its plain text, or its HTML when it has no plain text. */
  body: { part: string; html: boolean } | null
  attachments: Array<{ part: string; name: string; mime: string; size?: number }>
}

export function partsOf(structure: MessageStructureObject | undefined): Parts {
  const parts: Parts = { body: null, attachments: [] }
  let html: string | null = null
  const walk = (node: MessageStructureObject) => {
    // A message with one part does not number it.
    const part = node.part ?? '1'
    const type = node.type.toLowerCase()
    const name = node.dispositionParameters?.filename ?? node.parameters?.name
    // A message sent along inside this one is a file of its own, not more of this one's text.
    if (type === 'message/rfc822' && node.part) return void parts.attachments.push({ part, name: name ?? 'message.eml', mime: type, ...(node.size === undefined ? {} : { size: node.size }) })
    if (node.childNodes?.length) return node.childNodes.forEach(walk)
    const attached = node.disposition?.toLowerCase() === 'attachment'
    // A picture the HTML shows in place (a logo, a signature) is part of how the message looks.
    const shownInPlace = type.startsWith('image/') && node.id !== undefined && !attached
    if (attached || (name && !shownInPlace)) return void parts.attachments.push({ part, name: name ?? 'attachment', mime: type, ...(node.size === undefined ? {} : { size: node.size }) })
    if (type === 'text/plain') parts.body ??= { part, html: false }
    else if (type === 'text/html') html ??= part
  }
  if (structure) walk(structure)
  if (!parts.body && html !== null) parts.body = { part: html, html: true }
  return parts
}

const person = (a: MessageAddressObject): Person => ({ ...(a.name ? { name: a.name } : {}), ...(a.address ? { address: a.address } : {}) })

/** What an account's own link to a message may hold, each filled in as part of an address. */
const PLACES = /\{(mailbox|uid|messageId|user)\}/g

/** The site in the link a preset fills in for webmail that everyone hosts at an address of their own. */
export const YOUR_SITE = 'webmail.example.org'

/** Why a link given for an account cannot be used, or null. It is opened by the system, so only a web page is taken. */
export function linkFault(template: string): string | null {
  if (!/^https:\/\/[^/{}]+\//.test(template)) return 'the link must start with https:// and the name of the site'
  if (template.startsWith(`https://${YOUR_SITE}/`)) return `the link still has ${YOUR_SITE} where the name of your webmail site goes`
  if (!template.includes('{uid}') && !template.includes('{messageId}')) return 'the link must hold {uid} or {messageId}, or every message would open the same page'
  return /[{}]/.test(template.replace(PLACES, '')) ? 'the link may hold {mailbox}, {uid}, {messageId} and {user}, and no other braces' : null
}

/** The message's own address, the same on every system: a mail application is told it in its own form where it is opened. */
function linkTo(messageId: string | undefined): string | undefined {
  const id = messageId?.trim().replace(/^<|>$/g, '')
  return id ? `mid:${encodeURIComponent(id)}` : undefined
}

/**
 * The page of the account's webmail that shows an item, from the link the account was given. Made when a result is
 * shown and not when it is listed, so it follows the account's settings as they are.
 */
export function webLink(template: string, user: string, item: { id: string; link?: string }): string | undefined {
  const ref = parseItemId(item.id)
  if (!ref || linkFault(template)) return undefined
  const messageId = item.link?.startsWith('mid:') ? decodeURIComponent(item.link.slice(4)) : ''
  if (!messageId && template.includes('{messageId}')) return undefined
  const values: Record<string, string> = { mailbox: ref.path, uid: String(ref.uid), messageId, user }
  return template.replace(PLACES, (_, place: string) => encodeURIComponent(values[place]!))
}

/**
 * The message as an item, then each of its attachments as an item that came with it. `shownIn`: the mailbox of its
 * trail, where that is not the one it is read from. `also`: the other mailboxes it is in.
 */
export function itemsOf(box: { path: string; delimiter: string; validity: string }, m: FetchMessageObject, shownIn = box.path, also: string[] = []): Item[] {
  const ref = { validity: box.validity, uid: m.uid, path: box.path }
  const trailOf = (path: string) => path.split(box.delimiter || '/').map((part, i) => (i === 0 && part.toUpperCase() === 'INBOX' ? 'Inbox' : part))
  const trail = trailOf(shownIn)
  const parts = partsOf(m.bodyStructure)
  const name = m.envelope?.subject?.trim() || 'No subject'
  // A Date header that cannot be read comes as a date that is no time: the server's own time of arrival stands in.
  const time = [m.envelope?.date, m.internalDate].map((d) => (d ? new Date(d).getTime() : Number.NaN)).find((t) => !Number.isNaN(t)) ?? 0
  const from = m.envelope?.from?.[0]
  const recipients = [...(m.envelope?.to ?? []), ...(m.envelope?.cc ?? [])].map(person)
  const link = linkTo(m.envelope?.messageId)
  const shared = {
    version: VERSION,
    collection: shownIn,
    modifiedAt: time,
    ...(from ? { author: person(from) } : {}),
    ...(recipients.length ? { recipients } : {}),
    ...(link ? { link } : {}),
  }
  const message: Item = {
    ...shared,
    id: itemId({ ...ref, part: null }),
    name,
    trail,
    ...(also.length ? { also: also.map(trailOf) } : {}),
    ...(m.size === undefined ? {} : { size: m.size }),
    mime: 'message/rfc822',
    content: parts.body ? (parts.body.html ? 'file' : 'text') : 'none',
  }
  return [
    message,
    ...parts.attachments.map((a): Item => ({
      ...shared,
      id: itemId({ ...ref, part: a.part }),
      name: a.name,
      trail: [...trail, name],
      ...(also.length ? { also: also.map((path) => [...trailOf(path), name]) } : {}),
      ...(a.size === undefined ? {} : { size: a.size }),
      mime: a.mime,
      parent: message.id,
      content: 'file',
    })),
  ]
}

/**
 * The words the sender wrote, without a signature, and apart from them the earlier messages a reply quotes. Only the
 * first is indexed.
 */
export function visibleText(text: string): { text: string; quoted?: string } {
  const read = new EmailReplyParser().read(text)
  const visible = read.getVisibleText().trim()
  // Nothing left: all of it was taken for a quotation, as when a message is only one that was sent on.
  if (!visible) return { text: text.trim() }
  const quoted = read.getFragments().filter((f) => f.isQuoted()).map((f) => f.getContent().trim()).filter(Boolean).join('\n\n')
  return { text: visible, ...(quoted ? { quoted } : {}) }
}
