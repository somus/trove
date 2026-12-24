import { Database } from 'bun:sqlite'
import { nativePath } from '../paths.ts'
import { assertSchema, migrate } from './schema.ts'

let customSqlite = false

/** Points bun:sqlite at the app-private SQLite (FTS5). Process-global; must run before the first Database is opened. */
function useTroveSqlite(): void {
  // Off macOS, Bun's own SQLite has FTS5; on macOS it would load the system's, which does not.
  if (customSqlite || process.platform !== 'darwin') return
  Database.setCustomSQLite(nativePath('libsqlite3-trove.dylib'))
  customSqlite = true
}

/**
 * Opens the index database. The writer (one per file) creates and migrates it and runs in WAL mode;
 * readonly connections (UI, MCP server, CLI) require an already migrated file.
 */
export function openDatabase(file: string, opts: { readonly?: boolean } = {}): Database {
  useTroveSqlite()
  const db = opts.readonly ? new Database(file, { readonly: true }) : new Database(file, { create: true })
  try {
    const fts5 = db.query("select sqlite_compileoption_used('ENABLE_FTS5') ok").get() as { ok: number }
    if (!fts5.ok) throw new Error('SQLite without FTS5 loaded')
    db.run('pragma busy_timeout = 5000')
    db.run('pragma cache_size = -65536') // 64 MB
    db.run('pragma mmap_size = 1073741824')
    db.run('pragma temp_store = memory')
    if (opts.readonly) {
      assertSchema(db)
    } else {
      db.run('pragma journal_mode = wal')
      db.run('pragma synchronous = normal')
      db.run('pragma foreign_keys = on')
      db.run('pragma journal_size_limit = 67108864')
      // A deleted row is written over, so that it cannot be read out of the file. The word indexes are not told to
      // do the same: it made removing a folder 35 times slower. What another device shared is taken out of them
      // when it goes (wipeRemoteRemoved); the words of this device's own removed files stay until parts are merged.
      db.run('pragma secure_delete = on')
      migrate(db)
    }
    return db
  } catch (e) {
    db.close()
    throw e
  }
}
