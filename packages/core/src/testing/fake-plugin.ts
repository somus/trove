// An account held in memory, behind the plugin interface: what the tests of account reading sign in to.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Change, type Item, type Session, SOURCE_API, type SourcePlugin, StaleCursor, type SyncRequest } from '../source/plugin.ts'

type Held = { item: Item; text?: string; quoted?: string; file?: { name: string; body: string | Uint8Array; outside?: string }; path?: string }

export class FakeAccount {
  held = new Map<string, Held>()
  collections = [{ id: 'inbox', name: 'Inbox' }, { id: 'junk', name: 'Junk', offByDefault: true }]
  /** Thrown by the next sign-ins, and by the next calls of a session. */
  failOpen: Error | null = null
  failCall: Error | null = null
  /** Thrown when the content of an item is asked for, while it can still be listed. */
  failContent: Error | null = null
  opens = 0
  closes = 0
  requests: SyncRequest[] = []
  /** Called with each request before it is answered: a test throws from it, or looks at the index part way. */
  before: ((request: SyncRequest) => void) | null = null
  /** Changes given once, at the head of the next answer: what the account cannot work out from what it holds. */
  extra: Change[] = []
  /** Ids the next answers say nothing of, though they went: a test says so itself, with `removedUnder` in `extra`. */
  cut: string[] = []
  /** Trails every answer says it could not list. */
  unlisted: string[][] = []
  fetched: string[] = []
  /** Ids whose content is asked for and not handed over: the item is not what was listed any more. */
  none = new Set<string>()
  /** When set, the session says which unnamed ids are gone for certain: these, of what it is asked about. */
  sure: string[] | null = null
  /** Raised to make every cursor given so far stale. */
  generation = 1
  private changed: (() => void) | null = null

  /** Adds or replaces an item. `text`, `file` and `path` (a file where it lives) are what its content is, and `quoted` what its text repeats of earlier items. */
  put(id: string, more: Partial<Item> & { text?: string; quoted?: string; file?: Held['file']; path?: string } = {}): void {
    const { text, quoted, file, path, ...item } = more
    this.held.set(id, {
      item: { id, version: '1', name: id, trail: ['Inbox'], collection: 'inbox', modifiedAt: 1_700_000_000_000 + this.held.size * 1000, content: file || path ? 'file' : text === undefined ? 'none' : 'text', ...item },
      ...(text === undefined ? {} : { text }),
      ...(quoted ? { quoted } : {}),
      ...(file ? { file } : {}),
      ...(path ? { path } : {}),
    })
  }

  /** As a plugin that watches does when something came. */
  notify(): void {
    this.changed?.()
  }

  readonly plugin: SourcePlugin = {
    manifest: {
      id: 'fake',
      name: 'Fake',
      api: SOURCE_API,
      fields: [
        { key: 'host', type: 'text', label: 'Server' },
        { key: 'port', type: 'number', label: 'Port', default: 993 },
        { key: 'password', type: 'secret', label: 'Password' },
      ],
      watches: true,
    },
    open: async (config, secrets): Promise<Session> => {
      this.opens++
      if (this.failOpen) throw this.failOpen
      const check = () => {
        if (this.failCall) throw this.failCall
      }
      return {
        account: { label: `${String(secrets.password ?? '')}@${String(config.host ?? '')}`, collections: this.collections },
        sync: async (request) => {
          check()
          this.requests.push(request)
          this.before?.(request)
          const state = request.cursor === null ? { generation: this.generation, known: {} as Record<string, string> } : (JSON.parse(request.cursor) as { generation: number; known: Record<string, string> })
          if (state.generation !== this.generation) throw new StaleCursor('the account was made again')
          const changes: Change[] = this.extra.splice(0)
          const wanted = [...this.held.values()].filter((h) => request.collections.includes(h.item.collection)).sort((a, b) => b.item.modifiedAt - a.item.modifiedAt)
          for (const id of Object.keys(state.known)) {
            if (wanted.some((h) => h.item.id === id)) continue
            if (!this.cut.includes(id)) changes.push({ removed: id })
            delete state.known[id]
          }
          let more = false
          // A parent before what came with it, whatever their times.
          for (const h of [...wanted.filter((h) => !h.item.parent), ...wanted.filter((h) => h.item.parent)]) {
            if (state.known[h.item.id] === h.item.version) continue
            if (changes.length >= request.limit) {
              more = true
              break
            }
            changes.push({ item: h.item })
            state.known[h.item.id] = h.item.version
          }
          return { changes, cursor: JSON.stringify(state), more, ...(more ? {} : { complete: true }), ...(this.unlisted.length ? { unlisted: this.unlisted } : {}) }
        },
        content: async (id, into) => {
          check()
          if (this.failContent) throw this.failContent
          this.fetched.push(id)
          if (this.none.has(id)) return { none: true }
          const h = this.held.get(id)
          if (!h) throw new Error(`the item is no longer there: ${id}`)
          if (h.path) return { path: h.path }
          if (h.file) {
            const file = h.file.outside ?? join(into, h.file.name)
            // Not made yet for a plugin that runs in the daemon.
            mkdirSync(into, { recursive: true })
            writeFileSync(file, h.file.body)
            return { file }
          }
          return { text: h.text ?? '', ...(h.quoted ? { quoted: h.quoted } : {}) }
        },
        ...(this.sure ? { gone: async (ids: string[]) => ids.filter((id) => this.sure!.includes(id)) } : {}),
        watch: (fn) => {
          this.changed = fn
        },
        close: async () => {
          this.closes++
          this.changed = null
        },
      }
    },
  }
}
