import type { Database } from 'bun:sqlite'
import { textDates } from '../extract/dates.ts'
import { FTS_TOKENIZER, nameDate, nameWords, searchText } from '../search/query-text.ts'

// Forward-only migrations. MIGRATIONS[i] moves the schema from version i to i + 1.
// Never edit a shipped migration; append a new one.
const MIGRATIONS: Array<string | ((db: Database) => void)> = [
  `
  create table meta (
    key   text primary key,
    value text not null
  ) strict;

  create table volumes (
    uuid         text primary key,
    name         text not null,
    mount_point  text,
    is_external  integer not null,
    is_removable integer not null,
    fs_type      text not null,
    online       integer not null,
    last_seen_at integer not null
  ) strict;

  create table sources (
    id          integer primary key,
    kind        text not null,
    name        text not null,
    volume_uuid text not null references volumes(uuid),
    root        text not null,          -- relative to the volume mount point, no leading slash
    enabled     integer not null default 1,
    config      text not null,          -- JSON SourceConfig
    created_at  integer not null,
    unique (volume_uuid, root)
  ) strict;

  create table contexts (
    id   integer primary key,
    name text not null
  ) strict;

  create table context_sources (
    context_id integer not null references contexts(id) on delete cascade,
    source_id  integer not null references sources(id) on delete cascade,
    primary key (context_id, source_id)
  ) strict, without rowid;
  create index context_sources_source on context_sources(source_id);

  create table items (
    id           integer primary key,
    source_id    integer not null references sources(id) on delete cascade,
    kind         text not null,
    path         text not null,         -- relative to the source root, '/' separated
    title        text not null,
    ext          text not null,
    size         integer not null,
    mtime        integer not null,
    birthtime    integer,
    inode        integer,
    content_hash blob,
    state        text not null check (state in ('pending', 'indexed', 'meta_only', 'error')),
    error        text,
    indexed_at   integer,
    unique (source_id, path)
  ) strict;
  create index items_mtime on items(mtime);
  create index items_state on items(state);

  -- Name search over title + path, so meta_only and offline items are findable by name.
  create virtual table items_fts using fts5(
    title, path,
    content = 'items', content_rowid = 'id',
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
  );
  -- A title match outweighs a match in the folder path.
  insert into items_fts(items_fts, rank) values ('rank', 'bm25(10.0, 1.0)');
  create trigger items_ai after insert on items begin
    insert into items_fts(rowid, title, path) values (new.id, new.title, new.path);
  end;
  create trigger items_ad after delete on items begin
    insert into items_fts(items_fts, rowid, title, path) values ('delete', old.id, old.title, old.path);
  end;
  create trigger items_au after update of title, path on items begin
    insert into items_fts(items_fts, rowid, title, path) values ('delete', old.id, old.title, old.path);
    insert into items_fts(rowid, title, path) values (new.id, new.title, new.path);
  end;

  -- Chunks are immutable: re-indexing deletes and re-inserts. AUTOINCREMENT so ids are never reused,
  -- which the in-memory binary index relies on (it loads rows with chunk_id > last seen).
  create table chunks (
    id      integer primary key autoincrement,
    item_id integer not null references items(id) on delete cascade,
    ord     integer not null,
    text    text not null,
    loc     text not null,              -- JSON ChunkLoc
    unique (item_id, ord)
  ) strict;

  create virtual table chunks_fts using fts5(
    text,
    content = 'chunks', content_rowid = 'id',
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
  );
  create trigger chunks_ai after insert on chunks begin
    insert into chunks_fts(rowid, text) values (new.id, new.text);
  end;
  create trigger chunks_ad after delete on chunks begin
    insert into chunks_fts(chunks_fts, rowid, text) values ('delete', old.id, old.text);
  end;

  -- Embeddings stored twice: 96-byte sign bits for the candidate scan, 768-byte int8 for rescoring.
  -- chunk_vec_bin repeats item_id so loading the in-memory index reads only this small table.
  create table chunk_vec_bin (
    chunk_id integer primary key references chunks(id) on delete cascade,
    item_id  integer not null,
    v        blob not null check (length(v) = 96)
  ) strict;
  create table chunk_vec_i8 (
    chunk_id integer primary key references chunks(id) on delete cascade,
    v        blob not null check (length(v) = 768)
  ) strict;

  -- Change feed for in-memory binary indexes: deleted chunk ids in commit order.
  -- Store.checkpoint() prunes old rows; a reader that fell behind the pruned range reloads fully.
  create table chunk_tombstones (
    seq      integer primary key autoincrement,
    chunk_id integer not null
  ) strict;
  create trigger chunk_vec_bin_ad after delete on chunk_vec_bin begin
    insert into chunk_tombstones(chunk_id) values (old.chunk_id);
  end;

  -- Indexing work queue, coalesced per (source_id, path), with exponential backoff after failures.
  create table index_queue (
    id          integer primary key,
    source_id   integer not null references sources(id) on delete cascade,
    path        text not null,
    op          text not null check (op in ('upsert', 'delete')),
    reason      text not null,
    enqueued_at integer not null,
    not_before  integer not null default 0,
    attempts    integer not null default 0,
    last_error  text,
    unique (source_id, path)
  ) strict;

  insert into meta(key, value) values
    ('embedding_dim', '768'),
    ('quantization', 'int8:fixed254+binary:sign-msb'),
    ('fts_tokenizer', 'unicode61 remove_diacritics 2');
  `,
  // v2: source and context ids are never reused (settings such as the MCP allow-list store bare ids), and
  // status counters are maintained by triggers instead of counting rows on every status event.
  // Runs with foreign keys off (see migrate), so dropping the old tables does not cascade.
  `
  create table sources_v2 (
    id          integer primary key autoincrement,
    kind        text not null,
    name        text not null,
    volume_uuid text not null references volumes(uuid),
    root        text not null,          -- relative to the volume mount point, no leading slash
    enabled     integer not null default 1,
    config      text not null,          -- JSON SourceConfig
    created_at  integer not null,
    unique (volume_uuid, root)
  ) strict;
  insert into sources_v2(id, kind, name, volume_uuid, root, enabled, config, created_at)
    select id, kind, name, volume_uuid, root, enabled, config, created_at from sources;
  drop table sources;
  alter table sources_v2 rename to sources;

  create table contexts_v2 (
    id   integer primary key autoincrement,
    name text not null
  ) strict;
  insert into contexts_v2(id, name) select id, name from contexts;
  drop table contexts;
  alter table contexts_v2 rename to contexts;

  -- Item counts per (source, state) and row counts of chunks and the queue, for stats() and sourceStats().
  create table item_counts (
    source_id integer not null,
    state     text not null,
    n         integer not null,
    primary key (source_id, state)
  ) strict, without rowid;
  insert into item_counts(source_id, state, n) select source_id, state, count(*) from items group by source_id, state;
  create table row_counts (
    name text primary key,
    n    integer not null
  ) strict, without rowid;
  insert into row_counts(name, n) values
    ('chunks', (select count(*) from chunks)),
    ('queue', (select count(*) from index_queue));

  -- No INSERT OR IGNORE in these triggers: an outer statement's conflict clause (an upsert) overrides it.
  create trigger items_count_ai after insert on items begin
    insert into item_counts(source_id, state, n) select new.source_id, new.state, 0
      where not exists (select 1 from item_counts where source_id = new.source_id and state = new.state);
    update item_counts set n = n + 1 where source_id = new.source_id and state = new.state;
  end;
  create trigger items_count_ad after delete on items begin
    update item_counts set n = n - 1 where source_id = old.source_id and state = old.state;
  end;
  create trigger items_count_au after update of source_id, state on items
    when old.source_id is not new.source_id or old.state is not new.state begin
    update item_counts set n = n - 1 where source_id = old.source_id and state = old.state;
    insert into item_counts(source_id, state, n) select new.source_id, new.state, 0
      where not exists (select 1 from item_counts where source_id = new.source_id and state = new.state);
    update item_counts set n = n + 1 where source_id = new.source_id and state = new.state;
  end;
  create trigger sources_count_ad after delete on sources begin
    delete from item_counts where source_id = old.id;
  end;
  create trigger chunks_count_ai after insert on chunks begin
    update row_counts set n = n + 1 where name = 'chunks';
  end;
  create trigger chunks_count_ad after delete on chunks begin
    update row_counts set n = n - 1 where name = 'chunks';
  end;
  -- Store.enqueue deletes before inserting: REPLACE conflict resolution would skip the delete trigger.
  create trigger index_queue_count_ai after insert on index_queue begin
    update row_counts set n = n + 1 where name = 'queue';
  end;
  create trigger index_queue_count_ad after delete on index_queue begin
    update row_counts set n = n - 1 where name = 'queue';
  end;
  `,
  // Queue order as a stored, indexed number (it was a sort over the whole queue joined to items on every read).
  // The name index is rewritten only when a name changes, and is merged once to drop what deleted items left behind.
  `
  alter table index_queue add column prio integer not null default 0;
  update index_queue set prio = case when op = 'delete' then 0 else
    (case when reason = 'rest' then 3
          when coalesce((select i.size from items i where i.source_id = index_queue.source_id and i.path = index_queue.path), 0) > 1048576 then 2
          else 1 end) * 10000000000000
    + 9999999999999 - coalesce((select i.mtime from items i where i.source_id = index_queue.source_id and i.path = index_queue.path), 0) end;
  create index index_queue_prio on index_queue(prio);

  drop trigger items_au;
  create trigger items_au after update of title, path on items when old.title is not new.title or old.path is not new.path begin
    insert into items_fts(items_fts, rowid, title, path) values ('delete', old.id, old.title, old.path);
    insert into items_fts(rowid, title, path) values (new.id, new.title, new.path);
  end;
  insert into items_fts(items_fts) values ('optimize');
  `,
  // Text extracted from a long file on its first pass, kept for the second so it is not extracted (or OCRed) twice.
  // The partial index finds second passes that have waited too long.
  `
  create table extract_cache (
    item_id      integer primary key references items(id) on delete cascade,
    content_hash blob not null,
    data         text not null
  ) strict;
  create index index_queue_rest on index_queue(enqueued_at) where reason = 'rest';
  `,
  // Titles go back to file names: titles taken from document metadata made files hard to recognise in results.
  // rtrim strips the name's own characters off the end of the path, leaving the folder part to remove.
  `
  update items set title = replace(path, rtrim(path, replace(path, '/', '')), '')
  where title != replace(path, rtrim(path, replace(path, '/', '')), '');
  `,
  // The words inside a name written as one ("QuickTerminalScreen", "Form16") are indexed next to it, in a column of
  // their own. SQL cannot take a name apart, so the column is filled from here, then the name index is rebuilt.
  (db) => {
    // The old triggers go first: they would write each change below into an index that no longer matches.
    db.run(`
      alter table items add column words text not null default '';
      drop trigger items_ai;
      drop trigger items_ad;
      drop trigger items_au;
      drop table items_fts;
    `)
    const set = db.query('update items set words = ? where id = ?')
    for (const [id, title] of db.query('select id, title from items').values() as Array<[number, string]>) {
      const words = nameWords(title)
      if (words) set.run(words, id)
    }
    db.run(`
      create virtual table items_fts using fts5(
        title, path, words,
        content = 'items', content_rowid = 'id',
        tokenize = 'unicode61 remove_diacritics 2',
        prefix = '2 3'
      );
      insert into items_fts(items_fts, rank) values ('rank', 'bm25(10.0, 1.0, 5.0)');
      insert into items_fts(items_fts) values ('rebuild');
      create trigger items_ai after insert on items begin
        insert into items_fts(rowid, title, path, words) values (new.id, new.title, new.path, new.words);
      end;
      create trigger items_ad after delete on items begin
        insert into items_fts(items_fts, rowid, title, path, words) values ('delete', old.id, old.title, old.path, old.words);
      end;
      create trigger items_au after update of title, path, words on items
      when old.title is not new.title or old.path is not new.path or old.words is not new.words begin
        insert into items_fts(items_fts, rowid, title, path, words) values ('delete', old.id, old.title, old.path, old.words);
        insert into items_fts(rowid, title, path, words) values (new.id, new.title, new.path, new.words);
      end;
    `)
  },
  // The date a file is named for ("2024-03-15 bill.pdf"), so a period in a query can match it.
  (db) => {
    db.run('alter table items add column name_date integer')
    const set = db.query('update items set name_date = ? where id = ?')
    for (const [id, title] of db.query('select id, title from items').values() as Array<[number, string]>) {
      const date = nameDate(title)
      if (date !== null) set.run(date, id)
    }
  },
  // A hash of each passage's file name and text (the two things its vector is made from), so the same passage
  // met again takes the stored vector.
  (db) => {
    db.run('alter table chunks add column hash blob')
    const set = db.query('update chunks set hash = ? where id = ?')
    const rows = db.query('select c.id, i.title, c.text from chunks c join items i on i.id = c.item_id').values() as Array<[number, string, string]>
    for (const [id, title, text] of rows) set.run(passageHash(title, text), id)
    db.run('create index chunks_hash on chunks(hash)')
  },
  // The dates written in each file's text, read from the passages already stored.
  (db) => {
    db.run(`
      create table item_dates (
        item_id integer not null references items(id) on delete cascade,
        day     integer not null,   -- unix seconds, noon UTC; the first of the month when only a month is written
        n       integer not null,   -- times the text writes it
        lead    integer not null,   -- 1 for the first two dates in the file, 2 for the file's own date (OWN_DATE)
        primary key (item_id, day)
      ) strict, without rowid;
    `)
    const texts = db.query('select text from chunks where item_id = ? order by ord')
    for (const [id] of db.query('select distinct item_id from chunks').values() as number[][]) {
      writeItemDates(db, id!, (texts.values(id!) as string[][]).map(([t]) => t!))
    }
  },
  // What was searched for when a file was opened from the results. It never leaves this database: it ranks the
  // user's own searches and is the record of which results were right.
  `
  create table opens (
    id      integer primary key,
    at      integer not null,
    query   text not null,
    item_id integer not null references items(id) on delete cascade,
    rank    integer not null            -- 1-based position of the file in the results it was opened from
  ) strict;
  create index opens_item on opens(item_id);
  `,
  // What the other devices of the group share, by name (p2p/catalog.ts), and the files this device is waiting to
  // copy from one of them. remote_fts and remote_text are kept in step by the store: a row's id is its
  // remote_items id. remote_text holds the text of those files, on a device that was asked to keep it.
  `
  create table remote_items (
    id          integer primary key,
    device      text not null,
    item_id     integer not null,           -- the item's id on that device
    source_id   integer not null,
    source_name text not null,
    path        text not null,
    title       text not null,
    ext         text not null,
    kind        text not null,
    size        integer not null,
    mtime       integer not null,
    indexed_at  integer not null,           -- when that device last indexed its text; 0 if it has not
    text_at     integer not null default 0, -- the indexed_at of the text held here in remote_text; 0 if none
    unique (device, item_id)
  ) strict;
  create index remote_items_text on remote_items(device) where indexed_at > text_at;
  create virtual table remote_fts using fts5(
    title, words, path,
    content = '', contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '2 3'
  );
  insert into remote_fts(remote_fts, rank) values ('rank', 'bm25(10.0, 5.0, 1.0)');
  create virtual table remote_text using fts5(
    text,
    tokenize = 'unicode61 remove_diacritics 2'
  );
  create table wanted (
    device  text not null,
    item_id integer not null,
    name    text not null,
    dir     text,                           -- where to put it; null is the Downloads folder
    at      integer not null,
    primary key (device, item_id)
  ) strict;
  `,
  // The vectors of the passages of the files whose text is kept in remote_text, as their device made them, so a
  // device that keeps the others' text finds their files by meaning too. remote_id is the remote_items id.
  `
  create table remote_vec (
    id        integer primary key,
    remote_id integer not null,
    v         blob not null check (length(v) = 768),
    snippet   text not null
  ) strict;
  create index remote_vec_item on remote_vec(remote_id);
  -- The indexed_at of the vectors held in remote_vec; 0 if none.
  alter table remote_items add column vec_at integer not null default 0;
  `,
  // Every keyword index again, under FTS_TOKENIZER (marks stay inside their words) and over text as searchText
  // leaves it. A passage keeps that form in `norm` only when it differs from its text; chunks_fts reads the two
  // through a view. Kept text holds its written form in `original` on the same terms.
  (db) => {
    const tokenize = `tokenize = "${FTS_TOKENIZER}"`
    db.run(`
      alter table chunks add column norm text;
      drop trigger chunks_ai;
      drop trigger chunks_ad;
      drop table chunks_fts;
      drop trigger items_ai;
      drop trigger items_ad;
      drop trigger items_au;
      drop table items_fts;
      drop table remote_fts;
      alter table remote_text rename to remote_text_old;
    `)
    const norm = db.query('update chunks set norm = ? where id = ?')
    for (const c of db.query('select id, text from chunks').iterate() as IterableIterator<{ id: number; text: string }>) {
      const plain = searchText(c.text)
      if (plain !== c.text) norm.run(plain, c.id)
    }
    const words = db.query('update items set words = ? where id = ?')
    for (const i of db.query('select id, title, words from items').iterate() as IterableIterator<{ id: number; title: string; words: string }>) {
      const now = nameWords(i.title)
      if (now !== i.words) words.run(now, i.id)
    }
    db.run(`
      create view chunks_search as select id, coalesce(norm, text) text from chunks;
      create virtual table chunks_fts using fts5(
        text,
        content = 'chunks_search', content_rowid = 'id',
        ${tokenize},
        prefix = '2 3'
      );
      insert into chunks_fts(chunks_fts) values ('rebuild');
      create trigger chunks_ai after insert on chunks begin
        insert into chunks_fts(rowid, text) values (new.id, coalesce(new.norm, new.text));
      end;
      create trigger chunks_ad after delete on chunks begin
        insert into chunks_fts(chunks_fts, rowid, text) values ('delete', old.id, coalesce(old.norm, old.text));
      end;

      create virtual table items_fts using fts5(
        title, path, words,
        content = 'items', content_rowid = 'id',
        ${tokenize},
        prefix = '2 3'
      );
      insert into items_fts(items_fts, rank) values ('rank', 'bm25(10.0, 1.0, 5.0)');
      insert into items_fts(items_fts) values ('rebuild');
      create trigger items_ai after insert on items begin
        insert into items_fts(rowid, title, path, words) values (new.id, new.title, new.path, new.words);
      end;
      create trigger items_ad after delete on items begin
        insert into items_fts(items_fts, rowid, title, path, words) values ('delete', old.id, old.title, old.path, old.words);
      end;
      create trigger items_au after update of title, path, words on items
      when old.title is not new.title or old.path is not new.path or old.words is not new.words begin
        insert into items_fts(items_fts, rowid, title, path, words) values ('delete', old.id, old.title, old.path, old.words);
        insert into items_fts(rowid, title, path, words) values (new.id, new.title, new.path, new.words);
      end;

      create virtual table remote_fts using fts5(
        title, words, path,
        content = '', contentless_delete = 1,
        ${tokenize},
        prefix = '2 3'
      );
      insert into remote_fts(remote_fts, rank) values ('rank', 'bm25(10.0, 5.0, 1.0)');
      create virtual table remote_text using fts5(text, original unindexed, ${tokenize});
    `)
    const name = db.query('insert into remote_fts(rowid, title, words, path) values (?, ?, ?, ?)')
    for (const r of db.query('select id, title, path from remote_items').iterate() as IterableIterator<{ id: number; title: string; path: string }>) {
      name.run(r.id, r.title, nameWords(r.title), r.path.slice(0, Math.max(0, r.path.lastIndexOf('/'))))
    }
    const keep = db.query('insert into remote_text(rowid, text, original) values (?, ?, ?)')
    for (const t of db.query('select rowid id, text from remote_text_old').iterate() as IterableIterator<{ id: number; text: string }>) {
      const plain = searchText(t.text)
      keep.run(t.id, plain, plain === t.text ? null : t.text)
    }
    db.run('drop table remote_text_old')
  },
  // searchText learned more (words set apart in Chinese, Japanese and Thai, Hebrew without its points): what it
  // now reads differently is indexed again. On most indexes nothing is.
  (db) => {
    let passages = 0
    const norm = db.query('update chunks set norm = ? where id = ?')
    for (const c of db.query('select id, text, norm from chunks').iterate() as IterableIterator<{ id: number; text: string; norm: string | null }>) {
      const plain = searchText(c.text)
      if (plain === (c.norm ?? c.text)) continue
      norm.run(plain === c.text ? null : plain, c.id)
      passages++
    }
    // No trigger follows `norm`: the index is read again from the view.
    if (passages) db.run("insert into chunks_fts(chunks_fts) values ('rebuild')")
    const words = db.query('update items set words = ? where id = ?')
    for (const i of db.query('select id, title, words from items').iterate() as IterableIterator<{ id: number; title: string; words: string }>) {
      const now = nameWords(i.title)
      if (now !== i.words) words.run(now, i.id)
    }
    const unname = db.query('delete from remote_fts where rowid = ?')
    const name = db.query('insert into remote_fts(rowid, title, words, path) values (?, ?, ?, ?)')
    for (const r of db.query('select id, title, path from remote_items').iterate() as IterableIterator<{ id: number; title: string; path: string }>) {
      if (searchText(r.title) === r.title) continue
      unname.run(r.id)
      name.run(r.id, r.title, nameWords(r.title), r.path.slice(0, Math.max(0, r.path.lastIndexOf('/'))))
    }
    const keep = db.query('update remote_text set text = ?, original = ? where rowid = ?')
    for (const t of db.query('select rowid id, text, original from remote_text').iterate() as IterableIterator<{ id: number; text: string; original: string | null }>) {
      const written = t.original ?? t.text
      const plain = searchText(written)
      if (plain !== t.text) keep.run(plain, plain === written ? null : written, t.id)
    }
  },
  // What each vector was made from (VECTOR_KIND in types.ts): text, or a picture. A query scores differently
  // against each, so they are searched apart. Every vector made so far is of text.
  'alter table chunk_vec_bin add column kind integer not null default 0',
  // The same for the vectors kept for other devices, which so far were of text only. The pictures, recordings and
  // videos listed from them are asked about again, for the vectors of what they show and say.
  `
  alter table remote_vec add column kind integer not null default 0;
  update remote_items set vec_at = 0 where kind in ('image', 'audio', 'video');
  `,
  // Queue ids are never reused. Without AUTOINCREMENT a file queued again while it was being read took back the id
  // of its own entry (the highest), and finishing the read removed the new entry: a change or a removal was lost.
  // Dropping the table drops its indexes and triggers, so they are made again.
  `
  create table index_queue_v2 (
    id          integer primary key autoincrement,
    source_id   integer not null references sources(id) on delete cascade,
    path        text not null,
    op          text not null check (op in ('upsert', 'delete')),
    reason      text not null,
    enqueued_at integer not null,
    not_before  integer not null default 0,
    attempts    integer not null default 0,
    last_error  text,
    prio        integer not null default 0,
    unique (source_id, path)
  ) strict;
  insert into index_queue_v2(id, source_id, path, op, reason, enqueued_at, not_before, attempts, last_error, prio)
    select id, source_id, path, op, reason, enqueued_at, not_before, attempts, last_error, prio from index_queue;
  drop table index_queue;
  alter table index_queue_v2 rename to index_queue;
  create index index_queue_prio on index_queue(prio);
  create index index_queue_rest on index_queue(enqueued_at) where reason = 'rest';
  create trigger index_queue_count_ai after insert on index_queue begin
    update row_counts set n = n + 1 where name = 'queue';
  end;
  create trigger index_queue_count_ad after delete on index_queue begin
    update row_counts set n = n - 1 where name = 'queue';
  end;
  `,
  // Whether a recording or video has been listened to for what is said in it, from its current bytes. One in which
  // nothing is said has no passage of text, and without this it would be listened to again on every start. Those
  // with a passage of text were. The partial index finds the others when the daemon starts.
  // Pictures, recordings and videos that went from name-only back to read kept their old hash and were taken for
  // unchanged: they were left indexed without content, and are read again.
  `
  alter table items add column listened integer not null default 0;
  update items set listened = 1 where kind in ('audio', 'video')
    and exists (select 1 from chunk_vec_bin b where b.item_id = items.id and b.kind = 0);
  create index items_unheard on items(kind) where listened = 0 and kind in ('audio', 'video');
  update items set state = 'pending', content_hash = null
    where state = 'indexed' and kind in ('image', 'audio', 'video') and not exists (select 1 from chunks c where c.item_id = items.id);
  `,
  // The queue order by what a file is as well as its size (see peekQueue): a picture takes seconds and a recording
  // minutes where a text file takes a fraction of one, and they were in one group by date.
  `
  update index_queue set prio = (
    select (case when index_queue.reason = 'rest' then 5 when i.kind in ('audio', 'video') then 4 when i.kind = 'image' then 3
                 when coalesce(i.size, 0) > 1048576 then 2 else 1 end) * 10000000000000
           + 9999999999999 - coalesce(i.mtime, 0)
    from (select 1) left join items i on i.source_id = index_queue.source_id and i.path = index_queue.path)
  where op != 'delete';
  `,
  // The small picture of a picture or a video that can go away: one on a drive that is unplugged, or on another
  // device. No data means none could be made of the file as it was at `mtime`.
  `
  create table thumbs (
    item_id integer primary key references items(id) on delete cascade,
    mtime   integer not null,
    data    blob not null
  ) strict;
  create table remote_thumbs (
    remote_id integer primary key,
    mtime     integer not null,
    data      blob not null
  ) strict;
  `,
  // A device with no decoder yet used to answer that it had no picture of any file, and the answer was kept. Those
  // cannot be told from the answers for files that have none: all are asked for again, once, when next shown.
  `delete from remote_thumbs where length(data) = 0;`,
  // What this device gave out: to a device of the group (via 'device', who is its name) or to an agent through MCP
  // (via 'mcp', who is the agent). act is 'search', 'text' or 'file'; what is the query or the file's name, place
  // the source or device it is in, n the results of a search or the files of one entry.
  `
  create table given (
    id    integer primary key,
    at    integer not null,
    via   text not null,
    who   text not null,
    act   text not null,
    what  text not null,
    place text,
    n     integer not null
  ) strict;
  `,
  // Sources that are accounts read through a plugin (docs/adr/0001-source-plugins.md): one has no volume and no
  // root. Its items are named by the id the plugin gave, and several may share a path, as two messages with one
  // subject do. SQLite cannot drop NOT NULL or a table's unique constraint, so both tables are made again.
  (db) => {
    // Dropping a table forgets how far its ids had counted; a removed source's id must not come back.
    const seq = db.query("select seq from sqlite_sequence where name = 'sources'").get() as { seq: number } | null
    db.run(`
      create table sources_v3 (
        id          integer primary key autoincrement,
        kind        text not null check (kind in ('folder', 'account')),
        name        text not null,
        plugin      text not null,          -- the id in the manifest of the plugin that reads it
        volume_uuid text references volumes(uuid),
        root        text,                   -- relative to the volume mount point, no leading slash
        enabled     integer not null default 1,
        config      text not null,          -- JSON SourceConfig, or AccountConfig for an account
        created_at  integer not null,
        unique (volume_uuid, root),
        check ((kind = 'folder') = (volume_uuid is not null and root is not null))
      ) strict;
      insert into sources_v3(id, kind, name, plugin, volume_uuid, root, enabled, config, created_at)
        select id, kind, name, 'folder', volume_uuid, root, enabled, config, created_at from sources;
      drop table sources;
      alter table sources_v3 rename to sources;
      create trigger sources_count_ad after delete on sources begin
        delete from item_counts where source_id = old.id;
      end;

      create table items_v2 (
        id             integer primary key,
        source_id      integer not null references sources(id) on delete cascade,
        kind           text not null,
        path           text not null,       -- relative to the source root, '/' separated; an account's item: its trail and name
        title          text not null,
        ext            text not null,
        size           integer not null,
        mtime          integer not null,
        birthtime      integer,
        inode          integer,
        content_hash   blob,
        state          text not null check (state in ('pending', 'indexed', 'meta_only', 'error')),
        error          text,
        indexed_at     integer,
        words          text not null default '',
        name_date      integer,
        listened       integer not null default 0,
        external_id    text,                -- the id a plugin gave; null for a file of a folder
        version        text,                -- what the plugin said the content was at
        parent_id      integer references items(id) on delete cascade,
        author_name    text,
        author_address text,
        link           text
      ) strict;
      insert into items_v2(id, source_id, kind, path, title, ext, size, mtime, birthtime, inode, content_hash, state, error, indexed_at, words, name_date, listened)
        select id, source_id, kind, path, title, ext, size, mtime, birthtime, inode, content_hash, state, error, indexed_at, words, name_date, listened from items;
      drop table items;
      alter table items_v2 rename to items;
      -- One file per path in a folder; an account's items are told apart by their ids. Lookups by path read it too.
      create unique index items_path on items(source_id, path, coalesce(external_id, ''));
      create unique index items_external on items(source_id, external_id) where external_id is not null;
      create index items_parent on items(parent_id) where parent_id is not null;
      create index items_mtime on items(mtime);
      create index items_state on items(state);
      create index items_unheard on items(kind) where listened = 0 and kind in ('audio', 'video');
      create trigger items_ai after insert on items begin
        insert into items_fts(rowid, title, path, words) values (new.id, new.title, new.path, new.words);
      end;
      create trigger items_ad after delete on items begin
        insert into items_fts(items_fts, rowid, title, path, words) values ('delete', old.id, old.title, old.path, old.words);
      end;
      create trigger items_au after update of title, path, words on items
      when old.title is not new.title or old.path is not new.path or old.words is not new.words begin
        insert into items_fts(items_fts, rowid, title, path, words) values ('delete', old.id, old.title, old.path, old.words);
        insert into items_fts(rowid, title, path, words) values (new.id, new.title, new.path, new.words);
      end;
      create trigger items_count_ai after insert on items begin
        insert into item_counts(source_id, state, n) select new.source_id, new.state, 0
          where not exists (select 1 from item_counts where source_id = new.source_id and state = new.state);
        update item_counts set n = n + 1 where source_id = new.source_id and state = new.state;
      end;
      create trigger items_count_ad after delete on items begin
        update item_counts set n = n - 1 where source_id = old.source_id and state = old.state;
      end;
      create trigger items_count_au after update of source_id, state on items
        when old.source_id is not new.source_id or old.state is not new.state begin
        update item_counts set n = n - 1 where source_id = old.source_id and state = old.state;
        insert into item_counts(source_id, state, n) select new.source_id, new.state, 0
          where not exists (select 1 from item_counts where source_id = new.source_id and state = new.state);
        update item_counts set n = n + 1 where source_id = new.source_id and state = new.state;
      end;

      create table recipients (
        item_id integer not null references items(id) on delete cascade,
        ord     integer not null,
        name    text,
        address text,
        primary key (item_id, ord)
      ) strict, without rowid;
      -- Where reading an account stands: see SyncState in types.ts.
      create table source_sync (
        source_id      integer primary key references sources(id) on delete cascade,
        cursor         text,
        complete       integer not null default 0,
        account        text,                -- JSON Account, as the last sign-in found it
        error          text,
        sign_in_failed integer not null default 0,
        synced_at      integer
      ) strict;
    `)
    if (seq) {
      db.run("delete from sqlite_sequence where name = 'sources'")
      db.query("insert into sqlite_sequence(name, seq) values ('sources', ?)").run(seq.seq)
    }
  },
  // A copy of a device's catalog may hold an account's messages, by subject and sender: no text is kept for them.
  `
  alter table remote_items add column account integer not null default 0;
  alter table remote_items add column author_name text not null default '';
  alter table remote_items add column author_address text not null default '';
  alter table remote_items add column link text not null default '';
  `,
  // The other places an account's item is in, such as a message's other labels: the path it would have in each.
  `
  create table item_places (
    item_id integer not null references items(id) on delete cascade,
    path    text not null,
    primary key (item_id, path)
  ) strict, without rowid;
  `,
  // A queue entry names an item, so what an account gives waits in the queue as a file does
  // (docs/adr/0001-source-plugins.md). An entry is work to do: each is made again from an item that waits, the
  // second pass over a long file as 'rest'. A removal is no longer queued. Dropping the table drops its indexes
  // and triggers.
  `
  drop table index_queue;
  create table index_queue (
    id          integer primary key autoincrement,
    item_id     integer not null unique references items(id) on delete cascade,
    reason      text not null,
    enqueued_at integer not null,
    not_before  integer not null default 0,
    attempts    integer not null default 0,
    last_error  text,
    prio        integer not null default 0
  ) strict;
  create index index_queue_prio on index_queue(prio);
  create index index_queue_rest on index_queue(enqueued_at) where reason = 'rest';
  update row_counts set n = 0 where name = 'queue';
  create trigger index_queue_count_ai after insert on index_queue begin
    update row_counts set n = n + 1 where name = 'queue';
  end;
  create trigger index_queue_count_ad after delete on index_queue begin
    update row_counts set n = n - 1 where name = 'queue';
  end;
  insert into index_queue(item_id, reason, enqueued_at, prio)
    select id, reason, unixepoch(),
      (case when reason = 'rest' then 5 when kind in ('audio', 'video') then 4 when kind = 'image' then 3
            when size > 1048576 or parent_id is not null then 2 else 1 end) * 10000000000000 + 9999999999999 - mtime
    from (select *, case when length(content_hash) = 0 and indexed_at is not null then 'rest' else 'resume' end reason
          from items where state = 'pending');
  `,
  // v27: a file of a folder is named and versioned as its plugin gives it (packages/source-folder): its id is its path
  // and its version its size and times, so the first listing finds every file as it is stored and reads none again.
  // Code that the folder leaves out is given by name alone, and its version says so.
  `
  update items set external_id = path,
    version = size || '-' || mtime || '-' || coalesce(birthtime, '') || case
      when kind = 'code' and coalesce((select json_extract(s.config, '$.includeCode') from sources s where s.id = items.source_id), 0) = 0 then '+name'
      else '' end
  where external_id is null and source_id in (select id from sources where kind = 'folder');
  `,
  // v28: a folder is a source as an account is. Its rules are the settings of the plugin `folder`, under the
  // names of that plugin's fields, beside the collections every source has.
  `
  update sources set config = json_object(
    'settings', json_object(
      'exclude', json(coalesce(json_extract(config, '$.excludeGlobs'), '[]')),
      'includeCode', json(case when json_extract(config, '$.includeCode') then 'true' else 'false' end),
      'readAnyway', json(coalesce(json_extract(config, '$.readAnyway'), '[]'))),
    'collections', json_object())
  where kind = 'folder';
  `,
]

