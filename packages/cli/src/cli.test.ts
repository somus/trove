import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { serveEngine } from '@trove/core/rpc/index'
import { type FakeEngine, createFakeEngine } from '@trove/core/testing/fake-engine'

const MAIN = join(import.meta.dir, 'main.ts')

let dir: string
let engine: FakeEngine
let server: { close(): Promise<void> }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'trove-cli-'))
  engine = createFakeEngine()
  server = await serveEngine(engine, join(dir, 'core.sock'))
})

afterAll(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

/** Runs the CLI in a subprocess. Async so the in-process daemon keeps serving. */
async function trove(args: string[], dataDir = dir, stdin?: string) {
  const proc = Bun.spawn([process.execPath, MAIN, ...args], {
    env: { ...process.env, TROVE_DATA_DIR: dataDir, TZ: 'UTC' },
    stdin: stdin === undefined ? 'ignore' : new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { stdout, stderr, code }
}

const lastCall = (method: string) => engine.calls.filter(([m]) => m === method).at(-1)?.[1]

describe('trove against a running daemon', () => {
  test('an account is added with its password read from standard input, never from the command line', async () => {
    const kinds = await trove(['account', 'kinds'])
    expect(kinds.stdout).toBe('imap  Mail (IMAP): --host Server, --port Port (993), --user User name, Password or app password (asked for), --link Webmail link to a message; --preset gmail\n')

    const added = await trove(['account', 'add', 'imap', '--host', 'imap.example.org', '--user', 'me@example.org', '--name', 'Work'], dir, 'hunter2\n')
    expect(added).toMatchObject({ code: 0, stdout: 'Added source 9 "Work"; reading started. `trove account show 9` lists its mailboxes.\n' })
    expect(lastCall('addSource')).toEqual({ plugin: 'imap', name: 'Work', fields: { host: 'imap.example.org', user: 'me@example.org', password: 'hunter2' } })

    // A preset fills in what the provider fixes, and what is given outright stands over it.
    await trove(['account', 'add', 'imap', '--preset', 'gmail', '--user', 'me@gmail.com', '--port', '143'], dir, 'hunter2\n')
    expect(lastCall('addSource')).toEqual({ plugin: 'imap', fields: { host: 'imap.gmail.com', port: '143', link: 'https://mail.google.com/{messageId}', user: 'me@gmail.com', password: 'hunter2' } })
    expect((await trove(['account', 'add', 'imap', '--preset', 'yahoo'])).stderr).toContain('has no preset named yahoo; there are: gmail')

    const flag = await trove(['account', 'add', 'imap', '--host', 'h', '--user', 'u', '--password', 'hunter2'])
    expect(flag.code).toBe(2)
    expect(flag.stderr).toContain('--password is not taken on the command line')
    // A setting that is missing is asked for too, in the order the kind lists them.
    await trove(['account', 'add', 'imap', '--host', 'h'], dir, 'u\nsecret\n')
    expect(lastCall('addSource')).toEqual({ plugin: 'imap', fields: { host: 'h', user: 'u', password: 'secret' } })
    const none = await trove(['account', 'add', 'imap', '--host', 'h', '--user', 'u'], dir, '')
    expect(none.stderr).toContain('Password or app password is missing')
    const refused = await trove(['account', 'add', 'imap', '--host', 'h', '--user', 'u'], dir, 'wrong\n')
    expect(refused).toMatchObject({ code: 1, stderr: 'trove: the sign-in was refused\n' })
    expect((await trove(['account', 'add', 'pop3'])).stderr).toContain('no kind of account named pop3; there is: imap')
    expect((await trove(['account'])).stderr).toContain('usage: trove account kinds')
  })

  test('an account shows its mailboxes, reads or skips them by name, and signs in again', async () => {
    const shown = await trove(['account', 'show', '9'])
    expect(shown.stdout.replace(/Last read .*/, 'Last read <when>')).toBe(
      [
        'me@example.org  (Mail (IMAP))',
        '  Server: imap.example.org',
        '  Port: 993',
        '  User name: me@example.org',
        '  Last read <when>',
        '',
        'Mailboxes',
        '  [x] INBOX',
        '  [x] Clubs/Chess',
        '  [ ] Junk',
        '',
        'Read or leave out a mailbox with: trove account read | skip 9 <mailbox>',
        '',
      ].join('\n'),
    )
    const read = await trove(['account', 'read', '9', 'junk'])
    expect(read.stdout).toBe('Changed. me@example.org is being read again.\n')
    expect(lastCall('updateAccount')).toEqual({ id: 9, collections: { Junk: true } })
    await trove(['account', 'skip', '9', 'Clubs/Chess', 'INBOX'])
    expect(lastCall('updateAccount')).toEqual({ id: 9, collections: { 'Clubs.Chess': false, INBOX: false } })
    expect((await trove(['account', 'skip', '9', 'Nowhere'])).stderr).toBe('trove: me@example.org has no mailbox named Nowhere; `trove account show 9` lists them\n')

    const signin = await trove(['account', 'signin', '9'], dir, 'new password\n')
    expect(signin.stdout).toBe('Signed in. me@example.org is being read again.\n')
    expect(lastCall('updateAccount')).toEqual({ id: 9, fields: { password: 'new password' } })
    await trove(['account', 'signin', '9', '--host', 'mail.example.org'], dir, 'pw\n')
    expect(lastCall('updateAccount')).toEqual({ id: 9, fields: { host: 'mail.example.org', password: 'pw' } })
    expect((await trove(['account', 'signin', '9'], dir, 'wrong\n')).stderr).toBe('trove: the sign-in was refused\n')
  })

  test('search prints chips, ranked hits, provenance and snippets', async () => {
    const r = await trove(['search', 'budget', 'pdf', 'in', 'ngo'])
    expect(r.code).toBe(0)
    expect(r.stdout).toBe(
      [
        '[PDF] [In: NGO]  1 result in 3 ms',
        '',
        '1. budget plan.pdf',
        '   Macintosh HD › NGO Drive › grants · modified 14 Mar 2026',
        '   the budget for budget plan.pdf',
        '',
      ].join('\n'),
    )
    // Not a TTY: no ANSI codes.
    expect(r.stdout).not.toContain('\x1b[')
    expect(lastCall('search')).toEqual({ query: 'budget pdf in ngo', limit: 10, mode: 'hybrid', personal: true })
  })

  test('search marks offline items and passes --limit and --keyword', async () => {
    const r = await trove(['search', 'old', '--limit', '3', '--keyword'])
    expect(r.stdout).toContain('Backup › Old Backup › old · modified 8 Jun 2019 · offline')
    expect(r.stdout.split('\n')[0]).toBe('1 result in 3 ms (keyword only)')
    expect(lastCall('search')).toEqual({ query: 'old', limit: 3, mode: 'keyword', personal: true })
  })

  test('search --json prints the raw response', async () => {
    const r = await trove(['search', 'budget', '--json'])
    const body = JSON.parse(r.stdout)
    expect(body.hits).toHaveLength(3)
    expect(body.parsed.text).toBe('budget')
  })

  test('sources and status', async () => {
    const sources = await trove(['sources'])
    expect(sources.stdout).toContain(`   1  Documents  [idle]  1 indexed\n      ${join('/', 'Users/me/Documents')}`)
    expect(sources.stdout).toContain('Old Backup  [offline]')
    const status = await trove(['status'])
    expect(status.stdout).toContain('trove 0.0.1-test  indexing: idle  embedder: fake-model (ready)')
    expect(status.stdout).toContain('database 4.0 KB')
  })

  test('add, rescan, remove', async () => {
    const add = await trove(['add', 'relative/Projects', '--name', 'Projects', '--code'])
    expect(add.stdout).toContain('Added source 4 "Projects"')
    expect(lastCall('addSource')).toEqual({ plugin: 'folder', name: 'Projects', fields: { folder: join(process.cwd(), 'relative/Projects'), includeCode: true } })
    expect((await trove(['rescan', '4'])).stdout).toBe('Rescanning source 4\n')
    expect((await trove(['remove', '4'])).stdout).toBe('Removed source 4\n')
    expect(lastCall('removeSource')).toEqual({ id: 4 })
  })

  test('contexts', async () => {
    expect((await trove(['context', 'list'])).stdout).toBe('  10  NGO: NGO Drive\n')
    expect((await trove(['context', 'save', 'Home', '1', '3'])).stdout).toBe('Saved context 11 "Home"\n')
    expect((await trove(['context', 'save', 'home', '1'])).stdout).toBe('Saved context 11 "home"\n')
    expect(lastCall('saveContext')).toEqual({ id: 11, name: 'home', sourceIds: [1] })
    expect((await trove(['context', 'remove', '11'])).stdout).toBe('Removed context 11\n')
  })

  test('config shows the indexing settings and changes them, lists included', async () => {
    const shown = (await trove(['config'])).stdout
    expect(shown).toContain('  onBattery     recent')
    expect(shown).toContain('  exclude.projectFolders  vendor, Vendor, third_party, build')
    expect(shown).toContain('  unread.extensions       pem, key, p12')
    expect(shown).toContain('  hours         any time')
    expect(shown).toContain('  pictures      off')
    // A run from source is not an install that the system can start.
    expect(shown).toContain('  startAtLogin  no ')
    const login = await trove(['config', 'set', 'startAtLogin', 'on'])
    expect(login.code).not.toBe(0)
    expect(login.stderr).toContain('cannot be started')
    expect((await trove(['config', 'set', 'pictures', 'on'])).code).toBe(0)
    expect(lastCall('setIndexing')).toEqual({ pictures: true })
    expect((await trove(['config', 'reset', 'pictures'])).code).toBe(0)
    expect(shown).toContain('  audio         off')
    expect((await trove(['config', 'set', 'audio', 'on'])).code).toBe(0)
    expect(lastCall('setIndexing')).toEqual({ audio: true })
    expect((await trove(['config', 'reset', 'audio'])).code).toBe(0)
    expect(shown).toContain('  video         off')
    expect((await trove(['config', 'set', 'video', 'on'])).code).toBe(0)
    expect(lastCall('setIndexing')).toEqual({ video: true })
    expect((await trove(['config', 'reset', 'video'])).code).toBe(0)
    // With audio and video off nothing is written down, and that is said rather than a bare "Changed."
    expect(shown).toContain('does nothing while audio and video are off')
    expect((await trove(['config', 'set', 'transcripts', 'on'])).stdout).toContain('Nothing is written down while audio and video are off')
    expect((await trove(['config', 'reset', 'transcripts'])).code).toBe(0)
    expect((await trove(['config', 'set', 'onBattery', 'all'])).code).toBe(0)
    expect((await trove(['config', 'set', 'hours', '22:00-07:00'])).code).toBe(0)
    expect((await trove(['config', 'remove', 'exclude.projectFolders', 'build', 'dist'])).stdout).toContain('scanned again')
    expect((await trove(['config', 'add', 'exclude.patterns', 'Archive/**'])).code).toBe(0)
    expect(lastCall('setIndexing')).toMatchObject({ onBattery: 'all', hours: { from: '22:00', to: '07:00' }, exclude: { patterns: ['Archive/**'] } })
    expect((lastCall('setIndexing') as { exclude: { projectFolders: string[] } }).exclude.projectFolders).not.toContain('build')
    const changed = (await trove(['config'])).stdout
    expect(changed).toContain('* onBattery     all')
    expect(changed).toContain('* hours         22:00-07:00')
    expect(changed).toContain('* exclude.patterns        Archive/**')
    // One key back to its default, then all of them.
    await trove(['config', 'reset', 'exclude.projectFolders'])
    expect((lastCall('setIndexing') as { exclude: object }).exclude).toEqual({ patterns: ['Archive/**'] })
    await trove(['config', 'reset', 'all'])
    expect(lastCall('setIndexing')).toEqual({})
    expect((await trove(['config', 'set', 'onBattery', 'sometimes'])).stderr).toContain('recent, all or nothing')
    expect((await trove(['config', 'add', 'exclude.things', 'x'])).stderr).toContain('exclude.folders')
    // Which names are never read is a list like the others.
    await trove(['config', 'remove', 'unread.nameStarts', 'secret'])
    expect((lastCall('setIndexing') as { unread: { nameStarts: string[] } }).unread.nameStarts).not.toContain('secret')
    await trove(['config', 'reset', 'all'])
    // More than twenty runs of the command: in the Windows test machine they twice took longer than the usual 5 s.
  }, 20_000)

  test('excluded lists what a source leaves out and why', async () => {
    const out = (await trove(['excluded', '1'])).stdout
    expect(out).toContain('node_modules/  (dependency or system folder)')
    expect(out).toContain('.env  (hidden)')
    expect(out).toContain('Photos/coco/  (looks like a dataset: 600 files listed by name)')
    expect(out).toContain('To read one anyway: trove read 1 add <folder>')
    expect(lastCall('listSkipped')).toEqual({ sourceId: 1, limit: 200 })
  })

  test('read reads a folder that looks like a dataset anyway, and undoes it', async () => {
    expect((await trove(['read', '1'])).stdout).toContain('reads no folder that looks like a dataset')
    expect((await trove(['read', '1', 'add', 'Photos/coco/'])).stdout).toContain('is being scanned again')
    expect(lastCall('setSourceReadAnyway')).toEqual({ id: 1, folders: ['Photos/coco'] })
    expect((await trove(['read', '1'])).stdout.trim()).toBe('Photos/coco')
    expect((await trove(['sources'])).stdout).toContain('read anyway: Photos/coco  (trove read 1)')
    await trove(['read', '1', 'remove', 'Photos/coco/'])
    expect(lastCall('setSourceReadAnyway')).toEqual({ id: 1, folders: [] })
    expect((await trove(['read', '1', 'keep'])).stderr).toContain('usage: trove read')
  })

  test('failed lists the files of a source that could not be read and why', async () => {
    const out = (await trove(['failed', '1', '--limit', '5'])).stdout
    expect(out).toContain('Videos/broken.mp4  (the file could not be read: no video stream)')
    expect(out).toContain('trove rescan 1')
    expect(lastCall('listFailed')).toEqual({ sourceId: 1, limit: 5 })
  })

  test('exclude gives one source patterns of its own', async () => {
    expect((await trove(['exclude', '1'])).stdout).toContain('has no exclusions of its own')
    await trove(['exclude', '1', 'add', 'Codex/**', '*.log'])
    expect(lastCall('setSourceIgnore')).toEqual({ id: 1, patterns: ['Codex/**', '*.log'] })
    expect((await trove(['sources'])).stdout).toContain('its own exclusions: Codex/**, *.log')
    await trove(['exclude', '1', 'remove', '*.log'])
    expect(lastCall('setSourceIgnore')).toEqual({ id: 1, patterns: ['Codex/**'] })
    expect((await trove(['exclude', '1'])).stdout.trim()).toBe('Codex/**')
    expect((await trove(['exclude', '1', 'add'])).stderr).toContain('usage: trove exclude')
  })

  test('pause and resume', async () => {
    expect((await trove(['pause'])).stdout).toBe('Indexing paused\n')
    expect(lastCall('setPaused')).toEqual({ paused: true })
    await trove(['resume'])
    expect(lastCall('setPaused')).toEqual({ paused: false })
  })

  test('errors', async () => {
    const engineError = await trove(['remove', '99'])
    expect(engineError).toMatchObject({ code: 1, stderr: 'trove: no source with id 99\n' })
    const badId = await trove(['remove', 'abc'])
    expect(badId.code).toBe(2)
    expect(badId.stderr).toContain('expected a numeric source id, got abc')
    const unknown = await trove(['frobnicate'])
    expect(unknown.code).toBe(2)
    expect(unknown.stderr).toContain('unknown command: frobnicate')
    const badFlag = await trove(['search', 'x', '--nope'])
    expect(badFlag.code).toBe(2)
  })

  test('a second daemon refuses to start', async () => {
    const r = await trove(['daemon'])
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('a trove daemon is already running')
  })

  test('update --check asks the daemon to look now and says what is out', async () => {
    const r = await trove(['update', '--check'])
    expect(r.stdout).toBe('trove 0.0.2 is out (this is 0.0.1-test). It is installed by itself while the panel is not in use, or now with: trove update\nWhat changed: https://example.test/releases/v0.0.2\n')
    expect(lastCall('updates')).toEqual({ now: true })
  })

  test('update auto on and off switch the installing of what is found', async () => {
    expect((await trove(['update', 'auto', 'off'])).stdout).toBe('trove says when a new release is out, and leaves installing it to you: trove update\n')
    expect(lastCall('updates')).toEqual({ auto: false })
    expect((await trove(['update', 'auto', 'on'])).stdout).toBe('trove installs a new release by itself, while the panel is not in use.\n')
    expect((await trove(['update', 'auto'])).stderr).toContain('usage: trove update [--check | on | off | auto on | auto off]')
  })

  test('update on and off switch the daily check', async () => {
    expect((await trove(['update', 'off'])).stdout).toBe('trove does not look for new releases. To look once: trove update --check\n')
    expect(lastCall('updates')).toEqual({ check: false })
    expect((await trove(['update', 'on'])).stdout).toBe('trove asks GitHub once a day whether there is a new release.\n')
    expect(lastCall('updates')).toEqual({ check: true })
    expect((await trove(['update', 'sometimes'])).code).toBe(2)
  })

  test('update replaces a build, never a source checkout', async () => {
    const r = await trove(['update'])
    expect(r.code).toBe(1)
    expect(r.stderr).toBe('trove: this trove runs from its source: update it with git pull\n')
  })

  test.skipIf(process.platform === 'win32')('Ctrl-C while a file is copied from another device stops the copy', async () => {
    const real = { p2pStatus: engine.p2pStatus, getRemoteFile: engine.getRemoteFile, cancelRemoteFile: engine.cancelRemoteFile }
    const device = 'a3c5271bd6'.repeat(4)
    let cancel!: (input: unknown) => void
    let started!: () => void
    const copying = new Promise<void>((go) => (started = go))
    const cancelled = new Promise<unknown>((go) => (cancel = go))
    engine.p2pStatus = async () => ({ ...(await real.p2pStatus()), peers: [{ id: device, name: 'Server' }] }) as never
    // The copy ends only when it is cancelled, as the daemon's does: it refuses with that word.
    engine.getRemoteFile = async () => (started(), await cancelled, Promise.reject(new Error('cancelled')))
    engine.cancelRemoteFile = async (input) => cancel(input)
    try {
      const proc = Bun.spawn([process.execPath, MAIN, 'get', `${device.slice(0, 10)}:42`], { env: { ...process.env, TROVE_DATA_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
      await copying
      // The signal handler is in place before the copy is asked for.
      proc.kill('SIGINT')
      expect(await cancelled).toEqual({ device, itemId: 42 })
      expect(await proc.exited).toBe(130)
      expect(await new Response(proc.stderr).text()).toBe('Cancelled\n')
      expect(await new Response(proc.stdout).text()).toBe('')
    } finally {
      Object.assign(engine, real)
    }
  })

  test('peer list says where a connection goes and which devices run an older trove', async () => {
    const real = { p2pStatus: engine.p2pStatus, removePeer: engine.removePeer }
    const removed: unknown[] = []
    engine.removePeer = async (input) => void removed.push(input)
    const peer = (id: string, name: string, version: string | null, older: boolean, at?: string, added: string[] = []) => ({ id: id.repeat(8), name, connected: true, path: 'direct' as const, ...(at ? { at } : {}), version, added: added.map((name) => ({ id: `id-of-${name}`, name })), older, newer: false, accounts: [], files: 0, sources: [] })
    engine.p2pStatus = async () => ({
      ...(await real.p2pStatus()),
      enabled: true,
      id: 'me',
      asking: { id: 'ddddd', name: 'Phone', code: '123 456', expiresAt: 0 },
      peers: [peer('aaaaa', 'Studio Mac', '0.3.10', false, '100.64.0.2:47610', ['Server']), peer('bbbbb', 'Server', '0.3.9', true), peer('ccccc', 'Old Laptop', null, true)],
    })
    try {
      const lines = (await trove(['peer', 'list'])).stdout.split('\n').filter((l) => l.startsWith('  '))
      expect(lines).toEqual([
        '  aaaaaaaaaa  Studio Mac  connected (direct at 100.64.0.2:47610)  shares nothing  let in Server',
        '  bbbbbbbbbb  Server  connected (direct)  shares nothing  runs an older trove (0.3.9)',
        '  cccccccccc  Old Laptop  connected (direct)  shares nothing  runs an older trove',
      ])
      expect((await trove(['peer', 'list'])).stdout).toContain('Phone asks to join and should show 123 456  (trove peer approve | decline)')
      // Removed alone, the devices it let in stay; with them, the ones that were listed go and no others.
      expect((await trove(['peer', 'remove', 'aaaaa'])).stdout).toBe('Removed Studio Mac from the group\nServer stays in the group (--with-added removes it too)\n')
      expect((await trove(['peer', 'remove', 'aaaaa', '--with-added'])).stdout).toBe('Removed Studio Mac, Server from the group\n')
      expect(removed).toEqual([{ id: 'aaaaa'.repeat(8) }, { id: 'aaaaa'.repeat(8), withAdded: ['id-of-Server'] }])
      // Sharing that could not start says why, where the id would be.
      engine.p2pStatus = async () => ({ ...(await real.p2pStatus()), enabled: true, id: null, error: 'the key is elsewhere' })
      expect((await trove(['peer', 'list'])).stdout).toContain('  could not start: the key is elsewhere  ')
    } finally {
      Object.assign(engine, real)
    }
  })

  test('peer list and peer share say which devices still have a copy of what is no longer shared, and which may', async () => {
    const real = { p2pStatus: engine.p2pStatus, setShared: engine.setShared }
    const source = (await engine.status()).sources[0]!.source
    const peer = (name: string, connected: boolean, sure: boolean) => ({ id: name, name, connected, path: null, version: null, added: [], older: false, newer: false, accounts: [], files: 0, sources: [], copies: [{ id: source.id, sure }] })
    engine.setShared = async () => {}
    engine.p2pStatus = async () => ({ ...(await real.p2pStatus()), enabled: true, id: 'me', peers: [peer('Laptop', false, true), peer('Studio Mac', true, true), peer('Old Laptop', false, false), peer('Old Desktop', true, false)] })
    try {
      // The one that is connected is dropping its copy as this is asked.
      // One on an older Trove is named apart, connected or not: it drops its copy, and cannot say that it has.
      const line = `No longer shared or listed, with a copy left until the device next connects: ${source.name} [${source.id}] on Laptop\nNo longer shared or listed, with a copy that may be left on a device whose Trove is too old to say: ${source.name} [${source.id}] on Old Laptop, Old Desktop\n`
      expect((await trove(['peer', 'list'])).stdout).toContain(line)
      expect((await trove(['peer', 'share', 'none'])).stdout).toBe(`Nothing is shared with the group\n${line}`)
    } finally {
      Object.assign(engine, real)
    }
  })

  test('peer approve lets the asking device in only with the digits it shows; decline turns it away', async () => {
    const real = { p2pStatus: engine.p2pStatus, peerAnswer: engine.peerAnswer }
    const answers: unknown[] = []
    let asking: { id: string; name: string; code: string; expiresAt: number } | null = { id: 'ddddd', name: 'Phone', code: '123 456', expiresAt: 0 }
    engine.p2pStatus = async () => ({ ...(await real.p2pStatus()), enabled: true, id: 'me', asking })
    engine.peerAnswer = async (input) => void answers.push(input)
    try {
      // Not at a terminal, the digits have to be given.
      expect((await trove(['peer', 'approve'])).stderr).toContain('Phone asks to join. Run: trove peer approve <the six digits it shows>')
      expect((await trove(['peer', 'approve', '654321'])).stderr).toContain('it shows other digits than those')
      expect(answers).toEqual([])
      expect((await trove(['peer', 'approve', '123', '456'])).stdout).toBe('Allowed Phone\n')
      expect((await trove(['peer', 'approve', '123456'])).stdout).toBe('Allowed Phone\n')
      expect((await trove(['peer', 'decline'])).stdout).toBe("Didn't allow Phone. The invite is over.\n")
      expect(answers).toEqual([{ id: 'ddddd', approve: true }, { id: 'ddddd', approve: true }, { id: 'ddddd', approve: false }])
      asking = null
      expect((await trove(['peer', 'approve', '123456'])).stderr).toContain('no device is asking to join')
    } finally {
      Object.assign(engine, real)
    }
  })

  test('get searches for a file when it is not given a reference, and takes the best match on another device', async () => {
    const real = { search: engine.search, p2pStatus: engine.p2pStatus, getRemoteText: engine.getRemoteText }
    const device = 'a3c5271bd6'.repeat(4)
    const asked: unknown[] = []
    engine.p2pStatus = async () => ({ ...(await real.p2pStatus()), peers: [{ id: device, name: 'Server' }] }) as never
    engine.getRemoteText = async (input) => (asked.push(input), { title: 'kiln notes.md', text: 'Firing schedule', truncated: false })
    try {
      // The first match is on this device, where there is nothing to copy; the next is on another.
      const local = (await real.search({ query: 'budget', limit: 1 })).hits[0]!
      engine.search = async (input) => ({
        ...(await real.search(input)),
        hits: input.query === 'kiln notes' ? [local, { ...local, itemId: 42, title: 'kiln notes.md', provenance: { ...local.provenance, device: { id: device, name: 'Server' } } }] : [local],
      })
      const r = await trove(['get', 'kiln', 'notes', '--text'])
      expect(r.stdout).toBe('Firing schedule\n')
      expect(r.stderr).toBe('kiln notes.md on Server\n')
      expect(asked).toEqual([{ device, itemId: 42 }])
      const none = await trove(['get', 'budget', '--text'])
      expect(none.code).toBe(1)
      expect(none.stderr).toBe('trove: nothing on another device matches: budget\n')
      expect(asked).toHaveLength(1)
    } finally {
      Object.assign(engine, real)
    }
  })

  test('log lists what was given out, and forgets it', async () => {
    expect((await trove(['log'])).stdout).toBe('Nothing was given to another device or an agent.\n')
    engine.givenOut = [
      { at: 1_750_000_300, via: 'mcp', who: 'an-agent', act: 'search', what: 'kiln', place: null, n: 3 },
      { at: 1_750_000_200, via: 'mcp', who: 'an-agent', act: 'text', what: 'kiln notes.md', place: 'Studio Mac', n: 1 },
      { at: 1_750_000_100, via: 'device', who: 'Server', act: 'file', what: 'plan\u001b[2J.pdf', place: 'Pottery', n: 1 },
      { at: 1_750_000_000, via: 'device', who: 'Server', act: 'text', what: 'a.txt', place: 'Pottery', n: 212 },
    ]
    try {
      expect((await trove(['log', '--limit', '20'])).stdout).toBe(
        [
          '2025-06-15 15:11  an-agent (MCP)  searched for "kiln": 3 results',
          '2025-06-15 15:10  an-agent (MCP)  read the text of kiln notes.md  (Studio Mac)',
          '2025-06-15 15:08  Server          copied plan\ufffd[2J.pdf  (Pottery)',
          '2025-06-15 15:06  Server          read the text of a.txt and 211 more  (Pottery)',
          '',
        ].join('\n'),
      )
      expect(lastCall('given')).toEqual({ limit: 20 })
      expect(JSON.parse((await trove(['log', '--json'])).stdout)).toHaveLength(4)
      expect((await trove(['log', 'clear'])).stdout).toBe('Forgot what was given out\n')
      expect(lastCall('given')).toEqual({ clear: true })
      expect((await trove(['log', 'everything'])).code).not.toBe(0)
    } finally {
      engine.givenOut = []
    }
  })

  test('stop asks the daemon to shut down', async () => {
    expect((await trove(['stop'])).stdout).toBe('trove daemon stopped\n')
    expect(engine.shutdownCalled).toBe(true)
  })
})

describe('trove without a daemon', () => {
  test('status and stop say it is not running', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'trove-cli-empty-'))
    try {
      expect((await trove(['status'], empty)).stdout).toBe('trove daemon is not running. Start it with: trove daemon\n')
      expect((await trove(['stop'], empty)).stdout).toBe('trove daemon is not running\n')
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('trove mcp', () => {
  test('settings subcommands and refusal when disabled', async () => {
    const home = mkdtempSync(join(tmpdir(), 'trove-cli-mcp-'))
    try {
      expect((await trove(['mcp', 'status'], home)).stdout).toBe('MCP access: disabled\nScope: all folders\n')
      const refused = await trove(['mcp'], home)
      expect(refused.code).toBe(1)
      expect(refused.stderr).toContain('MCP access is disabled')
      expect(refused.stdout).toBe('')

      expect((await trove(['mcp', 'enable'], home)).stdout).toBe('MCP access enabled\n')
      const file = join(home, 'settings.json')
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcp: { enabled: true } })

      expect((await trove(['mcp', 'allow-context', '10', '12'], home)).stdout).toBe('MCP access: enabled\nAllowed contexts: 10, 12\n')
      expect((await trove(['mcp', 'allow-source', '1'], home)).stdout).toContain('Allowed sources: 1')
      expect((await trove(['mcp', 'save-to', join(home, 'Inbox')], home)).stdout).toContain(`Copies are saved to: ${join(home, 'Inbox')}\n`)
      expect((await trove(['mcp', 'save-to'], home)).code).not.toBe(0)
      expect((await trove(['mcp', 'save-to', '--clear'], home)).stdout).not.toContain('Copies are saved to')
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcp: { enabled: true, allowedContextIds: [10, 12], allowedSourceIds: [1] } })
      // An account is allowed by a list of its own. With a daemon running, an id of the other kind is refused.
      expect((await trove(['mcp', 'allow-account', '9'], home)).stdout).toContain('Allowed accounts: 9\n')
      expect((await trove(['mcp', 'allow-account', '--clear'], home)).stdout).not.toContain('Allowed accounts')
      expect((await trove(['mcp', 'allow-account', '1'])).stderr).toBe('trove: Documents is a folder: allow it with `trove mcp allow-source 1`\n')
      await trove(['mcp', 'allow-context', '--clear'], home)
      await trove(['mcp', 'disable'], home)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcp: { enabled: false, allowedSourceIds: [1] } })
      expect((await trove(['mcp', 'allow-context'], home)).code).toBe(2)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('changes go through a daemon that runs, and to the file when it does not know them', async () => {
    await trove(['mcp', 'allow-source', '1'])
    expect(lastCall('setMcp')).toEqual({ allowedSourceIds: [1] })
    await trove(['mcp', 'allow-source', '--clear'])
    expect(lastCall('setMcp')).toEqual({ allowedSourceIds: null })

    // An older daemon has no such method. Access is turned off all the same.
    const home = mkdtempSync(join(tmpdir(), 'trove-cli-mcp-'))
    const old = createServer((sock) => {
      sock.on('data', (d) => sock.write(`${JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(String(d)).id, error: { code: -32601, message: 'unknown method: setMcp' } })}\n`))
    })
    await new Promise<void>((resolve) => old.listen(join(home, 'core.sock'), resolve))
    try {
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ mcp: { enabled: true } }))
      expect(await trove(['mcp', 'disable'], home)).toMatchObject({ code: 0, stdout: 'MCP access disabled\n' })
      expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ mcp: { enabled: false } })
    } finally {
      old.close()
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('refuses to start on a settings problem', async () => {
    const home = mkdtempSync(join(tmpdir(), 'trove-cli-mcp-'))
    try {
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ mcp: { enabled: true, allowedSourceIDs: [1] } }))
      const typo = await trove(['mcp'], home)
      expect(typo.code).toBe(1)
      expect(typo.stderr).toContain('unknown key under mcp: allowedSourceIDs')
      expect(typo.stdout).toBe('')
      writeFileSync(join(home, 'settings.json'), '{"mcp": {"enabled": true,')
      const malformed = await trove(['mcp'], home)
      expect(malformed.code).toBe(1)
      expect(malformed.stderr).toContain('settings.json')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('serves MCP over stdio with the allow-list applied', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ mcp: { enabled: true, allowedContextIds: [10] } }))
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MAIN, 'mcp'],
      env: { ...(process.env as Record<string, string>), TROVE_DATA_DIR: dir },
      stderr: 'pipe',
    })
    const client = new Client({ name: 'cli-test', version: '1.0.0' })
    await client.connect(transport)
    try {
      const res = (await client.callTool({ name: 'search', arguments: { query: 'budget' } })) as { content: Array<{ text: string }> }
      expect(JSON.parse(res.content[0]!.text).results.map((r: { itemId: number }) => r.itemId)).toEqual([200])
    } finally {
      await client.close()
    }
  })
})
