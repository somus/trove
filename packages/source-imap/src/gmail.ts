// How Gmail's labels stand for mailboxes. Gmail shows each label as a mailbox and holds every message, but for junk
// and deleted mail, once in All Mail (https://developers.google.com/workspace/gmail/imap/imap-extensions). So All
// Mail alone is read, and a message's labels say which mailboxes it is in. Nothing here talks to a server.
import type { ListResponse } from 'imapflow'

/** The label a message carries for a mailbox of Gmail's own, where the two are not named alike. */
const ATTRIBUTE: Record<string, string> = { '\\Draft': '\\Drafts', '\\Starred': '\\Flagged', '\\Spam': '\\Junk', Important: '\\Important' }

/** Mailboxes that mark mail kept elsewhere: a message in these alone is archived. */
const VIEWS = ['\\Flagged', '\\Important']
const OFF_BY_DEFAULT = ['\\Junk', '\\Trash', '\\Drafts', ...VIEWS]
/** What All Mail leaves out, so each is read by itself. */
const APART = ['\\Junk', '\\Trash']
const SYSTEM = ['\\Sent', '\\Drafts', ...APART]

export interface Gmail {
  /** The path of All Mail, whose name follows the account's language. */
  all: string
  offByDefault(path: string): boolean
  /** The mailbox is not in All Mail and is read by itself. */
  apart(path: string): boolean
  /**
   * The mailboxes a message of All Mail is in, of the ones that are read: the one it is shown in, then the others.
   * None when none of its mailboxes is read. A label the user made comes before the inbox, so that archiving a
   * message does not move it.
   */
  mailboxesOf(labels: Iterable<string>, read: Set<string>): string[]
}

/** Null when the server is not Gmail, or the account does not show All Mail over IMAP: each mailbox is read then. */
export function gmailOf(capabilities: { has(name: string): boolean }, boxes: Iterable<ListResponse>): Gmail | null {
  if (!capabilities.has('X-GM-EXT-1')) return null
  const flags = new Map([...boxes].map((m) => [m.path, m.flags]))
  const withFlag = (flag: string) => [...flags].find(([, f]) => f.has(flag))?.[0]
  const all = withFlag('\\All')
  if (all === undefined) return null
  const has = (path: string, list: string[]) => list.some((flag) => flags.get(path)?.has(flag))
  const order = (path: string) => (path === all ? 4 : has(path, VIEWS) ? 3 : has(path, SYSTEM) ? 2 : path === 'INBOX' ? 1 : 0)
  const pathOf = (label: string): string | undefined => {
    if (label === '\\Inbox') return 'INBOX'
    const flag = ATTRIBUTE[label] ?? label
    // A label kept out of IMAP has no mailbox, and says nothing about where the message is.
    return flag.startsWith('\\') ? withFlag(flag) : flags.has(label) ? label : undefined
  }
  return {
    all,
    offByDefault: (path) => has(path, OFF_BY_DEFAULT),
    apart: (path) => has(path, APART),
    mailboxesOf(labels, read) {
      const paths = new Set([...labels].map(pathOf).filter((p) => p !== undefined))
      if ([...paths].every((p) => has(p, VIEWS))) paths.add(all)
      return [...paths].filter((p) => read.has(p)).sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1))
    },
  }
}
