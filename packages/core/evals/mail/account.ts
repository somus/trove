// The mail of the person whose files are in evals/corpus, as an account held in memory: no server is asked.
import { FakeAccount } from '../../src/testing/fake-plugin.ts'
import type { Person } from '../../src/source/plugin.ts'
import type { SearchHit } from '../../src/types.ts'

interface Message {
  id: string
  /** The mailbox and those it is in: 'Inbox/Work'. */
  mailbox: string
  date: string
  /** 'Name <address>' */
  from: string
  to: string[]
  subject: string
  body: string[]
  attachments?: Array<{ name: string; text: string[] }>
}

function person(s: string): Person {
  const m = /^(.+) <(.+)>$/.exec(s)
  if (!m) throw new Error(`not a name and an address: ${s}`)
  return { name: m[1]!, address: m[2]! }
}

/** Items as packages/source-imap makes them of a mailbox: the message, then each attachment under its subject. */
export async function mailAccount(): Promise<FakeAccount> {
  const messages = (await Bun.file(new URL('messages.json', import.meta.url)).json()) as Message[]
  const account = new FakeAccount()
  account.collections = [...new Set(messages.map((m) => m.mailbox))].map((id) => ({ id, name: id, ...(id === 'Junk' ? { offByDefault: true } : {}) }))
  for (const m of messages) {
    const trail = m.mailbox.split('/')
    const shared = {
      // Of the message as it is written here, so an index kept from an earlier run reads an edited one again.
      version: Bun.hash(JSON.stringify(m)).toString(36),
      collection: m.mailbox,
      modifiedAt: Date.parse(m.date),
      author: person(m.from),
      recipients: m.to.map(person),
      link: `mid:${m.id}`,
    }
    account.put(m.id, { ...shared, name: m.subject, trail, mime: 'message/rfc822', text: m.body.join('\n') })
    for (const a of m.attachments ?? []) account.put(`${m.id}/${a.name}`, { ...shared, name: a.name, trail: [...trail, m.subject], parent: m.id, file: { name: a.name, body: a.text.join('\n') } })
  }
  return account
}

/** What `expect` calls a hit from the account: mail/<id>, and mail/<id>/<name> for an attachment. */
export function mailPath(h: SearchHit): string | null {
  if (!h.link?.startsWith('mid:')) return null
  const id = `mail/${h.link.slice(4)}`
  return h.kind === 'message' ? id : `${id}/${h.title}`
}
