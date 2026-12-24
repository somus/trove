import type { Manifest } from '@trove/core/source/plugin'
import type { AccountDetails } from '@trove/core/types'
import { clean } from '../format.ts'
import { id, UsageError, withEngine } from './shared.ts'

const USAGE = `usage: trove account kinds
       trove account add <kind> [--preset P] [--name N] [--<setting> <value>...]
       trove account show <id>
       trove account read | skip <id> <mailbox...>
       trove account signin <id> [--<setting> <value>...]`

/**
 * One line typed by the user. `hidden` shows nothing of it, for a password. Without a terminal the line is read
 * from standard input, so a script can pipe a password in.
 */
async function ask(label: string, hidden: boolean): Promise<string> {
  const stdin = process.stdin
  if (!stdin.isTTY) {
    if (!piped) {
      piped = (await new Response(Bun.stdin.stream()).text()).split(/\r?\n/)
      // What follows the last line's end is no line.
      if (piped.at(-1) === '') piped.pop()
    }
    const line = piped.shift()
    if (line === undefined) throw new UsageError(`${label} is missing: with no terminal to ask on, it is read from standard input`)
    return line
  }
  process.stderr.write(`${label}: `)
  stdin.setRawMode(hidden)
  stdin.resume()
  try {
    return await new Promise<string>((resolve, reject) => {
      let typed = ''
      const onData = (data: Buffer) => {
        for (const ch of data.toString('utf8')) {
          if (ch === '\r' || ch === '\n') {
            stdin.off('data', onData)
            if (hidden) process.stderr.write('\n')
            return resolve(typed)
          }
          // Ctrl-C, which raw mode does not turn into a signal.
          if (ch === '\u0003') {
            stdin.off('data', onData)
            if (hidden) process.stderr.write('\n')
            return reject(new UsageError('cancelled'))
          }
          if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1)
          else typed += ch
        }
      }
      stdin.on('data', onData)
    })
  } finally {
    if (hidden) stdin.setRawMode(false)
    stdin.pause()
  }
}
let piped: string[] | undefined

/**
 * The settings given as `--key value`, by the kind's own fields. A secret is never taken from the command line,
 * where the shell's history and the process list would keep it.
 */
function given(kind: Manifest, rest: string[]): { name?: string; fields: Record<string, string> } {
  const fields: Record<string, string> = {}
  let name: string | undefined
  let preset: Record<string, string> = {}
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]!
    const value = rest[i + 1]
    const key = flag.startsWith('--') ? flag.slice(2) : ''
    const field = kind.fields.find((f) => f.key === key)
    if (key === 'name' && value !== undefined) name = value
    else if (key === 'preset' && value !== undefined) {
      const found = kind.presets?.find((p) => p.id === value)
      if (!found) throw new UsageError(`${kind.name} has no preset named ${value}; there ${kind.presets?.length ? `are: ${kind.presets.map((p) => p.id).join(', ')}` : 'are none'}`)
      preset = Object.fromEntries(Object.entries(found.values).map(([k, v]) => [k, String(v)]))
    }
    else if (!field || value === undefined) throw new UsageError(`${kind.name} takes ${['--name', ...(kind.presets?.length ? ['--preset'] : []), ...kind.fields.filter((f) => f.type !== 'secret').map((f) => `--${f.key}`)].join(', ')}, each with a value`)
    else if (field.type === 'secret') throw new UsageError(`--${key} is not taken on the command line: it is asked for, or read from standard input`)
    else fields[key] = value
  }
  // What is given outright stands over what the preset fills in.
  return { ...(name === undefined ? {} : { name }), fields: { ...preset, ...fields } }
}

/** Asks for each field not given that has no default. `only`: of the fields it names. */
async function fill(kind: Manifest, fields: Record<string, string>, only?: (key: string) => boolean): Promise<Record<string, string>> {
  const out = { ...fields }
  for (const f of kind.fields) {
    if (out[f.key] !== undefined || (only && !only(f.key))) continue
    if (f.type !== 'secret' && (f.default !== undefined || f.optional)) continue
    out[f.key] = await ask(f.label, f.type === 'secret')
  }
  return out
}

