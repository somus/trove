// Where the secrets of accounts are kept: what a plugin's `secret` fields were filled in with, such as a password.
// They go into the system's store of secrets, as the device's key does (p2p/key.ts). Where that cannot be used (a
// server with no such store, a build the Keychain cannot tell from another program) they stay in a file only this
// user can read.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SecretStore } from '../p2p/key.ts'
import type { Secrets } from './plugin.ts'

/** A store that is locked may put a question on the screen. The daemon does not wait on it. */
const STORE_TIMEOUT_MS = 5000

export interface AccountSecrets {
  get(sourceId: number): Promise<Secrets>
  set(sourceId: number, secrets: Secrets): Promise<void>
  delete(sourceId: number): Promise<void>
}

function timed<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('it did not answer')), STORE_TIMEOUT_MS)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export function accountSecrets(dataDir: string, store: SecretStore | null, log: (line: string) => void): AccountSecrets {
  const file = join(dataDir, 'account-secrets.json')
  const nameOf = (id: number) => `account ${id} (${dataDir})`
  const inFile = (): Record<string, Secrets> => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Secrets>) : {})
  const writeFile = (all: Record<string, Secrets>) => {
    // In one step: a file cut short by a crash would lose every account's password.
    writeFileSync(`${file}.new`, JSON.stringify(all), { mode: 0o600 })
    renameSync(`${file}.new`, file)
  }
  return {
    async get(id) {
      const held = inFile()[id]
      if (held) return held
      if (!store) return {}
      const value = await timed(store.get(nameOf(id)))
      return value ? (JSON.parse(value) as Secrets) : {}
    },
    async set(id, secrets) {
      const all = inFile()
      if (store) {
        const value = JSON.stringify(secrets)
        try {
          await timed(store.set(nameOf(id), value))
          if ((await timed(store.get(nameOf(id)))) !== value) throw new Error('it did not give back what it was given')
          if (all[id]) {
            delete all[id]
            writeFile(all)
          }
          return
        } catch (err) {
          log(`the secrets of account ${id} are kept in a file, as the system keychain could not be used (${(err as Error).message})`)
        }
      }
      all[id] = secrets
      writeFile(all)
    },
    async delete(id) {
      const all = inFile()
      if (all[id]) {
        delete all[id]
        writeFile(all)
      }
      if (store) await timed(store.delete(nameOf(id))).catch(() => {})
    },
  }
}
