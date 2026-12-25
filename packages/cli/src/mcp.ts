// MCP server over stdio. Off unless settings.json has mcp.enabled, and limited to
// mcp.allowedContextIds / mcp.allowedSourceIds when set. An account is reached only when
// mcp.allowedAccountIds names it. It stays on this machine unless
// mcp.allowedDevices names devices of the group: those it may search, read text from and copy files from,
// wholly or only in some of the sources each shares.
// Everything is read-only except get_file, which saves a copy of another device's file on this one.
// Settings are re-read on every tool call, so disabling or narrowing access
// takes effect without a restart. Any settings problem fails closed: the
// server does not start, and a running one answers every call with an error.

import { basename } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { McpSettings, Settings } from '@trove/core/settings'
import type { Engine, SearchHit } from '@trove/core/types'
import { z } from 'zod'
import { clean, location } from './format.ts'

const MAX_LIMIT = 50
const DEFAULT_FETCH_CHARS = 20_000
const MAX_FETCH_CHARS = 50_000

export const DISABLED_MESSAGE = 'trove MCP access is disabled. Enable it with: trove mcp enable'

const FILTER_HELP = [
  'Filters can be written inside the query in plain words and are applied before ranking:',
  'dates on modified time ("today", "last week", "this month", "in March 2024", "2023", "from last summer", "last 7 days", "since monday", "before 2024", "between jan and mar", or after:2026-01-01, before:2026-03-01, newer_than:7d, older_than:2m);',
  'file kinds ("pdf", "spreadsheet", "slides", "image", "screenshot", "code", or type:docx, ext:md);',
  'places by name from list_sources ("in NGO", "from the backup drive", in:"Work Docs");',
  'path:<text> for a folder or file name fragment;',
  'for mail the user let this server read, "email" or type:mail, a sender ("from Priya", from:priya@example.org) and who it was sent to (to:priya@example.org).',
  'Put exact phrases in double quotes; quoted text is never treated as a filter.',
].join(' ')

/**
 * Existing source ids the MCP client may see, or null when unrestricted. Allow-listed ids that no longer exist
 * are ignored; an allow-list that resolves to nothing is an empty set, which allows nothing. An account is seen
 * only when `allowedAccountIds` names it: the lists of sources and contexts open folders alone, and so does
 * having no list.
 */
async function allowedSources(engine: Engine, mcp: McpSettings): Promise<Set<number> | null> {
  const restricted = mcp.allowedContextIds !== undefined || mcp.allowedSourceIds !== undefined
  const status = await engine.status()
  const accounts = status.sources.filter((s) => s.source.volumeUuid === null).map((s) => s.source.id)
  if (!restricted && !accounts.length) return null
  const folders = status.sources.filter((s) => s.source.volumeUuid !== null).map((s) => s.source.id)
  const open = new Set(accounts.filter((id) => mcp.allowedAccountIds?.includes(id)))
  if (!restricted) return new Set([...folders, ...open])
  const wanted = new Set(mcp.allowedSourceIds ?? [])
  for (const c of await engine.listContexts()) if (mcp.allowedContextIds?.includes(c.id)) c.sourceIds.forEach((id) => wanted.add(id))
  return new Set([...folders.filter((id) => wanted.has(id)), ...open])
}

/** The devices of the group the MCP client may reach: the allow-listed ones that are members now, each with the sources it is limited to. */
async function allowedDevices(engine: Engine, mcp: McpSettings) {
  if (!mcp.allowedDevices?.length) return []
  const peers = (await engine.p2pStatus()).peers
  return mcp.allowedDevices.flatMap((allowed) => {
    const peer = peers.find((p) => p.id === allowed.id)
    // Folders only: an account another device shares is for its owner's searches, not for an agent's.
    return peer ? [{ ...peer, scope: { folders: true as const, ...(allowed.sourceIds ? { sourceIds: allowed.sourceIds } : {}) } }] : []
  })
}

/** Chip labels of the sources and contexts in `allowed` (see parse.ts), for checking what a search reports. */
async function allowedPlaceLabels(engine: Engine, allowed: Set<number>): Promise<Set<string>> {
  const [status, contexts] = await Promise.all([engine.status(), engine.listContexts()])
  const names = [
    ...status.sources.filter((s) => allowed.has(s.source.id)).map((s) => s.source.name),
    ...contexts.filter((c) => c.sourceIds.length > 0 && c.sourceIds.every((id) => allowed.has(id))).map((c) => c.name),
  ]
  return new Set(names.map((n) => `In: ${n}`))
}

function json(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] }
}

function error(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true }
}

function day(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10)
}

