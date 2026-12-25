// What a person filled a plugin's fields in with, checked against its manifest before it is stored or used.
import type { Config, Field, Manifest, Secrets } from './plugin.ts'

/** The field of a manifest that says where on this machine the source is, when it has one. */
export const folderField = (manifest: Manifest): Field | undefined => manifest.fields.find((f) => f.type === 'folder')

/**
 * Splits the values given for a plugin's fields into its settings and its secrets. A value that came as text (from
 * a command line) is read as the field's type. Throws naming the field that is missing or wrong.
 */
export function readFields(manifest: Manifest, given: Record<string, unknown>): { settings: Config; secrets: Secrets } {
  const settings: Config = {}
  const secrets: Secrets = {}
  const known = new Set(manifest.fields.map((f) => f.key))
  for (const key of Object.keys(given)) if (!known.has(key)) throw new Error(`${manifest.name} has no setting named ${key}`)
  for (const f of manifest.fields) {
    const value = given[f.key] ?? f.default
    if (value === undefined || value === '') {
      if (f.optional) continue
      throw new Error(`${f.key} is missing`)
    }
    if (f.type === 'secret') {
      if (typeof value !== 'string') throw new Error(`${f.key} must be text`)
      secrets[f.key] = value
    } else if (f.type === 'number') {
      const n = typeof value === 'string' ? Number(value) : value
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${f.key} must be a number`)
      settings[f.key] = n
    } else if (f.type === 'toggle') {
      const on = value === 'true' || value === 'yes' ? true : value === 'false' || value === 'no' ? false : value
      if (typeof on !== 'boolean') throw new Error(`${f.key} must be yes or no`)
      settings[f.key] = on
    } else if (f.type === 'list') {
      const lines = typeof value === 'string' ? value.split('\n') : value
      if (!Array.isArray(lines) || lines.some((l) => typeof l !== 'string')) throw new Error(`${f.key} must be lines of text`)
      settings[f.key] = [...new Set((lines as string[]).map((l) => l.trim()).filter(Boolean))]
    } else {
      if (typeof value !== 'string') throw new Error(`${f.key} must be text`)
      if (f.type === 'choice' && !f.options?.some((o) => o.value === value)) throw new Error(`${f.key} must be one of ${(f.options ?? []).map((o) => o.value).join(', ')}`)
      settings[f.key] = value.trim()
    }
  }
  return { settings, secrets }
}
