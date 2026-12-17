import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatList, msg } from '.'
import { en } from './en'

const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).filter((n) => n !== 'count').sort()
const SRC = join(import.meta.dir, '..')
const source = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f) && !f.startsWith('i18n') && !/\.test\./.test(f))
  .map((f) => readFileSync(join(SRC, f), 'utf8'))
  .join('\n')

describe('the catalog', () => {
  it('fills names, system words and numbers, and chooses the plural form', () => {
    expect(msg('folders.notice.removed', { name: 'Documents' })).toBe('Removed Documents')
    expect(msg('status.files', { count: 1 })).toBe('1 file')
    expect(msg('status.files', { count: 12480 })).toBe('12,480 files')
    expect(msg('devices.this')).toBe(`This ${msg('system.machine')}`)
    expect(formatList(['a', 'b', 'c'])).toBe('a, b and c')
  })

  it('asks for the same names in every form of an entry', () => {
    for (const [key, entry] of Object.entries(en)) {
      if (typeof entry === 'string') continue
      const forms = Object.values(entry).map((text) => names(text).join())
      expect([key, ...new Set(forms)]).toEqual([key, forms[0]!])
    }
  })

  it('holds no entry that nothing shows', () => {
    // A key built from a value, as in msg(`folders.state.${state}`), counts for every key that starts as it does.
    const built = [...source.matchAll(/[`']([\w.]+\.)\$\{/g)].map((m) => m[1]!)
    const unused = Object.keys(en).filter((key) => !key.startsWith('system.') && !source.includes(`'${key}'`) && !built.some((start) => key.startsWith(start)))
    expect(unused).toEqual([])
  })
})
