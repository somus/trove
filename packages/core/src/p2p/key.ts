// Where the device's secret key is kept. Whoever has it is this device to the others, so it goes into the system's
// store of secrets where that can be used without asking the user anything: the Keychain on a Mac, Credential
// Manager on Windows, the Secret Service on a Linux desktop. There it is out of the files a backup or a copied
// folder carries, and tied to the user's login. Elsewhere (a server with no such store, a build the Keychain
// cannot tell from another program) it stays in a file only this user can read.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPILED } from '../paths.ts'

export interface SecretStore {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<void>
}

/** What the key file holds once the key itself is in the store. */
const IN_STORE = 'keychain'
/** The length of a key. A key file of another length holds no key: the key is in the store. */
const KEY_BYTES = 32
/** A store that is locked may put a question on the screen. The daemon does not wait on it. */
const STORE_TIMEOUT_MS = 5000

export const keyFile = (dataDir: string) => join(dataDir, 'p2p.key')
const nameOf = (dataDir: string) => `device key (${dataDir})`

function timed<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('it did not answer')), STORE_TIMEOUT_MS)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/**
 * Whether this program is signed by a developer, as a release is once it carries a Developer ID. The Keychain
 * lets a program read what it stored by its signature: a build signed for nobody is another program after every
 * update, and the Keychain would ask the user for their password each time.
 */
export function signedByDeveloper(program = process.execPath): boolean {
  const said = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=2', program], { encoding: 'utf8' }).stderr ?? ''
  return /^TeamIdentifier=(?!not set)\S+/m.test(said)
}

const KEYRING = ['org.freedesktop.secrets', '/org/freedesktop/secrets/aliases/default', 'org.freedesktop.Secret.Collection', 'Locked'] as const
/** How the session bus is asked whether the default keyring is locked, by what is installed: systemd's tool, then GLib's. */
const KEYRING_ASKS: Array<[string, string[]]> = [
  ['busctl', ['--user', 'get-property', ...KEYRING]],
  ['gdbus', ['call', '--session', '--dest', KEYRING[0], '--object-path', KEYRING[1], '--method', 'org.freedesktop.DBus.Properties.Get', KEYRING[2], KEYRING[3]]],
]

/**
 * Whether a Linux desktop's keyring takes a secret without asking the user anything: there is a default one and it
 * is unlocked. With none yet, storing a secret puts "Choose password for new keyring" on the screen, and a locked
 * one asks for its password; the question stays there after the daemon has given up on it.
 */
export function keyringOpen(ask: (program: string, args: string[]) => { stdout: string | null; error?: Error } = (program, args) => spawnSync(program, args, { encoding: 'utf8', timeout: STORE_TIMEOUT_MS })): boolean {
  for (const [program, args] of KEYRING_ASKS) {
    const said = ask(program, args)
    // Not installed: the next one is asked. Any other answer is the bus's own, and no keyring gives none.
    if ((said.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') continue
    return /^(b false|\(<false>,\))\s*$/.test(said.stdout ?? '')
  }
  return false
}

/** The system's store, where it can be used: in an installed build, and on a Mac only in one signed by a developer. */
export function systemStore(): SecretStore | null {
  if (!COMPILED || (process.platform === 'darwin' && !signedByDeveloper())) return null
  const service = 'Trove'
  return {
    get: (name) => Bun.secrets.get({ service, name }),
    set: async (name, value) => {
      if (process.platform === 'linux' && !keyringOpen()) throw new Error('there is no unlocked keyring')
      await Bun.secrets.set({ service, name, value })
    },
    delete: async (name) => void (await Bun.secrets.delete({ service, name })),
  }
}

/**
 * The device's key, made on first use. With a store, a key still in its file is moved there; if the store cannot be
 * used, it stays in the file. A key that was moved is never made again when the store fails: the device would be a
 * stranger to its group, so that is an error to try again.
 */
export async function deviceKey(dataDir: string, generate: () => Uint8Array, store: SecretStore | null, log: (line: string) => void): Promise<Uint8Array> {
  const file = keyFile(dataDir)
  const held = existsSync(file) ? readFileSync(file) : null
  if (held && held.length !== KEY_BYTES) {
    if (!store) throw new Error('the device key is in the system keychain, which this build does not use')
    const value = await timed(store.get(nameOf(dataDir))).catch((err) => {
      throw new Error(`the system keychain did not give the device key: ${(err as Error).message}`)
    })
    if (!value) throw new Error('the system keychain has no device key for this data folder')
    return Buffer.from(value, 'base64')
  }
  const key = held ?? Buffer.from(generate())
  if (store) {
    const value = Buffer.from(key).toString('base64')
    try {
      await timed(store.set(nameOf(dataDir), value))
      if ((await timed(store.get(nameOf(dataDir)))) !== value) throw new Error('it did not give back what it was given')
      // In one step: a file cut short by a crash must never be taken for the key.
      writeFileSync(`${file}.new`, IN_STORE, { mode: 0o600 })
      renameSync(`${file}.new`, file)
      log('p2p: the device key is kept in the system keychain')
      return key
    } catch (err) {
      log(`p2p: the device key is kept in a file, as the system keychain could not be used (${(err as Error).message})`)
    }
  }
  if (!held) writeFileSync(file, key, { mode: 0o600 })
  return key
}

/** Forgets the key, when the device leaves its group: it joins the next one as a new device. */
export async function forgetKey(dataDir: string, store: SecretStore | null): Promise<void> {
  const file = keyFile(dataDir)
  if (store && existsSync(file) && readFileSync(file).length !== KEY_BYTES) await timed(store.delete(nameOf(dataDir))).catch(() => {})
  rmSync(file, { force: true })
}
