import { afterEach, describe, expect, it } from 'bun:test'
import type { McpSettings } from '@trove/core/settings'
import { FakeEngine } from '../dev/fake-engine'
import { FIXED_NOW, mount, sleep, until } from '../testing/harness'
import { commandLine } from './AgentsSection'

type Mounted = Awaited<ReturnType<typeof mount>>
let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

const TROVE = '/Applications/Trove.app/Contents/MacOS/trove'

/** The Agents pane, on a device with folders 1 to 5, accounts 6 and 7, and, with `peer`, a group with one other device. */
async function setup(opts: { mcp?: McpSettings; env?: Record<string, string>; peer?: boolean; folder?: string; givenOut?: FakeEngine['givenOut'] } = {}) {
  const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true })
  if (opts.mcp) engine.mcp = opts.mcp
  if (opts.env) engine.mcpEnv = opts.env
  if (opts.givenOut) engine.givenOut = opts.givenOut
  if (opts.peer) {
    const peer = { id: 'dev-a', name: 'Studio', connected: true, path: 'direct' as const, version: null, added: [], older: false, newer: false, accounts: [{ id: 9, name: 'mira@example.org', files: 4 }], files: 12, sources: [{ id: 1, name: 'Pottery', files: 8, kept: 0 }, { id: 2, name: 'Invoices', files: 4, kept: 0 }] }
    Object.assign(engine.p2p, { enabled: true, id: 'self', peers: [peer] })
  }
  const m = await mount({ view: 'sources', pane: 'agents', engine, folder: opts.folder })
  close = m.close
  await until(() => m.exists('agents-state'), Boolean)
  return m
}

/** Clicks a control of the pane, scrolling its list until the whole of it is in view. */
async function click(m: Mounted, testId: string) {
  const target = m.app.getByTestId(testId)
  let last: number | null = null
  for (let attempt = 0; attempt < 60; attempt++) {
    const b = await target.bounds().catch(() => null)
    if (b && ((b.y >= 70 && b.y + b.height <= 550) || b.y === last)) return target.click()
    last = b?.y ?? null
    await m.app.getByTestId('sources-view').wheel(0, !b ? (attempt % 20 === 19 ? 20000 : -150) : b.y < 70 ? 120 : -120)
    await sleep(20)
  }
  throw new Error(`${testId} never came into view`)
}

/** Clicks, and waits for what the engine then holds. */
async function changes(m: Mounted, testId: string, to: McpSettings) {
  await until(async () => m.exists(testId).then(async (there) => there || (await m.app.getByTestId('sources-view').wheel(0, -150), false)), Boolean)
  await click(m, testId)
  await until(async () => m.engine.mcp, (now) => Bun.deepEquals(now, to))
}

