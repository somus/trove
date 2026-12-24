// An IMAP server on this machine that answers as Gmail's documentation says Gmail does: a mailbox for each label, all
// messages in All Mail, and the X-GM-EXT-1 attributes. No test signs in to Gmail; this holds what the plugin assumes
// of it. It speaks only what the plugin's IMAP library asks for.
import type { Socket } from 'bun'

interface Held {
  uid: number
  subject: string
  labels: string[]
  body: string
  /** A file that came with it, as the base64 it is sent in. */
  file?: { name: string; mime: string; base64: string }
  modseq: number
}
interface Conn {
  rest: string
  selected: string | null
  idling: string | null
}

const ALL = '[Gmail]/All Mail'
/** The mailboxes of Gmail's own, with the attribute each is listed with and the label its messages carry. */
const OWN: Record<string, { attribute: string; label: string }> = {
  '[Gmail]/Drafts': { attribute: '\\Drafts', label: '\\Draft' },
  '[Gmail]/Important': { attribute: '\\Important', label: '\\Important' },
  '[Gmail]/Sent Mail': { attribute: '\\Sent', label: '\\Sent' },
  '[Gmail]/Spam': { attribute: '\\Junk', label: '\\Junk' },
  '[Gmail]/Starred': { attribute: '\\Flagged', label: '\\Starred' },
  '[Gmail]/Trash': { attribute: '\\Trash', label: '\\Trash' },
}