export const SCHEMA_VERSION = MIGRATIONS.length

function currentVersion(db: Database): number {
  if (!db.query("select 1 from sqlite_schema where type = 'table' and name = 'meta'").get()) return 0
  const row = db.query("select value from meta where key = 'schema_version'").get() as { value: string } | null
  return row ? Number(row.value) : 0
}

/**
 * Brings the schema up to `target` (default SCHEMA_VERSION) in one transaction. Foreign keys are off while
 * migrations run, so a migration can rebuild a referenced table; the result is checked before commit.
 */
export function migrate(db: Database, target = SCHEMA_VERSION): void {
  const fk = (db.query('pragma foreign_keys').get() as { foreign_keys: number }).foreign_keys
  // A no-op inside a transaction, so it is set before the migration transaction starts.
  db.run('pragma foreign_keys = off')
  try {
    db.transaction(() => {
      const from = currentVersion(db)
      if (from > SCHEMA_VERSION) throw new Error(`database schema ${from} is newer than this build (${SCHEMA_VERSION})`)
      if (from >= target) return
      for (let v = from; v < target; v++) {
        const m = MIGRATIONS[v]!
        if (typeof m === 'string') db.run(m)
        else m(db)
      }
      const broken = db.query('pragma foreign_key_check').all()
      if (broken.length) throw new Error(`migration to schema ${target} broke ${broken.length} foreign key references`)
      db.query("insert or replace into meta(key, value) values ('schema_version', ?)").run(String(target))
    }).immediate()
  } finally {
    if (fk) db.run('pragma foreign_keys = on')
  }
}

