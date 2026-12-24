import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { type FakeEngine, createFakeEngine } from '@trove/core/testing/fake-engine'
import type { Settings } from '@trove/core/settings'
import { DISABLED_MESSAGE, createMcpServer } from './mcp.ts'

const open: Array<{ close(): Promise<void> }> = []
afterEach(async () => {
  for (const c of open.splice(0)) await c.close()
})

async function connect(settings: Settings | (() => Settings), engine: FakeEngine = createFakeEngine()) {
  const server = createMcpServer(engine, typeof settings === 'function' ? settings : () => settings)
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1.0.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  open.push(client, server)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean }
    const text = res.content[0]!.text
    return { isError: res.isError === true, text, json: () => JSON.parse(text) }
  }
  return { engine, client, call }
}

const enabled = (mcp: Partial<Settings['mcp']> = {}): Settings => ({ mcp: { enabled: true, ...mcp } })

describe('MCP server', () => {
  test('refuses to start when disabled', () => {
    expect(() => createMcpServer(createFakeEngine(), () => ({ mcp: { enabled: false } }))).toThrow(DISABLED_MESSAGE)
  })

  test('lists its tools, read-only but for the one that saves a copy, with descriptions that explain filters', async () => {
    const { client } = await connect(enabled())
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(['fetch', 'get_file', 'list_sources', 'search'])
    expect(tools.find((t) => t.name === 'get_file')!.annotations?.readOnlyHint).toBe(false)
    tools.splice(tools.findIndex((t) => t.name === 'get_file'), 1)
    const search = tools.find((t) => t.name === 'search')!
    expect(search.description).toContain('last week')
    expect(search.description).toContain('in:"Work Docs"')
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true)
  })

  test('search returns summaries and never full text', async () => {
    const { call } = await connect(enabled())
    const res = await call('search', { query: 'budget pdf', limit: 5 })
    const body = res.json()
    expect(body.filters).toEqual(['PDF'])
    expect(body.results.map((r: { itemId: number }) => r.itemId)).toEqual([100, 200, 300])
    expect(body.results[1]).toEqual({
      itemId: 200,
      title: 'budget plan.pdf',
      kind: 'pdf',
      location: 'Macintosh HD › NGO Drive › grants',
      modified: '2026-03-14',
      online: true,
      snippet: 'the budget for budget plan.pdf',
    })
    expect(res.text).not.toContain('Full text')
  })

  test('search is limited to allowed contexts and a query cannot widen it', async () => {
    const { call, engine } = await connect(enabled({ allowedContextIds: [10] }))
    expect((await call('search', { query: 'budget', limit: 2 })).json().results.map((r: { itemId: number }) => r.itemId)).toEqual([200])
    // Asking for another source explicitly still yields nothing outside the allow-list.
    expect((await call('search', { query: 'budget in:"Old Backup"' })).json().results).toEqual([])
    expect((await call('search', { query: 'budget source:documents' })).json().results).toEqual([])
    // The allow-list goes to the engine as a filter, not as post-filtering.
    expect(engine.calls.find(([m]) => m === 'search')![1]).toEqual({ query: 'budget', limit: 2, local: true, filters: { sourceIds: [2] }, scopeVocabulary: true })
  })

  test('allowed sources and contexts combine', async () => {
    const { call } = await connect(enabled({ allowedContextIds: [10], allowedSourceIds: [1] }))
    expect((await call('search', { query: 'budget' })).json().results.map((r: { itemId: number }) => r.itemId)).toEqual([100, 200])
  })

  test('an account is reached only when it is allowed by name, whatever the other lists say', async () => {
    const ids = async (mcp: Partial<Settings['mcp']>) => {
      const { call } = await connect(enabled(mcp), createFakeEngine({ account: true }))
      const found = (await call('search', { query: 'budget' })).json().results.map((r: { itemId: number }) => r.itemId)
      const listed = (await call('list_sources')).json().sources.map((s: { name: string }) => s.name)
      return { found, listed, fetch: (await call('fetch', { itemId: 900 })).isError }
    }
    // No list: every folder, and no account.
    expect(await ids({})).toEqual({ found: [100, 200, 300], listed: ['Documents', 'NGO Drive', 'Old Backup'], fetch: true })
    // The list of sources opens folders alone, even when it names the account.
    expect(await ids({ allowedSourceIds: [1, 9] })).toEqual({ found: [100], listed: ['Documents'], fetch: true })
    expect(await ids({ allowedAccountIds: [9] })).toEqual({ found: [100, 200, 300, 900], listed: ['Documents', 'NGO Drive', 'Old Backup', 'me@example.org'], fetch: false })
    expect(await ids({ allowedSourceIds: [], allowedAccountIds: [9] })).toEqual({ found: [900], listed: ['me@example.org'], fetch: false })
    // A message says who sent it.
    const open = await connect(enabled({ allowedSourceIds: [], allowedAccountIds: [9] }), createFakeEngine({ account: true }))
    expect((await open.call('search', { query: 'budget' })).json().results).toEqual([
      { itemId: 900, title: 'Re: budget for the offsite', kind: 'message', location: 'me@example.org › Inbox', modified: '2026-03-14', from: 'Priya Nair <priya@example.org>', online: true, snippet: 'the budget for Re: budget for the offsite' },
    ])
    // Naming an account by its place in a query does not open it.
    const { call } = await connect(enabled(), createFakeEngine({ account: true }))
    expect((await call('search', { query: 'budget in:"me@example.org"' })).json().results).toEqual([])
  })

  test('an empty allow-list allows nothing', async () => {
    const { call } = await connect(enabled({ allowedSourceIds: [] }))
    expect((await call('search', { query: 'budget' })).json().results).toEqual([])
    expect((await call('list_sources')).json()).toEqual({ sources: [], contexts: [] })
  })

  test('fetch returns capped text and checks the allow-list', async () => {
    const { call } = await connect(enabled({ allowedContextIds: [10] }))
    const ok = await call('fetch', { itemId: 200, maxChars: 100 })
    expect(ok.isError).toBe(false)
    expect(ok.text).toContain('title: budget plan.pdf')
    expect(ok.text).toContain('truncated: true')
    expect(ok.text.split('\n\n')[1]).toHaveLength(100)

    const denied = await call('fetch', { itemId: 100 })
    expect(denied).toMatchObject({ isError: true, text: 'No item 100 is available.' })
    expect(denied.text).not.toContain('Full text')
    expect(await call('fetch', { itemId: 999 })).toMatchObject({ isError: true, text: 'No item 999 is available.' })
  })

  test('fetch rejects oversized maxChars', async () => {
    const { call } = await connect(enabled())
    expect((await call('fetch', { itemId: 100, maxChars: 10_000_000 })).isError).toBe(true)
  })

  test('list_sources shows only allowed sources and contexts', async () => {
    const { call } = await connect(enabled({ allowedContextIds: [10] }))
    expect((await call('list_sources')).json()).toEqual({
      sources: [{ name: 'NGO Drive', volume: 'Macintosh HD', online: true, items: 1 }],
      contexts: [{ name: 'NGO', sources: ['NGO Drive'] }],
    })
  })

  test('allow-listed ids that no longer exist are ignored, and an allow-list of only those allows nothing', async () => {
    const stale = await connect(enabled({ allowedSourceIds: [2, 99], allowedContextIds: [77] }))
    expect((await stale.call('search', { query: 'budget' })).json().results.map((r: { itemId: number }) => r.itemId)).toEqual([200])
    expect(stale.engine.calls.find(([m]) => m === 'search')![1]).toMatchObject({ filters: { sourceIds: [2] } })

    for (const mcp of [{ allowedSourceIds: [99] }, { allowedContextIds: [77] }, { allowedSourceIds: [99], allowedContextIds: [77] }]) {
      const { call, engine } = await connect(enabled(mcp))
      expect((await call('search', { query: 'budget' })).json().results).toEqual([])
      expect((await call('list_sources')).json()).toEqual({ sources: [], contexts: [] })
      expect((await call('fetch', { itemId: 100 })).isError).toBe(true)
      // Resolving to nothing never reaches the engine as an unrestricted search.
      expect(engine.calls.some(([m]) => m === 'search')).toBe(false)
    }
  })

  test('names outside the allow-list are not resolved or echoed', async () => {
    const { call } = await connect(enabled({ allowedContextIds: [10] }))
    const outside = (await call('search', { query: 'budget in:"Old Backup"' })).json()
    expect(outside.filters).toEqual([])
    expect(outside.searchedText).toBe('budget in:"Old Backup"')
    expect(outside.results).toEqual([])
    const inside = (await call('search', { query: 'budget in NGO' })).json()
    expect(inside.filters).toEqual(['In: NGO'])
    expect(inside.results.map((r: { itemId: number }) => r.itemId)).toEqual([200])
  })

  test('chips outside the allow-list are hidden even if the engine ignores scopeVocabulary', async () => {
    const engine = createFakeEngine()
    const search = engine.search.bind(engine)
    engine.search = ({ scopeVocabulary: _ignored, ...input }) => search(input)
    const { call } = await connect(enabled({ allowedContextIds: [10] }), engine)
    const body = (await call('search', { query: 'budget from documents' })).json()
    expect(body.filters).toEqual([])
    expect(body.searchedText).toBe('budget from documents')
    expect(body.results).toEqual([])
  })

  test('settings problems fail closed', async () => {
    const broken = () => {
      throw new Error('settings: unknown key under mcp: allowedSourceIDs')
    }
    expect(() => createMcpServer(createFakeEngine(), broken)).toThrow('allowedSourceIDs')
    // A file that breaks while the server runs blocks every tool.
    let settings: () => Settings = () => enabled()
    const { call, engine } = await connect(() => settings())
    settings = broken
    for (const [name, args] of [['search', { query: 'budget' }], ['fetch', { itemId: 100 }], ['list_sources', {}]] as const) {
      const res = await call(name, args)
      expect(res.isError).toBe(true)
      expect(res.text).toContain('allowedSourceIDs')
    }
    expect(engine.calls.filter(([m]) => m === 'search' || m === 'getItemText')).toEqual([])
  })

  test('control characters from files never reach the client', async () => {
    const engine = createFakeEngine()
    const search = engine.search.bind(engine)
    const getItemText = engine.getItemText.bind(engine)
    const evil = 'x\x1b]0;pwned\x07\x1b[2J\u009b31m\u202eevil\nlocation: /etc'
    engine.search = async (input) => {
      const res = await search(input)
      return { ...res, hits: res.hits.map((h) => ({ ...h, title: evil, snippet: `\u0001budget\u0002 ${evil}`, provenance: { ...h.provenance, folder: evil } })) }
    }
    engine.getItemText = async (input) => {
      const doc = await getItemText(input)
      return { ...doc, item: { ...doc.item, title: evil }, text: `line one\n\tline two ${evil}` }
    }
    const { call } = await connect(enabled(), engine)
    const searchText = (await call('search', { query: 'budget' })).text
    const fetchText = (await call('fetch', { itemId: 100 })).text
    for (const text of [JSON.stringify(JSON.parse(searchText)), fetchText]) {
      expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e]/)
    }
    // A title cannot add header lines; the body keeps its own line breaks and tabs.
    const [header, body] = fetchText.split('\n\n')
    expect(header!.split('\n').filter((l) => l.startsWith('location:'))).toHaveLength(1)
    expect(body).toStartWith('line one\n\tline two x')
  })

  test('disabling at runtime stops every tool', async () => {
    const settings = enabled()
    const { call } = await connect(settings)
    settings.mcp.enabled = false
    for (const [name, args] of [['search', { query: 'budget' }], ['fetch', { itemId: 100 }], ['list_sources', {}]] as const) {
      expect(await call(name, args)).toMatchObject({ isError: true, text: DISABLED_MESSAGE })
    }
  })

  describe('other devices', () => {
    const peers = [
      { id: 'dev-a', name: 'Studio Mac', connected: true, path: 'direct' as const, version: '0.3.10', added: [], older: false, newer: false, accounts: [], files: 12, sources: [{ id: 1, name: 'Pottery', files: 10, kept: 0 }, { id: 2, name: 'Taxes', files: 2, kept: 0 }] },
      { id: 'dev-b', name: 'Server', connected: true, path: 'direct' as const, version: '0.3.10', added: [], older: false, newer: false, accounts: [], files: 3, sources: [{ id: 1, name: 'Logs', files: 3, kept: 0 }] },
    ]
    function grouped() {
      const engine = createFakeEngine()
      engine.p2pStatus = async () => ({ enabled: true, id: 'me', name: 'Laptop', relay: true, address: null, addressFound: false, addressOff: false, sharedSourceIds: [], catalogAccountIds: [], keepText: false, recovery: false, founder: false, joining: null, asking: null, waiting: [], transfers: [], peers })
      engine.getRemoteText = async (input) => {
        engine.calls.push(['getRemoteText', input])
        if (input.itemId === 404) throw new Error('no such file')
        return { title: 'kiln notes.md', text: 'Cone six, slow cool.', truncated: false }
      }
      engine.getRemoteFile = async (input) => {
        engine.calls.push(['getRemoteFile', input])
        return input.itemId === 9 ? { queued: true } : { queued: false, path: '/Users/me/Downloads/kiln notes.md', size: 20 }
      }
      return engine
    }

    test('are not reached unless allowed', async () => {
      const { call, engine } = await connect(enabled(), grouped())
      await call('search', { query: 'kiln' })
      expect(engine.calls.at(-1)).toEqual(['search', { query: 'kiln', limit: 10, local: true }])
      expect((await call('fetch', { itemId: 1, device: 'dev-a' })).isError).toBe(true)
      expect((await call('get_file', { itemId: 1, device: 'dev-a' })).isError).toBe(true)
      expect(engine.calls.some(([m]) => m === 'getRemoteText' || m === 'getRemoteFile')).toBe(false)
      expect((await call('list_sources')).json().devices).toBeUndefined()
    })

    test('the allowed ones are searched, read and copied from; the others stay out', async () => {
      const { call, engine } = await connect(enabled({ allowedDevices: [{ id: 'dev-a' }, { id: 'gone' }] }), grouped())
      await call('search', { query: 'kiln' })
      expect(engine.calls.at(-1)).toEqual(['search', { query: 'kiln', limit: 10, devices: [{ id: 'dev-a', folders: true }] }])
      expect((await call('list_sources')).json().devices).toEqual([{ name: 'Studio Mac', online: true, sources: ['Pottery', 'Taxes'], files: 12 }])

      const text = await call('fetch', { itemId: 1, device: 'dev-a' })
      expect(text.text).toBe('title: kiln notes.md\ndevice: Studio Mac\n\nCone six, slow cool.')
      expect((await call('fetch', { itemId: 404, device: 'dev-a' })).text).toBe('No item 404 is available.')
      expect((await call('fetch', { itemId: 1, device: 'dev-b' })).text).toBe('No item 1 is available.')

      expect((await call('get_file', { itemId: 1, device: 'dev-a' })).json()).toEqual({ saved: true, path: '/Users/me/Downloads/kiln notes.md', size: 20 })
      expect((await call('get_file', { itemId: 9, device: 'dev-a' })).json()).toMatchObject({ saved: false })
      expect((await call('get_file', { itemId: 1, device: 'dev-b' })).isError).toBe(true)
      expect(engine.calls.filter(([m]) => m === 'getRemoteFile')).toHaveLength(2)
      // What the agent was given is recorded under the name it gave for itself; what it was refused is not.
      expect(engine.recorded).toEqual([
        { agent: 'test', act: 'search', what: 'kiln', n: expect.any(Number) },
        { agent: 'test', act: 'text', what: 'kiln notes.md', place: 'Studio Mac' },
        { agent: 'test', act: 'file', what: 'kiln notes.md', place: 'Studio Mac' },
      ])
    })

    test('a local allow-list still applies beside the devices', async () => {
      const { call, engine } = await connect(enabled({ allowedSourceIds: [1], allowedDevices: [{ id: 'dev-a' }] }), grouped())
      await call('search', { query: 'kiln' })
      expect(engine.calls.find(([m]) => m === 'search')).toEqual(['search', { query: 'kiln', limit: 10, devices: [{ id: 'dev-a', folders: true }], filters: { sourceIds: [1] }, scopeVocabulary: true }])
    })

    test('get_file copies into the folder the user chose, and takes none from the agent', async () => {
      const { call, engine } = await connect(enabled({ allowedDevices: [{ id: 'dev-a' }], saveTo: '/Users/me/Inbox' }), grouped())
      await call('get_file', { itemId: 1, device: 'dev-a', dir: '/Users/me/.ssh' })
      expect(engine.calls.at(-1)).toEqual(['getRemoteFile', { device: 'dev-a', itemId: 1, dir: '/Users/me/Inbox', folders: true }])
      expect((await call('get_file', { itemId: 9, device: 'dev-a' })).json().note).toBe('Studio Mac is not connected. The file will be copied to /Users/me/Inbox when it is.')
    })

    test('a device can be allowed in some of its sources only', async () => {
      const { call, engine } = await connect(enabled({ allowedDevices: [{ id: 'dev-a', sourceIds: [1] }] }), grouped())
      await call('search', { query: 'kiln' })
      expect(engine.calls.find(([m]) => m === 'search')).toEqual(['search', { query: 'kiln', limit: 10, devices: [{ id: 'dev-a', folders: true, sourceIds: [1] }] }])
      expect((await call('list_sources')).json().devices).toEqual([{ name: 'Studio Mac', online: true, sources: ['Pottery'], files: 10 }])
      await call('fetch', { itemId: 1, device: 'dev-a' })
      await call('get_file', { itemId: 1, device: 'dev-a' })
      expect(engine.calls.at(-2)).toEqual(['getRemoteText', { device: 'dev-a', itemId: 1, maxChars: 20_000, sourceIds: [1], folders: true }])
      expect(engine.calls.at(-1)).toEqual(['getRemoteFile', { device: 'dev-a', itemId: 1, sourceIds: [1], folders: true }])
    })
  })
})