export class FakeGmail {
  /** The labels the user made. */
  labels = ['Clubs/Chess', 'Receipts']
  /** False: the account keeps All Mail out of IMAP. */
  showsAllMail = true
  validity = 9
  /** The commands received, without their tags. */
  log: string[] = []
  private held: Held[] = []
  private modseq = 100
  private nextUid = 1
  private conns = new Map<Socket<Conn>, true>()
  private server = Bun.listen<Conn>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: (s) => {
        s.data = { rest: '', selected: null, idling: null }
        this.conns.set(s, true)
        s.write('* OK Gimap ready\r\n')
      },
      data: (s, chunk) => {
        const lines = (s.data.rest + chunk.toString()).split('\r\n')
        s.data.rest = lines.pop()!
        for (const line of lines) this.answer(s, line)
      },
      close: (s) => void this.conns.delete(s),
    },
  })

  get port(): number {
    return this.server.port
  }
  stop(): void {
    this.server.stop(true)
  }

  /** Adds a message and returns its UID. Without labels it is archived. `file` comes with it as an attachment. */
  add(subject: string, labels: string[] = [], body = `Body of ${subject}.`, file?: { name: string; mime: string; bytes: Uint8Array }): number {
    const uid = this.nextUid++
    this.held.push({ uid, subject, labels, body, modseq: ++this.modseq, ...(file ? { file: { name: file.name, mime: file.mime, base64: Buffer.from(file.bytes).toString('base64') } } : {}) })
    for (const s of this.conns.keys()) if (s.data.idling && s.data.selected) s.write(`* ${this.in(s.data.selected).length} EXISTS\r\n`)
    return uid
  }
  relabel(uid: number, labels: string[]): void {
    const m = this.held.find((h) => h.uid === uid)!
    m.labels = labels
    m.modseq = ++this.modseq
  }
  delete(uid: number): void {
    this.held = this.held.filter((h) => h.uid !== uid)
    this.modseq++
  }

  private in(path: string): Held[] {
    const apart = (m: Held) => m.labels.includes('\\Junk') || m.labels.includes('\\Trash')
    if (path === ALL) return this.held.filter((m) => !apart(m))
    const label = path === 'INBOX' ? '\\Inbox' : (OWN[path]?.label ?? path)
    return this.held.filter((m) => m.labels.includes(label) && (!apart(m) || label === '\\Junk' || label === '\\Trash'))
  }

  private answer(s: Socket<Conn>, line: string): void {
    if (s.data.idling) {
      // DONE
      s.write(`${s.data.idling} OK done\r\n`)
      s.data.idling = null
      return
    }
    const [, tag, command] = /^(\S+) (.*)$/s.exec(line)!
    this.log.push(command!)
    const out: string[] = []
    const verb = /^(UID )?\S+/i.exec(command!)![0].toUpperCase()
    const arg = command!.slice(verb.length + 1)
    const quoted = (at: string) => (/^"((?:[^"\\]|\\.)*)"|^(\S+)/.exec(at)!.slice(1).find((x) => x !== undefined) ?? '').replace(/\\(.)/g, '$1')
    if (verb === 'CAPABILITY') out.push('* CAPABILITY IMAP4rev1 UNSELECT IDLE NAMESPACE CHILDREN X-GM-EXT-1 UIDPLUS ENABLE CONDSTORE SPECIAL-USE')
    else if (verb === 'NAMESPACE') out.push('* NAMESPACE (("" "/")) NIL NIL')
    else if (verb === 'ENABLE') out.push('* ENABLED CONDSTORE')
    else if (verb === 'LIST') {
      out.push('* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasChildren \\Noselect) "/" "[Gmail]"')
      if (this.showsAllMail) out.push(`* LIST (\\All \\HasNoChildren) "/" "${ALL}"`)
      for (const [path, { attribute }] of Object.entries(OWN)) out.push(`* LIST (\\HasNoChildren ${attribute}) "/" "${path}"`)
      for (const path of this.labels) out.push(`* LIST (\\HasNoChildren) "/" "${path}"`)
    } else if (verb === 'STATUS') {
      const path = quoted(arg)
      out.push(`* STATUS "${path}" (MESSAGES ${this.in(path).length} UIDNEXT ${this.nextUid} UIDVALIDITY ${this.validity} HIGHESTMODSEQ ${this.modseq})`)
    } else if (verb === 'EXAMINE' || verb === 'SELECT') {
      s.data.selected = quoted(arg)
      out.push('* FLAGS (\\Seen)', `* ${this.in(s.data.selected).length} EXISTS`, `* OK [UIDVALIDITY ${this.validity}] ok`, `* OK [UIDNEXT ${this.nextUid}] ok`, `* OK [HIGHESTMODSEQ ${this.modseq}] ok`)
    } else if (verb === 'UID SEARCH') out.push(`* SEARCH ${this.in(s.data.selected!).map((m) => m.uid).join(' ')}`.trimEnd())
    else if (verb === 'UID FETCH') out.push(...this.fetch(s.data.selected!, arg))
    else if (verb === 'IDLE') {
      s.data.idling = tag!
      s.write('+ idling\r\n')
      return
    } else if (verb === 'CLOSE' || verb === 'UNSELECT') s.data.selected = null
    else if (verb === 'LOGOUT') out.push('* BYE')
    else if (!['ID', 'LOGIN', 'LSUB', 'NOOP'].includes(verb)) return void s.write(`${tag} BAD ${verb} is not spoken here\r\n`)
    s.write([...out, `${tag} OK done`, ''].join('\r\n'))
  }

  private fetch(path: string, arg: string): string[] {
    const wanted = arg.split(' ')[0]!.split(',').map((r) => r.split(':').map((n) => (n === '*' ? Infinity : Number(n))))
    const since = Number(/CHANGEDSINCE (\d+)/i.exec(arg)?.[1] ?? 0)
    return this.in(path).flatMap((m, i) => {
      if (m.modseq <= since || !wanted.some(([from, to = from]) => m.uid >= from! && m.uid <= to!)) return []
      const said = [`UID ${m.uid}`, `MODSEQ (${m.modseq})`, `X-GM-MSGID ${1278455344230334865n + BigInt(m.uid)}`]
      if (arg.includes('X-GM-LABELS')) said.push(`X-GM-LABELS (${m.labels.map((l) => `"${l.replaceAll('\\', '\\\\')}"`).join(' ')})`)
      if (arg.includes('ENVELOPE')) said.push(`ENVELOPE ("Mon, 1 Jan 2024 10:00:00 +0000" "${m.subject}" (("Priya" NIL "priya" "example.org")) NIL NIL (("" NIL "me" "example.org")) NIL NIL NIL "<m${m.uid}@example.org>")`)
      const text = `("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" ${m.body.length} 1)`
      const [type, subtype] = (m.file?.mime ?? '').toUpperCase().split('/')
      const file = m.file && `("${type}" "${subtype}" ("NAME" "${m.file.name}") NIL NIL "BASE64" ${m.file.base64.length} NIL ("ATTACHMENT" ("FILENAME" "${m.file.name}")) NIL)`
      if (arg.includes('BODYSTRUCTURE')) said.push(`BODYSTRUCTURE ${file ? `(${text} ${file} "MIXED" ("BOUNDARY" "b") NIL NIL)` : text}`)
      if (arg.includes('INTERNALDATE')) said.push('INTERNALDATE "01-Jan-2024 10:00:00 +0000"')
      if (arg.includes('RFC822.SIZE')) said.push(`RFC822.SIZE ${m.body.length}`)
      for (const [, part, from, length] of arg.matchAll(/BODY\.PEEK\[([^\]]*)\](?:<(\d+)\.(\d+)>)?/g)) {
        const whole =
          m.file && part === '2'
            ? m.file.base64
            : m.file && part === '2.MIME'
              ? `Content-Type: ${m.file.mime}; name="${m.file.name}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${m.file.name}"\r\n\r\n`
              : /^(1|TEXT)$/.test(part!)
                ? m.body
                : 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
        const text = from === undefined ? whole : whole.slice(Number(from), Number(from) + Number(length))
        said.push(`BODY[${part}]${from === undefined ? '' : `<${from}>`} {${text.length}}\r\n${text}`)
      }
      return [`* ${i + 1} FETCH (${said.join(' ')})`]
    })
  }
}
