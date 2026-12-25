import { resolve } from 'node:path'
import { folderRules } from '@trove/core/types'
import { clean, formatSources, listedByName, SKIP_REASONS } from '../format.ts'
import { args, id, UsageError, withEngine } from './shared.ts'

export async function add(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { name: { type: 'string' }, code: { type: 'boolean' } })
  if (positionals.length !== 1) throw new UsageError('usage: trove add <folder> [--name N] [--code]')
  const path = resolve(positionals[0]!)
  return withEngine(async (e) => {
    const s = await e.addSource({ plugin: 'folder', ...(values.name ? { name: values.name } : {}), fields: { folder: path, includeCode: values.code ?? false } })
    console.log(clean(`Added source ${s.id} "${s.name}" (${path}); indexing started`))
  })
}

export async function sources(): Promise<void> {
  return withEngine(async (e) => console.log(formatSources(await e.status())))
}

export async function removeOrRescan(command: 'remove' | 'rescan', rest: string[]): Promise<void> {
  const sid = id(rest[0], 'source id')
  return withEngine(async (e) => {
    if (command === 'remove') await e.removeSource({ id: sid })
    else await e.rescanSource({ id: sid })
    console.log(`${command === 'remove' ? 'Removed' : 'Rescanning'} source ${sid}`)
  })
}

export async function exclude(rest: string[]): Promise<void> {
  const [sidArg, action, ...patterns] = rest
  const sid = id(sidArg, 'source id')
  if (action !== undefined && ((action !== 'add' && action !== 'remove') || !patterns.length)) throw new UsageError('usage: trove exclude <sourceId> [add | remove <pattern...>]')
  return withEngine(async (e) => {
    const source = (await e.status()).sources.find((s) => s.source.id === sid)?.source
    if (!source) throw new Error(`no source with id ${sid}`)
    if (source.volumeUuid === null) throw new Error(`${source.name} is an account, not a folder`)
    const now = folderRules(source).exclude
    if (!action) return console.log(now.length ? now.map((p) => clean(p)).join('\n') : `${clean(source.name)} has no exclusions of its own. Add one with: trove exclude ${sid} add 'Archive/**'`)
    await e.setSourceIgnore({ id: sid, patterns: action === 'add' ? [...new Set([...now, ...patterns])] : now.filter((p) => !patterns.includes(p)) })
    console.log(clean(`Changed. ${source.name} is being scanned again.`))
  })
}

export async function read(rest: string[]): Promise<void> {
  const [sidArg, action, ...folders] = rest
  const sid = id(sidArg, 'source id')
  if (action !== undefined && ((action !== 'add' && action !== 'remove') || !folders.length)) throw new UsageError('usage: trove read <sourceId> [add | remove <folder...>]')
  return withEngine(async (e) => {
    const source = (await e.status()).sources.find((s) => s.source.id === sid)?.source
    if (!source) throw new Error(`no source with id ${sid}`)
    if (source.volumeUuid === null) throw new Error(`${source.name} is an account, not a folder`)
    const now = folderRules(source).readAnyway
    if (!action) return console.log(now.length ? now.map((f) => clean(f)).join('\n') : `${clean(source.name)} reads no folder that looks like a dataset. \`trove excluded ${sid}\` lists them.`)
    // As `trove excluded` prints a folder: with a slash after it.
    const named = folders.map((f) => f.replace(/\/+$/, ''))
    await e.setSourceReadAnyway({ id: sid, folders: action === 'add' ? [...new Set([...now, ...named])] : now.filter((f) => !named.includes(f)) })
    console.log(clean(`Changed. ${source.name} is being scanned again.`))
  })
}

export async function excluded(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { limit: { type: 'string' } })
  const sid = id(positionals[0], 'source id')
  return withEngine(async (e) => {
    const limit = values.limit ? Number(values.limit) : 200
    const rows = await e.listSkipped({ sourceId: sid, limit })
    if (!rows.length) return console.log('Nothing is excluded from this source.')
    for (const r of rows) console.log(`${clean(r.path)}${r.folder ? '/' : ''}  (${r.why === 'dataset' ? `looks like a dataset: ${listedByName(r.files ?? 0)}` : SKIP_REASONS[r.why]})`)
    if (rows.length >= limit) console.log(`\nThe first ${limit}; --limit shows more. A folder is listed once, not what is inside it.`)
    console.log(`\nChange the exclusions with \`trove config\` (every source) or \`trove exclude ${sid}\` (this one).`)
    if (rows.some((r) => r.why === 'dataset')) console.log(`The pictures, recordings and videos of a folder that looks like a dataset are found by name, not read. To read one anyway: trove read ${sid} add <folder>`)
  })
}

export async function failed(rest: string[]): Promise<void> {
  const { values, positionals } = args(rest, { limit: { type: 'string' } })
  const sid = id(positionals[0], 'source id')
  return withEngine(async (e) => {
    const limit = values.limit ? id(values.limit, 'limit') : 200
    const rows = await e.listFailed({ sourceId: sid, limit })
    if (!rows.length) return console.log('No file of this source has failed to be read.')
    for (const r of rows) console.log(clean(`${r.path}  (${r.error || 'no reason was recorded'})`))
    if (rows.length >= limit) console.log(`\nThe first ${limit}; --limit shows more.`)
    console.log(`\nA file is tried again when it changes, or when the source is rescanned: trove rescan ${sid}.`)
  })
}

export async function pauseOrResume(command: 'pause' | 'resume'): Promise<void> {
  return withEngine(async (e) => {
    await e.setPaused({ paused: command === 'pause' })
    console.log(command === 'pause' ? 'Indexing paused' : 'Indexing resumed')
  })
}
