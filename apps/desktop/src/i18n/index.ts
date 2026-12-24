/**
 * The words of the interface, by key. A view asks for `msg('folders.title')` and never holds a sentence of its own:
 * `en.ts` is where every one is written, and what another language translates. docs/copy.md says how they are written.
 */
import { en, formats } from './en'

export type Key = keyof typeof en

/** A sentence that depends on a number: the forms the language has, chosen by `{count}`. */
export type Plural = { [Rule in Intl.LDMLPluralRule]?: string } & { other: string }
/** A sentence that depends on the system, where naming the thing with `{machine}` or its like is not enough. */
export type BySystem = { mac: string; windows: string; linux: string }
/** What another language provides: every key of the English, with the same names in braces. */
export type Catalog = Record<Key, string | Plural | BySystem>

/** The words a system has for its own things. A sentence names one in braces, and `msg` fills it in. */
const SYSTEM_WORDS = ['machine', 'atLogin', 'fileManager', 'diskEncryption'] as const
type SystemWord = (typeof SYSTEM_WORDS)[number]

type Names<S extends string> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never
type Text<E> = E extends string ? E : E[keyof E]
/** An entry with plural forms is given the number even where no form of the English writes it. */
type Counted<K extends Key> = (typeof en)[K] extends { other: string } ? 'count' : never
type Asked<K extends Key> = Exclude<Names<Text<(typeof en)[K]> & string>, SystemWord> | Counted<K>
type Values<K extends Key> = [Asked<K>] extends [never] ? [] : [values: Record<Asked<K>, string | number>]

const catalog: Catalog = en
const SYSTEM = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux'
const plurals = new Intl.PluralRules(formats.numbers)
const numbers = new Intl.NumberFormat(formats.numbers)
const lists = new Intl.ListFormat(formats.lists, { style: 'long', type: 'conjunction' })

/** "12,480". */
export const formatCount = (n: number): string => numbers.format(n)

/** "Documents and Desktop", "Documents, Desktop and Downloads". */
export const formatList = (names: string[]): string => lists.format(names)

function entry(key: Key, count: unknown): string {
  const e = catalog[key]
  if (typeof e === 'string') return e
  if ('mac' in e) return e[SYSTEM]
  return (typeof count === 'number' ? e[plurals.select(count)] : undefined) ?? e.other
}

/**
 * The sentence for `key`, with its names in braces filled from `values`. A number is written as the language writes
 * one. An entry with plural forms is chosen by `count`.
 */
export function msg<K extends Key>(key: K, ...[values]: Values<K>): string {
  return fill(key, values as Record<string, string | number> | undefined)
}

/** The entry under a key made from the id of a plugin, or undefined where the catalog has none. */
export const msgIf = (key: string): string | undefined => (Object.hasOwn(catalog, key) ? fill(key as Key) : undefined)

function fill(key: Key, given?: Record<string, string | number>): string {
  return entry(key, given?.count).replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = given?.[name]
    if (value !== undefined) return typeof value === 'number' ? formatCount(value) : value
    return (SYSTEM_WORDS as readonly string[]).includes(name) ? entry(`system.${name}` as Key, undefined) : whole
  })
}
