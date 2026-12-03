import { clean } from '../format.ts'
import { id, UsageError, withEngine } from './shared.ts'

export async function context(rest: string[]): Promise<void> {
  const [sub, ...more] = rest
  if (sub === 'list') {
    return withEngine(async (e) => {
      const [contexts, status] = await Promise.all([e.listContexts(), e.status()])
      const names = new Map(status.sources.map((s) => [s.source.id, s.source.name]))
      if (contexts.length === 0) return console.log('No contexts. Create one with: trove context save <name> <sourceId...>')
      for (const c of contexts) {
        console.log(clean(`${String(c.id).padStart(4)}  ${c.name}: ${c.sourceIds.map((sid) => names.get(sid) ?? `#${sid}`).join(', ')}`))
      }
    })
  }
  if (sub === 'save') {
    const [name, ...ids] = more
    if (!name || ids.length === 0) throw new UsageError('usage: trove context save <name> <sourceId...>')
    const sourceIds = ids.map((s) => id(s, 'source id'))
    return withEngine(async (e) => {
      const existing = (await e.listContexts()).find((c) => c.name.toLowerCase() === name.toLowerCase())
      const c = await e.saveContext({ ...(existing ? { id: existing.id } : {}), name, sourceIds })
      console.log(`Saved context ${c.id} "${clean(c.name)}"`)
    })
  }
  if (sub === 'remove') {
    const cid = id(more[0], 'context id')
    return withEngine(async (e) => {
      await e.removeContext({ id: cid })
      console.log(`Removed context ${cid}`)
    })
  }
  throw new UsageError('usage: trove context list | save <name> <sourceId...> | remove <id>')
}