function when(at: number | null): string {
  if (at === null) return 'never'
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at)
  if (s < 90) return 'just now'
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`
  if (s < 129_600) return `${Math.round(s / 3600)} hours ago`
  return `${Math.round(s / 86_400)} days ago`
}

function shown(a: AccountDetails, kind: Manifest | undefined): string {
  const sid = a.source.id
  const lines = [clean(`${a.source.name}  (${kind?.name ?? a.source.plugin})`)]
  for (const f of kind?.fields ?? []) if (f.type !== 'secret' && a.source.config.settings[f.key] !== undefined) lines.push(clean(`  ${f.label}: ${a.source.config.settings[f.key]}`))
  if (a.signedOut) lines.push(clean(`  Signed out: ${a.error ?? 'the sign-in was refused'}. Sign in again with: trove account signin ${sid}`))
  else if (a.error) lines.push(clean(`  Not reached: ${a.error}. It is tried again by itself.`))
  else lines.push(`  Last read ${when(a.syncedAt)}${a.complete ? '' : '; the first reading is not finished'}`)
  if (a.collections.length) {
    lines.push('', 'Mailboxes')
    for (const c of a.collections) lines.push(clean(`  [${c.read ? 'x' : ' '}] ${c.name}`))
    lines.push('', `Read or leave out a mailbox with: trove account read | skip ${sid} <mailbox>`)
  }
  return lines.join('\n')
}

export async function account(rest: string[]): Promise<void> {
  const [action, ...more] = rest
  if (action === 'kinds' && !more.length) {
    return withEngine(async (e) => {
      for (const k of await e.accountKinds()) console.log(clean(`${k.id}  ${k.name}: ${k.fields.map((f) => (f.type === 'secret' ? `${f.label} (asked for)` : `--${f.key} ${f.label}${f.default === undefined ? '' : ` (${f.default})`}`)).join(', ')}${k.presets?.length ? `; --preset ${k.presets.map((p) => p.id).join(' | ')}` : ''}`))
    })
  }
  if (action === 'add' && more[0]) {
    return withEngine(async (e) => {
      const kinds = await e.accountKinds()
      const kind = kinds.find((k) => k.id === more[0])
      if (!kind) throw new UsageError(`no kind of account named ${more[0]}; there ${kinds.length === 1 ? 'is' : 'are'}: ${kinds.map((k) => k.id).join(', ') || 'none in this build'}`)
      const { name, fields } = given(kind, more.slice(1))
      const s = await e.addAccount({ plugin: kind.id, ...(name ? { name } : {}), fields: await fill(kind, fields) })
      console.log(clean(`Added source ${s.id} "${s.name}"; reading started. \`trove account show ${s.id}\` lists its mailboxes.`))
    })
  }
  if (action === 'show' && more.length === 1) {
    const sid = id(more[0], 'source id')
    return withEngine(async (e) => {
      const a = await e.getAccount({ id: sid })
      console.log(shown(a, (await e.accountKinds()).find((k) => k.id === a.source.plugin)))
    })
  }
  if ((action === 'read' || action === 'skip') && more.length >= 2) {
    const sid = id(more[0], 'source id')
    return withEngine(async (e) => {
      const a = await e.getAccount({ id: sid })
      const collections: Record<string, boolean> = {}
      for (const named of more.slice(1)) {
        const c = a.collections.find((c) => c.name === named || c.id === named) ?? a.collections.find((c) => c.name.toLowerCase() === named.toLowerCase())
        if (!c) throw new Error(`${a.source.name} has no mailbox named ${named}; \`trove account show ${sid}\` lists them`)
        collections[c.id] = action === 'read'
      }
      await e.updateAccount({ id: sid, collections })
      console.log(clean(`Changed. ${a.source.name} is being read again.`))
    })
  }
  if (action === 'signin' && more[0]) {
    const sid = id(more[0], 'source id')
    return withEngine(async (e) => {
      const a = await e.getAccount({ id: sid })
      const kind = (await e.accountKinds()).find((k) => k.id === a.source.plugin)
      if (!kind) throw new Error(`this build has no plugin named ${a.source.plugin}`)
      const { fields } = given(kind, more.slice(1))
      // Only its secrets are asked for again: the settings stay unless given.
      await e.updateAccount({ id: sid, fields: await fill(kind, fields, (key) => kind.fields.find((f) => f.key === key)?.type === 'secret') })
      console.log(clean(`Signed in. ${a.source.name} is being read again.`))
    })
  }
  throw new UsageError(USAGE)
}