describe('the Agents pane', () => {
  it('is off at first, and offers how to connect an agent once it is on', async () => {
    const m = await setup()
    expect(await m.text('agents-state')).toStartWith('Off.')
    expect(await m.exists('agents-copy-command')).toBe(false)
    await changes(m, 'agents-toggle', { enabled: true })
    await until(() => m.exists('agents-copy-command'), Boolean)
    await click(m, 'agents-copy-command')
    await click(m, 'agents-copy-configuration')
    await until(async () => m.calls.copy.length, (n) => n === 2)
    expect(m.calls.copy[0]).toBe(`${TROVE} mcp`)
    expect(JSON.parse(m.calls.copy[1]!)).toEqual({ mcpServers: { trove: { command: TROVE, args: ['mcp'] } } })
    expect(await until(() => m.text('status'), (s) => s.includes('configuration'))).toContain('Copied the configuration')
    await changes(m, 'agents-toggle', { enabled: false })
    await until(() => m.exists('agents-copy-command'), (there) => !there)
  })

  it('gives an agent the data folder when Trove is not in the default one', async () => {
    const env = { TROVE_DATA_DIR: '/Users/sam/Trove Data' }
    const m = await setup({ mcp: { enabled: true }, env })
    await click(m, 'agents-copy-command')
    await click(m, 'agents-copy-configuration')
    await until(async () => m.calls.copy.length, (n) => n === 2)
    expect(m.calls.copy[0]).toBe(`env TROVE_DATA_DIR='/Users/sam/Trove Data' ${TROVE} mcp`)
    expect(JSON.parse(m.calls.copy[1]!)).toEqual({ mcpServers: { trove: { command: TROVE, args: ['mcp'], env } } })
  })

  it('writes the command for the shell of the system', () => {
    expect(commandLine({ command: ["/Users/sam/My Apps/it's/trove", 'mcp'], env: {} }, 'darwin')).toBe(`'/Users/sam/My Apps/it'\\''s/trove' mcp`)
    const moved = { command: ['/opt/trove/trove', 'mcp'], env: { TROVE_DATA_DIR: "/srv/sam's data" } }
    for (const system of ['darwin', 'linux'] as const) expect(commandLine(moved, system)).toBe(`env TROVE_DATA_DIR='/srv/sam'\\''s data' /opt/trove/trove mcp`)
    const command = ['C:\\Programs\\trove\\trove.exe', 'mcp']
    expect(commandLine({ command, env: {} }, 'win32')).toBe('C:\\Programs\\trove\\trove.exe mcp')
    expect(commandLine({ command, env: { TROVE_DATA_DIR: 'D:\\R&D index' } }, 'win32')).toBe('cmd /c "set TROVE_DATA_DIR=D:\\R^&D index&& C:\\Programs\\trove\\trove.exe mcp"')
  })

  it('opens every folder until that is turned off, and then keeps the ones that are there', async () => {
    const m = await setup({ mcp: { enabled: true } })
    expect(await m.text('agents-folders-state')).toBe('Also the ones you add later.')
    expect(await m.exists('agents-folder-1')).toBe(false)
    await changes(m, 'agents-every-folder', { enabled: true, allowedSourceIds: [1, 2, 3, 4, 5] })
    await changes(m, 'agents-folder-1', { enabled: true, allowedSourceIds: [2, 3, 4, 5] })
    await changes(m, 'agents-folder-1', { enabled: true, allowedSourceIds: [2, 3, 4, 5, 1] })
    await changes(m, 'agents-every-folder', { enabled: true })
    await until(() => m.exists('agents-folder-1'), (there) => !there)
  })

  it('says of a folder that is off that a context opens it, and when no folder is open', async () => {
    const m = await setup({ mcp: { enabled: true, allowedSourceIds: [] } })
    expect(await m.text('agents-folders-state')).toMatch(/^Agents can't search any folder on this/)
    const [ngo] = await m.engine.listContexts()
    await changes(m, `agents-context-${ngo!.id}`, { enabled: true, allowedSourceIds: [], allowedContextIds: [ngo!.id] })
    await m.app.getByTestId('sources-view').wheel(0, 20000)
    await until(() => m.exists('agents-folder-detail-1'), Boolean)
    expect(await m.text('agents-folder-detail-1')).toBe('Agents can search it through @NGO.')
    expect(await m.text('agents-folders-state')).toBe('Only the ones that are on below.')
  })

  it('opens no account until one is turned on', async () => {
    const m = await setup({ mcp: { enabled: true } })
    await changes(m, 'agents-account-6', { enabled: true, allowedAccountIds: [6] })
    await changes(m, 'agents-account-6', { enabled: true, allowedAccountIds: [] })
  })

  it('opens another device wholly or only some of its folders, and never its accounts', async () => {
    const m = await setup({ mcp: { enabled: true }, peer: true })
    await changes(m, 'agents-device-Studio', { enabled: true, allowedDevices: [{ id: 'dev-a' }] })
    await changes(m, 'agents-device-every-Studio', { enabled: true, allowedDevices: [{ id: 'dev-a', sourceIds: [1, 2] }] })
    await changes(m, 'agents-device-folder-Studio-2', { enabled: true, allowedDevices: [{ id: 'dev-a', sourceIds: [1] }] })
    expect(await m.exists('agents-device-folder-Studio-9')).toBe(false)
    expect(await m.text('sources-view')).not.toContain('mira@example.org')
    await changes(m, 'agents-device-every-Studio', { enabled: true, allowedDevices: [{ id: 'dev-a' }] })
    await changes(m, 'agents-device-Studio', { enabled: true })
  })

  it('chooses where copies are saved, and goes back to Downloads', async () => {
    const m = await setup({ mcp: { enabled: true }, peer: true, folder: '/Users/sam/Inbox' })
    await changes(m, 'agents-copies-choose', { enabled: true, saveTo: '/Users/sam/Inbox' })
    await until(() => m.text('agents-copies'), (s) => s === '/Users/sam/Inbox')
    await changes(m, 'agents-copies-reset', { enabled: true })
  })

  it('leads to the devices and to the shared activity', async () => {
    const m = await setup()
    await until(async () => m.exists('agents-devices').then(async (there) => there || (await m.app.getByTestId('sources-view').wheel(0, -150), false)), Boolean)
    await click(m, 'agents-devices')
    await until(() => m.exists('devices-state'), Boolean)
    await m.app.getByTestId('tab-agents').click()
    await until(() => m.exists('agents-state'), Boolean)
    await until(async () => m.exists('agents-activity').then(async (there) => there || (await m.app.getByTestId('sources-view').wheel(0, -150), false)), Boolean)
    await click(m, 'agents-activity')
    // Nothing was given yet, and the pane it leads to says so.
    expect(await until(() => m.exists('given-none').then((on) => (on ? m.text('given-none') : '')), Boolean)).toBe('No shared activity yet')
  })

  it('brings the shared activity into view below more folders than the window shows', async () => {
    const m = await setup({ peer: true })
    for (let i = 0; i < 12; i++) await m.engine.addSource({ plugin: 'folder', fields: { folder: `/Users/sam/Extra ${i}` } })
    await m.app.getByTestId('tab-shared').click()
    await until(() => m.exists('share-1'), Boolean)
    const inView = async () => m.app.getByTestId('given-none').bounds().then((b) => b.y + b.height < 560, () => false)
    expect(await inView()).toBe(false)
    await m.app.getByTestId('tab-agents').click()
    await until(() => m.exists('agents-state'), Boolean)
    await until(async () => m.exists('agents-activity').then(async (there) => there || (await m.app.getByTestId('sources-view').wheel(0, -150), false)), Boolean)
    await click(m, 'agents-activity')
    await until(inView, Boolean)
  })

  it('shows a shared activity longer than the window from its start', async () => {
    const givenOut: FakeEngine['givenOut'] = Array.from({ length: 30 }, (_, i) => ({ at: FIXED_NOW - i, via: 'mcp', who: 'an-agent', act: 'search', what: `kiln ${i}`, place: null, n: 3 }))
    const m = await setup({ peer: true, givenOut })
    for (let i = 0; i < 12; i++) await m.engine.addSource({ plugin: 'folder', fields: { folder: `/Users/sam/Extra ${i}` } })
    await click(m, 'agents-activity')
    const pane = await m.app.getByTestId('pane-body').bounds()
    await until(() => m.app.getByTestId('given-0').bounds().then((b) => b.y - pane.y, () => -1), (y) => y > 0 && y < 80)
  })

  it('does not undo a change with one made right after it, and puts back what could not be saved', async () => {
    const m = await setup({ mcp: { enabled: true, allowedSourceIds: [1, 2, 3] } })
    const set = m.engine.setMcp.bind(m.engine)
    m.engine.setMcp = async (input) => (await sleep(80), set(input))
    await click(m, 'agents-folder-1')
    await click(m, 'agents-folder-2')
    await until(async () => m.engine.mcp, (now) => Bun.deepEquals(now, { enabled: true, allowedSourceIds: [3] }))

    m.engine.setMcp = async () => Promise.reject(new Error('the disk is full'))
    await click(m, 'agents-toggle')
    await until(() => m.text('status'), (s) => s.includes("Couldn't save the change: the disk is full"))
    await until(() => m.exists('agents-copy-command'), Boolean)
  })

  it('reaches its controls by Tab', async () => {
    const m = await setup({ mcp: { enabled: true, allowedSourceIds: [1] } })
    const tabTo = async (steps: number) => {
      await m.app.getByTestId('find-setting').click()
      for (let i = 0; i < steps; i++) await m.key('tab')
      await m.key('enter')
    }
    // The switch, the two copy buttons, every folder, then each folder.
    await tabTo(2)
    await until(async () => m.calls.copy.length, (n) => n === 1)
    await tabTo(5)
    await until(async () => m.engine.mcp, (now) => Bun.deepEquals(now, { enabled: true, allowedSourceIds: [] }))
    await tabTo(1)
    await until(async () => m.engine.mcp.enabled, (on) => !on)
  })

  it('is found by words for it in the search of Settings', async () => {
    const m = await setup()
    for (const [word, title] of [['mcp', 'Let agents search with Trove'], ['claude', 'Let agents search with Trove'], ['agents limit', 'What agents can search']] as const) {
      await m.app.getByTestId('find-setting').fill(word)
      expect(await until(() => m.exists('found-0').then((on) => (on ? m.text('found-0') : '')), (s) => s.includes(title))).toContain('Agents')
    }
  })
})
