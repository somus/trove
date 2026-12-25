// A folder behind the plugin interface, for core's own tests and the search evals: it lists every file below the
// folder and names each where it lives. No rules, no watcher, no placeholders and no datasets: those are the
// plugin's (packages/source-folder), which core does not depend on.
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { FOLDER_PLUGIN, folderPresent } from '../source/folder.ts'
import { type Change, type Session, SOURCE_API, type SourcePlugin, StaleCursor, Unreachable } from '../source/plugin.ts'

function open(root: string): Session {
  const missing = () => new Unreachable(`folder not found: ${root}`)
  /** The files still to give of the listing under way, and the cursor its last answer carried. */
  let rest: Change[] | null = null
  let expected: string | null = null
  let asks = 0
  const list = (): Change[] => {
    const out: Change[] = []
    // In the order the plugin's walk gives them: a folder's files as the disk lists them, then the folders below, last first.
    const stack: string[][] = [[]]
    while (stack.length) {
      const trail = stack.pop()!
      for (const d of readdirSync(join(root, ...trail), { withFileTypes: true })) {
        if (d.isDirectory()) stack.push([...trail, d.name])
        if (!d.isFile()) continue
        const s = lstatSync(join(root, ...trail, d.name))
        const born = s.birthtimeMs > 0 ? Math.floor(s.birthtimeMs / 1000) : ''
        out.push({
          item: {
            id: [...trail, d.name].join('/'), version: `${s.size}-${Math.floor(s.mtimeMs / 1000)}-${born}`, name: d.name, trail, collection: '',
            modifiedAt: s.mtimeMs, ...(s.birthtimeMs > 0 ? { createdAt: s.birthtimeMs } : {}), size: s.size, key: String(s.ino), content: 'file',
          },
        })
      }
    }
    return out
  }
  return {
    account: { label: root, collections: [] },
    async sync({ cursor, limit }) {
      if (!folderPresent(root)) throw missing()
      if (cursor === null) rest = list()
      else if (cursor !== expected) throw new StaleCursor('the folder is listed from its start')
      else if (!rest) return { changes: [], cursor, more: false }
      rest ??= []
      const changes = rest.splice(0, limit)
      const done = rest.length === 0
      if (done) rest = null
      expected = `${++asks}`
      return { changes, cursor: expected, more: !done, ...(done ? { complete: true } : {}) }
    },
    async content(id) {
      try {
        if (lstatSync(join(root, id)).isFile()) return { path: join(root, id) }
      } catch {
        if (!folderPresent(root)) throw missing()
      }
      return { none: true }
    },
    async close() {},
  }
}

export const testFolderPlugin: SourcePlugin = {
  manifest: {
    id: FOLDER_PLUGIN,
    name: 'Folder',
    api: SOURCE_API,
    // The fields of the plugin itself, so a source is added and changed as one of its own is. The rules are not applied.
    fields: [
      { key: 'folder', type: 'folder', label: 'Folder' },
      { key: 'exclude', type: 'list', label: 'Exclude', optional: true },
      { key: 'includeCode', type: 'toggle', label: 'Read code', default: false },
      { key: 'readAnyway', type: 'list', label: 'Read although it looks like a dataset', optional: true },
    ],
    watches: false,
  },
  open: async (config) => {
    const root = String(config.folder ?? '')
    if (!root || !folderPresent(root)) throw new Unreachable(`folder not found: ${root}`)
    return open(root)
  },
}