function hitSummary(hit: SearchHit) {
  return {
    itemId: hit.itemId,
    title: clean(hit.title),
    kind: hit.kind,
    location: location(hit.provenance),
    modified: day(hit.mtime),
    // For a message, or a file that came with one: who sent it. `modified` is then when it was sent.
    ...(hit.author ? { from: clean([hit.author.name, hit.author.address && `<${hit.author.address}>`].filter(Boolean).join(' ')) } : {}),
    online: hit.provenance.online,
    // Set for a file on another device: pass it to fetch or get_file with the itemId.
    ...(hit.provenance.device ? { device: hit.provenance.device.id } : {}),
    snippet: clean(hit.snippet.replace(/[\u0001\u0002]/g, '')).replace(/\s+/g, ' ').trim(),
  }
}

/** Builds the server. Throws when MCP is disabled. `settings` is called on every request. */
export function createMcpServer(engine: Engine, settings: () => Settings, version = '0.1.0'): McpServer {
  if (!settings().mcp.enabled) throw new Error(DISABLED_MESSAGE)
  const server = new McpServer({ name: 'trove', version })

  /** Current settings when enabled, else the error to answer with. */
  const access = (): McpSettings | string => {
    let mcp: McpSettings
    try {
      mcp = settings().mcp
    } catch (err) {
      return `trove MCP access is blocked by a settings problem: ${(err as Error).message}`
    }
    return mcp.enabled ? mcp : DISABLED_MESSAGE
  }

  /** Keeps a record of what the agent was given. A daemon from before the record has no such method. */
  const gave = (act: 'search' | 'text' | 'file', what: string, more: { place?: string; n?: number } = {}) =>
    engine.recordGiven({ agent: server.server.getClientVersion()?.name ?? '', act, what, ...more }).catch(() => {})

  server.registerTool(
    'search',
    {
      title: 'Search local files',
      description: `Hybrid keyword and semantic search over the files the user indexed with trove, on this machine and on the user's other devices that MCP was allowed to reach. Returns titles, locations, modified dates and short snippets, never full text; use fetch with an itemId (and the result's device, if it has one) for the text. A result from a device that is offline matched by file name only. ${FILTER_HELP}`,
      inputSchema: {
        query: z.string().min(1).max(1000).describe('What to look for, with optional filters, e.g. "grant budget pdf in NGO last month"'),
        limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Results to return, default 10, at most ${MAX_LIMIT}`),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit = 10 }) => {
      const mcp = access()
      if (typeof mcp === 'string') return error(mcp)
      const allowed = await allowedSources(engine, mcp)
      const devices = (await allowedDevices(engine, mcp)).map((d) => ({ id: d.id, ...d.scope }))
      if (allowed?.size === 0 && !devices.length) return json({ filters: [], searchedText: query, keywordOnly: false, results: [] })
      // The engine intersects these filters with the ones parsed from the query, so a query cannot widen them,
      // and with scopeVocabulary its parser does not recognise (or report) names outside them. Other devices are
      // asked only when allowed, and each answers from what it shares.
      const res = await engine.search({ query, limit, ...(devices.length ? { devices } : { local: true }), ...(allowed ? { filters: { sourceIds: [...allowed] }, scopeVocabulary: true } : {}) })
      let chips = res.parsed.chips
      let searchedText = res.parsed.text
      if (allowed) {
        // Defence in depth for an engine that ignores scopeVocabulary: never echo a place outside the allow-list,
        // nor the text it was cut from.
        const labels = await allowedPlaceLabels(engine, allowed)
        const hidden = chips.filter((c) => (c.kind === 'source' || c.kind === 'context') && !labels.has(c.label))
        if (hidden.length) {
          chips = chips.filter((c) => !hidden.includes(c))
          searchedText = query
        }
      }
      await gave('search', query, { n: res.hits.length })
      return json({
        filters: chips.map((c) => clean(c.label)),
        searchedText,
        keywordOnly: res.keywordOnly,
        results: res.hits.map(hitSummary),
      })
    },
  )

  server.registerTool(
    'fetch',
    {
      title: 'Read a file',
      description: `Returns the extracted text of one search result by itemId, cut at maxChars (default ${DEFAULT_FETCH_CHARS}, at most ${MAX_FETCH_CHARS}). For a result that has a device, pass it too; the device must be online.`,
      inputSchema: {
        itemId: z.number().int().describe('itemId from a search result'),
        device: z.string().max(200).optional().describe('device from the same search result, when it has one'),
        maxChars: z.number().int().min(100).max(MAX_FETCH_CHARS).optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ itemId, device, maxChars = DEFAULT_FETCH_CHARS }) => {
      const mcp = access()
      if (typeof mcp === 'string') return error(mcp)
      const notFound = error(`No item ${itemId} is available.`)
      if (device !== undefined) {
        const from = (await allowedDevices(engine, mcp)).find((d) => d.id === device)
        if (!from) return notFound
        try {
          const doc = await engine.getRemoteText({ device, itemId, maxChars, ...from.scope })
          await gave('text', doc.title, { place: from.name })
          const header = [`title: ${clean(doc.title)}`, `device: ${clean(from.name)}`, ...(doc.truncated ? [`truncated: true (first ${maxChars} characters)`] : [])].join('\n')
          return { content: [{ type: 'text' as const, text: `${header}\n\n${clean(doc.text, '\n\t')}` }] }
        } catch (err) {
          return /not connected|timed out/.test((err as Error).message) ? error(`${clean(from.name)} is not connected, so its text cannot be read now.`) : notFound
        }
      }
      let doc: Awaited<ReturnType<Engine['getItemText']>>
      try {
        doc = await engine.getItemText({ itemId, maxChars })
      } catch {
        return notFound
      }
      const allowed = await allowedSources(engine, mcp)
      if (allowed && !allowed.has(doc.item.sourceId)) return notFound
      await gave('text', doc.item.title, { place: doc.provenance.sourceName })
      // Field values on one line each, so a file name cannot add header lines; the text keeps tabs and newlines.
      const header = [
        `title: ${clean(doc.item.title)}`,
        `location: ${location(doc.provenance)}`,
        `modified: ${day(doc.item.mtime)}`,
        ...(doc.truncated ? [`truncated: true (first ${maxChars} characters)`] : []),
      ].join('\n')
      return { content: [{ type: 'text' as const, text: `${header}\n\n${clean(doc.text, '\n\t')}` }] }
    },
  )

  server.registerTool(
    'get_file',
    {
      title: 'Copy a file from another device',
      description: "Copies the file of a search result that has a device from that device to this machine, into its Downloads folder unless the user chose another, and returns where it was saved. If the device is offline the copy is made when it is next connected. Not for results without a device: those files are already on this machine.",
      inputSchema: {
        itemId: z.number().int().describe('itemId from a search result'),
        device: z.string().max(200).describe('device from the same search result'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ itemId, device }) => {
      const mcp = access()
      if (typeof mcp === 'string') return error(mcp)
      const from = (await allowedDevices(engine, mcp)).find((d) => d.id === device)
      if (!from) return error(`No item ${itemId} is available.`)
      try {
        const got = await engine.getRemoteFile({ device, itemId, ...from.scope, ...(mcp.saveTo ? { dir: mcp.saveTo } : {}) })
        if (!got.queued) await gave('file', basename(got.path), { place: from.name })
        return json(got.queued ? { saved: false, note: `${clean(from.name)} is not connected. The file will be copied to ${mcp.saveTo ? clean(mcp.saveTo) : 'the Downloads folder'} when it is.` } : { saved: true, path: clean(got.path), size: got.size })
      } catch {
        return error(`No item ${itemId} is available.`)
      }
    },
  )

  server.registerTool(
    'list_sources',
    {
      title: 'List searchable places',
      description: 'Lists the sources (indexed folders) and contexts (named groups of sources) available to search, and the user\'s other devices that searches also cover. Use source and context names in search queries, e.g. "in NGO".',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const mcp = access()
      if (typeof mcp === 'string') return error(mcp)
      const allowed = await allowedSources(engine, mcp)
      const [status, contexts] = await Promise.all([engine.status(), engine.listContexts()])
      const sources = status.sources.filter((s) => !allowed || allowed.has(s.source.id))
      const names = new Map(sources.map((s) => [s.source.id, clean(s.source.name)]))
      const devices = (await allowedDevices(engine, mcp)).map((d) => {
        const within = d.sources.filter((s) => !d.scope.sourceIds || d.scope.sourceIds.includes(s.id))
        return { name: clean(d.name), online: d.connected, sources: within.map((s) => clean(s.name)), files: within.reduce((n, s) => n + s.files, 0) }
      })
      return json({
        ...(devices.length ? { devices } : {}),
        sources: sources.map((s) => ({ name: clean(s.source.name), ...(s.volume ? { volume: clean(s.volume.name), online: s.volume.online } : {}), items: s.items })),
        // The same rule as the engine's scoped vocabulary: a context is listed when all its sources are allowed.
        contexts: contexts
          .filter((c) => !allowed || (c.sourceIds.length > 0 && c.sourceIds.every((id) => allowed.has(id))))
          .map((c) => ({ name: clean(c.name), sources: c.sourceIds.flatMap((id) => names.get(id) ?? []) })),
      })
    },
  )

  return server
}

/** Serves MCP on stdin/stdout until the client disconnects. */
export async function runMcp(engine: Engine & { close(): void }, settings: () => Settings, version?: string): Promise<void> {
  const server = createMcpServer(engine, settings, version)
  const transport = new StdioServerTransport()
  await new Promise<void>((resolve, reject) => {
    server.server.onclose = () => resolve()
    process.stdin.once('end', () => resolve())
    server.connect(transport).catch(reject)
  })
  engine.close()
}
