import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type SecretStore, deviceKey, forgetKey, keyFile, keyringOpen, signedByDeveloper } from './key.ts'

const dir = () => mkdtempSync(join(tmpdir(), 'trove-key-'))
const made = () => new Uint8Array(32).fill(7)
function memory(): SecretStore & { held: Map<string, string>; broken: boolean } {
  const held = new Map<string, string>()
  const store = {
    held,
    broken: false,
    get: async (name: string) => (store.broken ? Promise.reject(new Error('locked')) : (held.get(name) ?? null)),
    set: async (name: string, value: string) => (store.broken ? Promise.reject(new Error('locked')) : void held.set(name, value)),
    delete: async (name: string) => void held.delete(name),
  }
  return store
}

test('with no store the key is made once and kept in a file only its user reads', async () => {
  const d = dir()
  const logs: string[] = []
  const key = await deviceKey(d, made, null, (l) => logs.push(l))
  expect([...key]).toEqual([...made()])
  expect([...readFileSync(keyFile(d))]).toEqual([...made()])
  if (process.platform !== 'win32') expect(statSync(keyFile(d)).mode & 0o777).toBe(0o600)
  // The second time it is read, not made.
  expect([...(await deviceKey(d, () => new Uint8Array(32).fill(9), null, () => {}))]).toEqual([...made()])
  expect(logs).toEqual([])
})

test('with a store a key in its file is moved there, and the file says where it went', async () => {
  const d = dir()
  writeFileSync(keyFile(d), made())
  const store = memory()
  const logs: string[] = []
  expect([...(await deviceKey(d, () => new Uint8Array(32), store, (l) => logs.push(l)))]).toEqual([...made()])
  expect(readFileSync(keyFile(d), 'utf8')).toBe('keychain')
  expect([...store.held.values()]).toEqual([Buffer.from(made()).toString('base64')])
  expect(logs).toEqual(['p2p: the device key is kept in the system keychain'])
  // It is read from there afterwards, and a new one is made straight into it.
  expect([...(await deviceKey(d, () => new Uint8Array(32), store, () => {}))]).toEqual([...made()])
  const fresh = dir()
  expect([...(await deviceKey(fresh, made, store, () => {}))]).toEqual([...made()])
  expect(readFileSync(keyFile(fresh), 'utf8')).toBe('keychain')
  expect(store.held.size).toBe(2)
  // A key file cut short is never taken for the key: the one in the store stands.
  writeFileSync(keyFile(d), 'keyc')
  expect([...(await deviceKey(d, () => new Uint8Array(32), store, () => {}))]).toEqual([...made()])
  expect([...store.held.values()][0]).toBe(Buffer.from(made()).toString('base64'))
})

test('a store that cannot be used leaves the key in its file', async () => {
  const d = dir()
  const store = memory()
  store.broken = true
  const logs: string[] = []
  expect([...(await deviceKey(d, made, store, (l) => logs.push(l)))]).toEqual([...made()])
  expect([...readFileSync(keyFile(d))]).toEqual([...made()])
  expect(logs).toEqual(['p2p: the device key is kept in a file, as the system keychain could not be used (locked)'])
})

test('a key that was moved is never made again when the store fails or is gone', async () => {
  const d = dir()
  const store = memory()
  await deviceKey(d, made, store, () => {})
  store.broken = true
  await expect(deviceKey(d, made, store, () => {})).rejects.toThrow(/did not give the device key: locked/)
  await expect(deviceKey(d, made, null, () => {})).rejects.toThrow(/this build does not use/)
  store.broken = false
  store.held.clear()
  await expect(deviceKey(d, made, store, () => {})).rejects.toThrow(/has no device key/)
  expect(readFileSync(keyFile(d), 'utf8')).toBe('keychain')
})

test('leaving forgets the key wherever it is', async () => {
  const [inFile, inStore] = [dir(), dir()]
  const store = memory()
  await deviceKey(inFile, made, null, () => {})
  await deviceKey(inStore, made, store, () => {})
  await forgetKey(inFile, store)
  await forgetKey(inStore, store)
  expect(await Bun.file(keyFile(inFile)).exists()).toBe(false)
  expect(await Bun.file(keyFile(inStore)).exists()).toBe(false)
  expect(store.held.size).toBe(0)
})

test.if(process.platform === 'darwin')('a program signed for nobody is not one the Keychain can tell apart', () => {
  // The system's own programs are signed by Apple with no team; a build of this one is signed for nobody.
  expect(signedByDeveloper('/bin/ls')).toBe(false)
  expect(signedByDeveloper('/no/such/program')).toBe(false)
})

test('a keyring is used only when the default one is there and unlocked, by whichever tool is installed', () => {
  const missing = { stdout: null, error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) }
  const asked: string[] = []
  const tools = (answers: Record<string, { stdout: string | null; error?: Error }>) => (program: string) => (asked.push(program), answers[program] ?? missing)
  expect(keyringOpen(tools({ busctl: { stdout: 'b false\n' } }))).toBe(true)
  expect(keyringOpen(tools({ busctl: { stdout: 'b true\n' } }))).toBe(false)
  // No keyring yet, or no service of secrets at all: the tool fails and says nothing.
  expect(keyringOpen(tools({ busctl: { stdout: '' }, gdbus: { stdout: '(<false>,)\n' } }))).toBe(false)
  asked.length = 0
  expect(keyringOpen(tools({ gdbus: { stdout: '(<false>,)\n' } }))).toBe(true)
  expect(asked).toEqual(['busctl', 'gdbus'])
  expect(keyringOpen(tools({ gdbus: { stdout: '(<true>,)\n' } }))).toBe(false)
  expect(keyringOpen(tools({}))).toBe(false)
})