/** At most this many dates are kept per file, the most written first: past that a file is a log, not a dated document. */
const MAX_ITEM_DATES = 200

/** `lead` of a date that is the file's own (when a photo was taken) and not one written in its text. */
export const OWN_DATE = 2

/** Replaces the dates stored for a file with those written in `texts`, its passages in order, and `days`, which are the file's own. */
export function writeItemDates(db: Database, itemId: number, texts: string[], days: number[] = []): void {
  db.query('delete from item_dates where item_id = ?').run(itemId)
  const insert = db.query('insert into item_dates(item_id, day, n, lead) values (?, ?, ?, ?)')
  const dates = textDates(texts).sort((a, b) => Number(b.lead) - Number(a.lead) || b.n - a.n)
  for (const d of dates.slice(0, MAX_ITEM_DATES)) insert.run(itemId, d.day, d.n, d.lead ? 1 : 0)
  for (const day of days) db.query('insert or replace into item_dates(item_id, day, n, lead) values (?, ?, 1, ?)').run(itemId, day, OWN_DATE)
}

/** Identifies a passage by what its embedding is made from: the file name used as its title, and its text. */
export function passageHash(title: string, text: string): Uint8Array {
  return new Uint8Array(new Bun.CryptoHasher('sha256').update(title).update('\0').update(text).digest().buffer, 0, 16)
}

/** For read-only connections, which cannot migrate. */
export function assertSchema(db: Database): void {
  const v = currentVersion(db)
  if (v !== SCHEMA_VERSION) throw new Error(`database schema is ${v}, this build needs ${SCHEMA_VERSION}; open it read-write once to migrate`)
}
