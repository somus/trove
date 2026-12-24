import { afterEach, describe, expect, it } from 'bun:test'
import type { SourceConfig } from '@trove/core/types'
import { FakeEngine } from '../dev/fake-engine'
import { FIXED_NOW, mount, sleep, until } from '../testing/harness'
import { PANES } from './SourcesView'

/** For the tests that wait for the view to read a change of the group. */
const REFRESH_MS = 50

let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

async function setup(opts: Parameters<typeof mount>[0] = {}) {
  const m = await mount(opts)
  close = m.close
  return m
}

/** Where the list of a tab shows: under the tab row, above what is pinned below it and the footer. */
const LIST = { top: 58, bottom: 380 }
/** What is outside that list, and clicked where it is. */
const PINNED = /^(tab-|pause$|add-folder$|create-context$|delete-context-)/

/**
 * Clicks an element of the Sources view, scrolling its list until the whole element shows: a card can be taller
 * than the list, so a row of it can be there and still be under the tab row or the footer, where a click lands on
 * those. A row outside the list's window is not there at all: the list is stepped down, and from the top again.
 */
async function click(m: Awaited<ReturnType<typeof mount>>, testId: string) {
  const target = m.app.getByTestId(testId)
  const view = m.app.getByTestId('sources-view')
  if (PINNED.test(testId)) return target.click()
  let last: number | null = null
  for (let attempt = 0; attempt < 90; attempt++) {
    const b = await target.bounds().catch(() => null)
    // In view, or as far as the list goes: its end can leave the element lower than where a bar would be.
    if (b && ((b.y >= LIST.top && b.y + b.height <= LIST.bottom) || b.y === last)) return target.click()
    last = b?.y ?? null
    const by = !b ? (attempt % 30 === 29 ? 20000 : -150) : b.y < LIST.top ? Math.min(250, LIST.top - b.y + 30) : -Math.min(250, b.y + b.height - LIST.bottom + 30)
    await view.wheel(0, by).catch(() => {})
    await sleep(20)
  }
  throw new Error(`${testId} never came into view`)
}

const sourceIds = async (engine: FakeEngine) => (await engine.status()).sources.map((s) => s.source.id)

/** Runs one of the actions behind the "…" of a source's row: opens its menu, then clicks the item. */
async function act(m: Awaited<ReturnType<typeof mount>>, sourceId: number, item: 'rescan' | 'left-out' | 'failed' | 'remove') {
  await click(m, `more-${sourceId}`)
  await until(() => m.exists(`${item}-${sourceId}`), Boolean)
  await m.app.getByTestId(`${item}-${sourceId}`).click()
}

describe('sources view', () => {
  it('offers once to find pictures by what they show, and either answer settles it', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('pictures-offer'), Boolean)
    expect(await m.text('pictures-offer')).toContain('555 MB')
    await click(m, 'pictures-on')
    await until(() => m.exists('pictures-offer'), (shown) => !shown)
    expect(m.engine.indexing).toEqual({ pictures: true })
  })

  it('then offers the same once for recordings, once for videos and once to write down what is said', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('pictures-offer'), Boolean)
    expect(await m.exists('audio-offer')).toBe(false)
    await click(m, 'pictures-later')
    await until(() => m.exists('audio-offer'), Boolean)
    // Pictures were declined: the offer says what it downloads itself, not "the same download as for pictures".
    const audio = await m.text('audio-offer')
    expect(audio).toContain('for an hour of sound')
    expect(audio).toContain('A 555 MB download')
    expect(audio).not.toContain('same download')
    await click(m, 'audio-on')
    await until(() => m.exists('audio-offer'), (shown) => !shown)
    expect(m.engine.indexing).toEqual({ pictures: false, audio: true })
    await until(() => m.exists('video-offer'), Boolean)
    expect(await m.text('video-offer')).toContain('The same downloads as for recordings')
    await click(m, 'video-later')
    await until(() => m.exists('video-offer'), (shown) => !shown)
    expect(m.engine.indexing).toEqual({ pictures: false, audio: true, video: false })
    await until(() => m.exists('transcripts-offer'), Boolean)
    expect(await m.text('transcripts-offer')).toContain('1.0 GB')
    await click(m, 'transcripts-on')
    await until(() => m.exists('transcripts-offer'), (shown) => !shown)
    expect(m.engine.indexing).toEqual({ pictures: false, audio: true, video: false, transcripts: true })
  })

  it('does not offer to write down what is said while recordings and videos are both off', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    engine.indexing = { pictures: true, audio: false, video: false }
    const m = await setup({ view: 'sources', engine })
    await until(() => m.exists('source-1'), Boolean)
    await sleep(100)
    expect(await m.exists('transcripts-offer')).toBe(false)
    expect(await m.exists('video-offer')).toBe(false)
  })

  it('adds a folder chosen in the helper and shows it', async () => {
    const m = await setup({ view: 'sources', folder: '/Users/sam/Research' })
    await until(() => m.exists('source-1'), Boolean)
    await m.app.getByTestId('add-folder').click()
    await until(() => m.exists('source-6'), Boolean)
    expect(m.calls.chooseFolder).toBe(1)
    const added = (await m.engine.status()).sources.find((s) => s.source.id === 6)!
    expect(added.source.name).toBe('Research')
    expect(added.source).toMatchObject({ root: 'Users/sam/Research' })
    await until(() => m.text('status'), (t) => t === 'Added Research. Indexing starts now.')
  })

  it('does nothing when the folder picker is cancelled', async () => {
    const m = await setup({ view: 'sources', folder: null })
    await until(() => m.exists('source-1'), Boolean)
    await m.app.getByTestId('add-folder').click()
    await until(async () => m.calls.chooseFolder, (n) => n === 1)
    expect(await sourceIds(m.engine)).toEqual([1, 2, 3, 4, 5])
  })

  it('removes a source only after confirming', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-2'), Boolean)

    await act(m, 2, 'remove')
    await until(() => m.exists('confirm-remove-2'), Boolean)
    await m.app.getByTestId('cancel-remove-2').click()
    await until(async () => !(await m.exists('confirm-remove-2')), Boolean)
    expect(await sourceIds(m.engine)).toEqual([1, 2, 3, 4, 5])

    await act(m, 2, 'remove')
    await m.app.getByTestId('confirm-remove-2').click()
    await until(async () => !(await m.exists('source-2')), Boolean)
    expect(await sourceIds(m.engine)).toEqual([1, 3, 4, 5])
    await until(() => m.text('status'), (t) => t === 'Removed Desktop')
  })

  it('creates a context from ticked sources and deletes it', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    // A source is ticked for a context in the pane of contexts, not in the list of sources.
    expect(await m.exists('pick-1')).toBe(false)
    await click(m, 'tab-contexts')
    await until(() => m.exists('context-name'), Boolean)
    expect(await m.text('context-hint')).toBe('Select the folders and accounts for the context.')
    await click(m, 'pick-1')
    await click(m, 'pick-3')
    await until(() => m.text('context-hint'), (s) => s.startsWith('2 selected'))
    const name = m.app.getByTestId('context-name')
    await name.fill('Mixed')
    await name.press('enter')
    await until(() => m.exists('context-3'), Boolean)
    expect(await m.engine.listContexts()).toContainEqual({ id: 3, name: 'Mixed', sourceIds: [1, 3] })
    expect(await m.text('context-3')).toContain('@Mixed')

    await click(m, 'delete-context-3')
    await until(async () => !(await m.exists('context-3')), Boolean)
    expect((await m.engine.listContexts()).map((c) => c.name)).toEqual(['NGO', 'Work'])
  })

  it('offers a newer release, with what changed, and installs it when asked', async () => {
    const m = await setup({ view: 'sources', engineOptions: { update: '0.2.0' } })
    await click(m, 'tab-general')
    await until(() => m.exists('update-state'), Boolean)
    expect(await m.text('update-state')).toBe('Trove 0.2.0 is available')
    for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
    await click(m, 'update-notes')
    await until(async () => m.calls.browse.length, (n) => n === 1)
    expect(m.calls.browse).toEqual(['https://github.com/somus/trove/releases/tag/v0.2.0'])
    await click(m, 'update-install')
    await until(async () => m.calls.update, (n) => n === 1)
    expect(await m.text('status')).toBe("Downloading the update. Trove reopens when it's installed.")
  })

  it('leaves a Trove that came as a package to the system, and copies the command that updates it now', async () => {
    const m = await setup({ view: 'sources', engineOptions: { update: '0.2.0', packaged: true } })
    await click(m, 'tab-general')
    await until(() => m.exists('update-state'), Boolean)
    expect(await m.text('update-state')).toBe('Trove 0.2.0 is available')
    for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
    expect(await m.exists('update-auto')).toBe(false)
    await click(m, 'update-install')
    await until(async () => m.calls.copy.length, (n) => n === 1)
    expect(m.calls.copy).toEqual(['sudo apt update && sudo apt install trove'])
    expect(m.calls.update).toBe(0)
    await until(() => m.text('status'), (s) => s === 'Copied the command. Run it in a terminal to install the update.')
  })

  it('says it is up to date after a check that finds nothing, and stops looking when told', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-general')
    await until(() => m.exists('update-state'), Boolean)
    expect(await m.text('update-state')).toBe('Trove 0.1.0-fake')
    expect(await m.exists('update-install')).toBe(false)
    for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
    await click(m, 'update-check')
    await until(() => m.text('status'), (s) => s === 'Trove 0.1.0-fake is up to date')
    await click(m, 'update-toggle')
    await until(async () => (await m.engine.updates({})).check, (on) => !on)
    // Installing what is found by itself is on at first, and is turned off beside it.
    expect((await m.engine.updates({})).auto).toBe(true)
    await click(m, 'update-auto')
    await until(async () => (await m.engine.updates({})).auto, (on) => !on)
  })

  it('starting at sign-in is a switch in Settings that shows what is so, and is not there for a run that cannot be started', async () => {
    const m = await setup({ view: 'sources', login: true })
    await click(m, 'tab-general')
    await until(() => m.exists('update-state'), Boolean)
    for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
    await click(m, 'login-toggle')
    await until(async () => m.calls.login, (on) => on === false)
    await click(m, 'login-toggle')
    await until(async () => m.calls.login, (on) => on === true)
    await m.close()

    const source = await setup({ view: 'sources', login: null })
    await click(source, 'tab-general')
    await until(() => source.exists('update-state'), Boolean)
    for (let i = 0; i < 2; i++) await source.app.getByTestId('sources-view').wheel(0, -20000)
    expect(await source.exists('show-setup')).toBe(true)
    expect(await source.exists('login-toggle')).toBe(false)
  })

  it('shows the history, turns it off and clears it', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-privacy')
    await until(() => m.exists('history-state'), Boolean)
    await m.engine.recordOpen({ query: 'budget', itemId: 1, rank: 1 })
    expect(await m.text('history-state')).toBe('On · 0 opened results recorded')
    await click(m, 'history-toggle')
    await until(() => m.text('history-state'), (s) => s.startsWith('Off · 1 opened result '))
    await click(m, 'history-clear')
    await until(() => m.text('history-state'), (s) => s === 'Off · 0 opened results recorded')
    expect(await m.engine.history({})).toEqual({ enabled: false, opens: 0 })
  })

  it('starts a group and shares a source', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-state'), Boolean)
    expect(await m.text('devices-state')).toBe("This Mac isn't in a group")
    await click(m, 'devices-invite')
    await until(async () => m.calls.copy.length, (n) => n === 1)
    expect(m.calls.copy).toEqual(['trove2.fake-invite'])
    await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac · reachable'))

    await click(m, 'tab-shared')
    await until(() => m.exists('share-1'), Boolean)
    await click(m, 'share-1')
    await until(async () => (await m.engine.p2pStatus()).sharedSourceIds, (ids) => ids.length === 1)
    await click(m, 'tab-devices')
    expect((await m.engine.p2pStatus()).sharedSourceIds).toEqual([1])
  })

  /** A group with three other devices, there before the view opens: it reads the group again only every second and a half. */
  async function grouped() {
    const engine = new FakeEngine({ now: FIXED_NOW })
    await engine.peerInvite()
    engine.p2p.peers = [
      { id: 'dev-a', name: 'Studio Mac', connected: false, path: null, version: '9.0.0', added: [{ id: 'dev-c', name: 'Old Laptop' }], older: false, newer: true, accounts: [], files: 1204, sources: [{ id: 2, name: 'Pottery', files: 1204, kept: 0 }] },
      { id: 'dev-b', name: 'Server', connected: true, path: 'direct', at: '100.64.0.2:47610', version: '0.3.9', added: [], older: true, newer: false, accounts: [], files: 0, sources: [] },
      { id: 'dev-c', name: 'Old Laptop', connected: true, path: 'direct', version: null, added: [], older: true, newer: false, accounts: [], files: 0, sources: [] },
    ]
    return engine
  }

  it('shows the other devices and their copies', async () => {
    const engine = await grouped()
    engine.p2p.transfers = [{ device: 'dev-b', itemId: 9, name: 'glaze.pdf', received: 1, size: 2 }]
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS, engine })
    await click(m, 'tab-devices')
    await until(() => m.exists('copy-running-9'), Boolean)
    expect(await m.exists('copy-waiting-9')).toBe(false)
    expect(await m.text('device-Studio Mac')).toContain('Shares Pottery · 1,204 files')
    expect(await m.text('device-Studio Mac')).toContain('Not connected')
    // A device on an older release is named, with its version when it sent one.
    expect(await m.text('device-Studio Mac')).not.toContain('older')
    // One on a newer release says that it is this device that is behind.
    expect(await m.text('device-Studio Mac')).toMatch(/Has a newer Trove \(9\.0\.0\)\. Update this (Mac|computer) to search everything/)
    // A device reached directly says at which address.
    expect(await m.text('device-Server')).toContain('Shares no folders · Has an older Trove (0.3.9). Update it to search everything · At 100.64.0.2:47610')
    expect(await m.text('device-Old Laptop')).toContain('Shares no folders · Has an older Trove. Update it to search everything')

    // One copy ends and another is asked for while the view is open.
    m.engine.p2p.transfers = []
    m.engine.p2p.waiting = [{ device: 'dev-a', itemId: 7, name: 'kiln notes.pdf', dir: null, at: 0 }]
    await until(() => m.exists('copy-7'), Boolean)
    expect(await m.exists('copy-running-9')).toBe(false)
    expect(await m.text('copy-7')).toBe('Waiting for Studio Mac to copy kiln notes.pdf')
    expect([await m.exists('copy-waiting-7'), await m.exists('copy-running-7')]).toEqual([true, false])
    await click(m, 'copy-cancel-7')
    await until(async () => (await m.engine.p2pStatus()).waiting.length, (n) => n === 0)
  })

  it('removes a device on a second press, with those it let in when asked to', async () => {
    const m = await setup({ view: 'sources', engine: await grouped() })
    await click(m, 'tab-devices')
    await until(() => m.exists('device-remove-Server'), Boolean)
    await click(m, 'device-remove-Server')
    expect((await m.engine.p2pStatus()).peers).toHaveLength(3)
    // A device that let no other in has nothing more to ask.
    expect(await m.exists('device-with-added-Server')).toBe(false)
    await click(m, 'device-confirm-Server')
    await until(async () => (await m.engine.p2pStatus()).peers.length, (n) => n === 2)
    // One that did: the devices it let in stay, unless they are sent out with it.
    await click(m, 'device-remove-Studio Mac')
    await until(() => m.exists('device-with-added-Studio Mac'), Boolean)
    await click(m, 'device-with-added-Studio Mac')
    await click(m, 'device-confirm-Studio Mac')
    await until(async () => (await m.engine.p2pStatus()).peers.length, (n) => n === 0)
    expect(await until(() => m.text('status'), (s) => s.includes('Studio Mac'))).toBe('Removed Studio Mac and Old Laptop from the group')
  })

  it('offers accounts beside the folders, not shared until one is turned on', async () => {
    const m = await setup({ view: 'sources', engineOptions: { accounts: true } })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-invite'), Boolean)
    await click(m, 'devices-invite')
    await until(() => m.text('devices-state'), (s) => s.includes('reachable'))
    await click(m, 'tab-shared')
    await until(() => m.exists('share-6'), Boolean)
    const shared = async () => (await m.engine.p2pStatus()).sharedSourceIds
    expect(await shared()).toEqual([])
    expect(await m.text('share-detail-1')).toBe('/Users/sam/Documents')
    expect(await m.text('share-detail-6')).toMatch(/^Your other devices search it on this (Mac|computer)\. It isn't copied to them, and it gives no results while this (Mac|computer) is off or asleep\.$/)
    await click(m, 'share-6')
    expect(await until(shared, (ids) => ids.length > 0)).toEqual([6])
    // Off again, once the tab has read that it is on.
    expect(await until(async () => (await click(m, 'share-6'), shared()), (ids) => !ids.length)).toEqual([])
  })

  it('lists a shared account on the other devices only once that is turned on', async () => {
    const m = await setup({ view: 'sources', engineOptions: { accounts: true } })
    await m.engine.peerInvite()
    const calls: Array<{ sourceIds: number[]; catalogAccountIds?: number[] }> = []
    const set = m.engine.setShared.bind(m.engine)
    m.engine.setShared = async (input) => (calls.push(input), set(input))
    await click(m, 'tab-shared')
    await until(() => m.exists('share-6'), Boolean)
    expect(await m.exists('share-away-6')).toBe(false)

    await click(m, 'share-1')
    await until(async () => (await m.engine.p2pStatus()).sharedSourceIds, (ids) => ids.length === 1)
    await sleep(100)
    await click(m, 'share-6')
    await until(() => m.exists('share-away-6'), Boolean)
    // Neither a folder nor an account that is not shared has it, and sharing alone does not turn it on.
    expect([await m.exists('share-away-1'), await m.exists('share-away-7')]).toEqual([false, false])
    expect((await m.engine.p2pStatus()).catalogAccountIds).toEqual([])
    expect(await m.text('share-away-detail-6')).toBe("Copies each message's subject, sender, mailbox and date, and the names of its files, to your other devices. The text is never copied.")
    expect(await m.text('share-detail-6')).toContain("It isn't copied to them")

    await click(m, 'share-away-6')
    // The row above no longer says that nothing is copied.
    await until(() => m.text('share-detail-6'), (s) => !s.includes('copied'))
    expect(calls.at(-1)).toEqual({ sourceIds: [1, 6], catalogAccountIds: [6] })
    await click(m, 'share-away-6')
    await until(() => m.text('share-detail-6'), (s) => s.includes('copied'))
    expect(calls.at(-1)).toEqual({ sourceIds: [1, 6], catalogAccountIds: [] })

    // An account that is no longer shared leaves the list, and is not on it when shared again.
    await click(m, 'share-away-6')
    await until(() => m.text('share-detail-6'), (s) => !s.includes('copied'))
    await click(m, 'share-6')
    await until(() => m.exists('share-away-6'), (is) => !is)
    expect((await m.engine.p2pStatus()).catalogAccountIds).toEqual([])
  })

  it('says which devices still have a copy of what is no longer shared, until each has been back', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS, engineOptions: { accounts: true } })
    await m.engine.peerJoin({ invite: 'trove2.fake-invite' })
    const [mac] = m.engine.p2p.peers
    m.engine.p2p.peers.push({ ...mac!, id: 'dev-b', name: 'Laptop' }, { ...mac!, id: 'dev-c', name: 'Server' })
    await m.engine.setShared({ sourceIds: [1, 6], catalogAccountIds: [6] })
    m.engine.setConnected('Studio Mac', false)
    m.engine.setConnected('Laptop', false)
    await click(m, 'tab-shared')
    await until(() => m.exists('share-away-6'), Boolean)
    expect([await m.exists('share-copies-1'), await m.exists('share-copies-6')]).toEqual([false, false])

    // The server is connected, and drops its copy without a word.
    await click(m, 'share-1')
    await until(() => m.exists('share-copies-1'), Boolean)
    expect(await m.text('share-copies-1')).toBe('A copy of the index of Documents is still on Studio Mac and Laptop')
    expect(await m.text('share-copies-1-detail')).toBe('Trove removes it from each device when that one next connects.')
    // An account that is shared still, and no longer found while this device is away.
    expect(await m.exists('share-copies-6')).toBe(false)
    await click(m, 'share-away-6')
    await until(() => m.exists('share-copies-6'), Boolean)
    expect(await m.text('share-copies-6')).toMatch(/^A copy of the subjects and senders in .+ is still on Studio Mac and Laptop$/)

    m.engine.setConnected('Laptop', true)
    expect(await until(() => m.text('share-copies-1'), (s) => !s.includes('Laptop'))).toBe('A copy of the index of Documents is still on Studio Mac')
    expect(await m.text('share-copies-1-detail')).toBe('Trove removes it when that device next connects.')
    m.engine.setConnected('Studio Mac', true)
    await until(() => m.exists('share-copies-1'), (is) => !is)
    expect(await m.exists('share-copies-6')).toBe(false)
  })

  it('says only that a device may have a copy when it is on a release that cannot tell', async () => {
    const m = await setup({ view: 'sources' })
    await m.engine.peerJoin({ invite: 'trove2.fake-invite' })
    // It was connected and dropped its copy, or it did not: it never says.
    m.engine.p2p.peers[0]!.copies = [{ id: 1, sure: false }]
    await click(m, 'tab-shared')
    await until(() => m.exists('share-copies-maybe-1'), Boolean)
    expect(await m.text('share-copies-maybe-1')).toBe('A copy from Documents may still be on Studio Mac')
    expect(await m.text('share-copies-maybe-1-detail')).toBe('Trove can tell once that device is updated and connects.')
    expect(await m.exists('share-copies-1')).toBe(false)
  })

  it('names the accounts another device shares beside its folders', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS, engineOptions: { remoteAccount: true } })
    await click(m, 'tab-devices')
    await until(() => m.exists('device-Studio Mac'), Boolean)
    // An account has no count of files, and is not "no folders".
    const row = await m.text('device-Studio Mac')
    expect(row).toContain('Shares mira@example.org')
    expect(row).not.toMatch(/\d files?|no folders/)
    Object.assign(m.engine.p2p.peers[0]!, { files: 1204, sources: [{ id: 2, name: 'Pottery', files: 1204, kept: 0 }] })
    expect(await until(() => m.text('device-Studio Mac'), (s) => s.includes('Pottery'))).toContain('Shares Pottery, mira@example.org · 1,204 files')
    // One listed here is still named while its device is away.
    m.engine.remoteLeaves()
    expect(await until(() => m.text('device-Studio Mac'), (s) => s.includes('Not connected'))).toContain('Shares Pottery, mira@example.org · 1,204 files')
  })

  it('says why this device could not connect to its group', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-invite'), Boolean)
    await click(m, 'devices-invite')
    await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac · reachable'))
    expect(await m.exists('devices-start-error')).toBe(false)

    Object.assign(m.engine.p2p, { id: null, error: 'the device key is in the system keychain, which this build does not use' })
    expect(await until(() => m.exists('devices-start-error').then((on) => (on ? m.text('devices-start-error') : '')), Boolean)).toBe("Couldn't connect to the group: the device key is in the system keychain, which this build does not use")
    expect(await m.text('devices-state')).toBe('This Mac')
  })

  it('asks before a device with the invite is let in, and shows the digits to compare', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-invite'), Boolean)
    await click(m, 'devices-invite')
    await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac · reachable'))
    expect(await m.exists('devices-asking')).toBe(false)

    m.engine.p2p.asking = { id: 'dev-p', name: 'Phone', code: '482 915', expiresAt: 0 }
    await until(() => m.exists('devices-asking'), Boolean)
    expect(await m.text('devices-asking-code')).toBe('Phone · 482 915')
    await click(m, 'devices-decline')
    await until(() => m.exists('devices-asking'), (there) => !there)
    expect((await m.engine.p2pStatus()).peers).toEqual([])
    expect(await until(() => m.text('status'), (s) => s.startsWith("Didn't"))).toBe("Didn't allow Phone. To add a device, copy a new invite.")

    m.engine.p2p.asking = { id: 'dev-p', name: 'Phone', code: '482 915', expiresAt: 0 }
    await until(() => m.exists('devices-approve'), Boolean)
    await click(m, 'devices-approve')
    await until(() => m.exists('device-Phone'), Boolean)
    expect(await m.exists('devices-asking')).toBe(false)
  })

  it('waits to be let in by the other device, showing the digits, and can stop waiting', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-join'), Boolean)
    m.calls.clipboard = 'trove2.fake-invite'
    m.engine.joinWaits = true
    await click(m, 'devices-join')
    expect(await until(() => m.text('devices-state'), (s) => s.startsWith('Waiting'))).toBe('Waiting for Studio Mac · 482 915')
    expect(await m.exists('devices-invite')).toBe(false)
    await click(m, 'devices-join-cancel')
    expect(await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac'))).toBe("This Mac isn't in a group")

    await click(m, 'devices-join')
    await until(() => m.text('devices-state'), (s) => s.startsWith('Waiting'))
    m.engine.letIn(true)
    await until(() => m.exists('device-Studio Mac'), Boolean)
    expect(await until(() => m.text('status'), (s) => s.startsWith('Joined'))).toBe("Joined Studio Mac's group")
  })

  it('makes the recovery code on the device that created the group and shows it once', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-invite'), Boolean)
    // In no group: no row.
    expect(await m.exists('devices-recovery')).toBe(false)
    await click(m, 'devices-invite')
    await until(() => m.exists('devices-recovery'), Boolean)
    expect(await m.text('devices-recovery')).toBe('No recovery code')
    await click(m, 'devices-recovery-make')
    await until(() => m.exists('devices-recovery-cancel'), Boolean)
    await click(m, 'devices-recovery-cancel')
    await until(() => m.exists('devices-recovery-make'), Boolean)
    expect((await m.engine.p2pStatus()).recovery).toBe(false)

    // Making it takes a second press; the code is then shown and on the clipboard.
    await click(m, 'devices-recovery-make')
    await click(m, 'devices-recovery-confirm')
    await until(() => m.text('devices-recovery'), (s) => s === 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA')
    expect(m.calls.copy).toEqual(['trove2.fake-invite', 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA'])
    await click(m, 'devices-recovery-copy')
    await until(async () => m.calls.copy.length, (n) => n === 3)
    await click(m, 'devices-recovery-done')
    await until(() => m.text('devices-recovery'), (s) => s === 'Recovery code is on')
    expect(await m.exists('devices-recovery-make')).toBe(false)
  })

  it('offers no recovery code on a device that joined the group', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-join'), Boolean)
    m.calls.clipboard = 'trove2.fake-invite'
    await click(m, 'devices-join')
    await until(() => m.exists('devices-recovery'), Boolean)
    expect(await m.text('devices-recovery')).toBe('No recovery code')
    expect(await m.exists('devices-recovery-make')).toBe(false)
    // Making a code elsewhere shows it on here.
    m.engine.p2p.recovery = true
    await until(() => m.text('devices-recovery'), (s) => s === 'Recovery code is on')
  })

  it('shows the address the group reaches this device on, and stops and starts finding it on Tailscale', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS })
    await click(m, 'tab-devices')
    await click(m, 'devices-invite')
    await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac ·'))
    // No address and nothing turned off: no row.
    expect(await m.exists('devices-address')).toBe(false)
    m.engine.tailnet = '100.64.0.2:47610'
    await m.engine.setPeerAddress({ address: 'auto' })
    await until(() => m.exists('devices-address'), Boolean)
    expect(await m.text('devices-address')).toBe('Reached at 100.64.0.2:47610')
    await click(m, 'devices-address-found')
    await until(() => m.text('devices-address'), (s) => s === 'Tailscale address not used')
    expect(await m.engine.p2pStatus()).toMatchObject({ address: null, addressOff: true })
    await click(m, 'devices-address-found')
    await until(() => m.text('devices-address'), (s) => s === 'Reached at 100.64.0.2:47610')
    // A typed address is shown and has no switch.
    await m.engine.setPeerAddress({ address: 'studio.tail1234.ts.net:47610' })
    await until(() => m.text('devices-address'), (s) => s === 'Reached at studio.tail1234.ts.net:47610')
    expect(await m.exists('devices-address-found')).toBe(false)
  })

  it('lists what this device gave out, newest first, and forgets it', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS })
    await click(m, 'tab-shared')
    await until(() => m.exists('shared-state'), Boolean)
    // Nothing was given: it says so. An agent is given things by a device in no group too.
    expect(await until(() => m.exists('given-none').then((on) => (on ? m.text('given-none') : '')), Boolean)).toBe('No shared activity yet')
    expect(await m.exists('given-count')).toBe(false)
    m.engine.givenOut = [
      { at: 1_750_000_300, via: 'mcp', who: 'an-agent', act: 'search', what: 'kiln', place: null, n: 3 },
      { at: 1_750_000_100, via: 'device', who: 'Server', act: 'file', what: 'plan.pdf', place: 'Pottery', n: 1 },
      { at: 1_750_000_000, via: 'device', who: 'Server', act: 'text', what: 'a.txt', place: 'Pottery', n: 1212 },
    ]
    await until(() => m.exists('given-0'), Boolean)
    expect(await m.exists('given-none')).toBe(false)
    expect(await m.text('given-0')).toBe('an-agent (agent) searched for "kiln" · 3 results')
    expect(await m.text('given-1')).toBe('Server copied plan.pdf')
    expect(await m.text('given-2')).toBe('Server read the text of a.txt and 1,211 more')
    // Each has the mark of what was done, and of whether an agent or a device did it.
    const marks = (i: number) => Promise.all(['search', 'text', 'file', 'agent', 'device'].map((mark) => m.exists(`given-${mark}-${i}`)))
    expect(await marks(0)).toEqual([true, false, false, true, false])
    expect(await marks(1)).toEqual([false, false, true, false, true])
    expect(await marks(2)).toEqual([false, true, false, false, true])
    expect(await m.text('given-count')).toBe('Kept on this Mac only')
    await click(m, 'given-clear')
    await until(() => m.exists('given-none'), Boolean)
    expect(await m.exists('given-0')).toBe(false)
    expect(await m.engine.given({})).toEqual([])
    expect(await m.text('status')).toContain('Cleared the shared activity')
  })

  it('removes a device with the recovery code on the clipboard, in a group that has one', async () => {
    const m = await setup({ view: 'sources', devicesRefreshMs: REFRESH_MS })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-state'), Boolean)
    m.calls.clipboard = 'trove2.abc'
    await click(m, 'devices-join')
    await until(() => m.exists('device-Studio Mac'), Boolean)
    // The device that created the group made the code.
    m.engine.p2p.recovery = true
    await click(m, 'device-remove-Studio Mac')
    // The view learns of the code at its next refresh.
    await until(async () => ((await m.exists('device-confirm-Studio Mac')) ? m.text('device-confirm-Studio Mac') : ''), (s) => s === 'Paste Code and Remove')
    m.calls.clipboard = 'something else'
    await click(m, 'device-confirm-Studio Mac')
    await until(() => m.text('status'), (s) => s.includes('not the recovery code'))
    expect((await m.engine.p2pStatus()).peers).toHaveLength(1)
    m.calls.clipboard = ' AAAAA-AAAAA-AAAAA-AAAAA-AAAAA\n'
    await click(m, 'device-remove-Studio Mac')
    await click(m, 'device-confirm-Studio Mac')
    await until(async () => (await m.engine.p2pStatus()).peers.length, (n) => n === 0)
  })

  it('lists what a source leaves out, and why', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('more-1'), Boolean)
    await act(m, 1, 'left-out')
    await until(() => m.exists('left-node_modules'), Boolean)
    expect(await m.text('left-node_modules')).toContain('dependency or system folder')
    expect(await m.text('left-.env')).toContain('hidden')
    await act(m, 1, 'left-out')
    await until(() => m.exists('left-node_modules'), (there) => !there)
  })

  it('says which folder looks like a dataset, reads it anyway when asked, and undoes that', async () => {
    const m = await setup({ view: 'sources' })
    const readAnyway = async () => ((await m.engine.status()).sources.find((s) => s.source.id === 1)!.source.config as SourceConfig).readAnyway
    await until(() => m.exists('source-1'), Boolean)
    expect(await m.text('source-1')).toContain('2 excluded · 1 numbered set')
    await act(m, 1, 'left-out')
    await until(() => m.exists('left-Downloads/coco/val2017'), Boolean)
    expect(await m.text('left-Downloads/coco/val2017')).toContain('numbered set: 5,000 files found by name only')
    await click(m, 'read-anyway-Downloads/coco/val2017')
    await until(() => m.exists('read-undo-Downloads/coco/val2017'), Boolean)
    expect(await readAnyway()).toEqual(['Downloads/coco/val2017'])
    await until(() => m.exists('left-Downloads/coco/val2017'), (there) => !there)
    await until(() => m.text('source-1'), (text) => !text.includes('dataset'))
    await click(m, 'read-undo-Downloads/coco/val2017')
    await until(() => m.exists('left-Downloads/coco/val2017'), Boolean)
    expect(await readAnyway()).toEqual([])
  })

  it('gives one source patterns of its own', async () => {
    const m = await setup({ view: 'sources' })
    const own = async () => ((await m.engine.status()).sources.find((s) => s.source.id === 1)!.source.config as SourceConfig).excludeGlobs
    await until(() => m.exists('more-1'), Boolean)
    await act(m, 1, 'left-out')
    await until(() => m.exists('own-patterns-1'), Boolean)
    expect(await m.text('own-patterns-1')).toStartWith('No exclusions for')
    m.calls.clipboard = 'Codex/**, *.log'
    await click(m, 'own-add-1')
    await until(() => m.exists('own-remove-1-*.log'), Boolean)
    expect(await own()).toEqual(['Codex/**', '*.log'])
    await click(m, 'own-remove-1-*.log')
    await until(() => m.exists('own-remove-1-*.log'), (there) => !there)
    expect(await own()).toEqual(['Codex/**'])
  })

  it('changes when indexing runs and what is left out, list entries included', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    await click(m, 'tab-schedule')
    expect(await m.exists('source-1')).toBe(false)
    // The settings are fetched when the view opens: their rows can be a frame behind the tab.
    await until(() => m.exists('indexing-battery'), Boolean)
    await until(() => m.text('indexing-battery'), (s) => s === 'Only files changed in the last day')
    await click(m, 'indexing-battery-all')
    await until(() => m.text('indexing-battery'), (s) => s === 'Everything, as when plugged in')
    await click(m, 'indexing-hours-night')
    await until(() => m.text('indexing-hours'), (s) => s === 'Only between 22:00 and 07:00')
    await click(m, 'indexing-gentle')
    await until(async () => m.engine.indexing.gentle, (on) => on === true)
    expect(m.engine.indexing).toMatchObject({ onBattery: 'all', hours: { from: '22:00', to: '07:00' }, gentle: true })

    // A pattern from the clipboard, then an entry taken out of a default list, then that list put back.
    m.calls.clipboard = 'Archive/**, *.log\n'
    // The lists have a pane of their own.
    expect(await m.exists('list-add-exclude.patterns')).toBe(false)
    await click(m, 'tab-exclusions')
    await until(() => m.exists('list-add-exclude.patterns'), Boolean)
    await click(m, 'list-add-exclude.patterns')
    await until(() => m.text('list-value-exclude.patterns'), (s) => s === '2: Archive/**, *.log')
    await click(m, 'list-edit-exclude.projectFolders')
    await click(m, 'list-remove-exclude.projectFolders-build')
    await until(async () => m.engine.indexing.exclude?.projectFolders?.includes('build'), (has) => has === false)
    expect(m.engine.indexing.exclude!.projectFolders).toContain('dist')
    await click(m, 'list-reset-exclude.projectFolders')
    await until(async () => m.engine.indexing.exclude?.projectFolders, (list) => list === undefined)
    expect(m.engine.indexing.exclude).toEqual({ patterns: ['Archive/**', '*.log'] })
    // Nothing on the clipboard is said, not added.
    m.calls.clipboard = '  '
    await click(m, 'list-add-exclude.folders')
    await until(() => m.text('status'), (s) => s.includes('Copy the names first'))
  })

  it('shows each media setting in full, writing down what is said under recordings and videos, and a download once', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    engine.indexing = { pictures: false, audio: false, video: false, transcripts: true }
    const m = await setup({ view: 'sources', engine })
    await until(() => m.exists('source-1'), Boolean)
    await click(m, 'tab-media')
    await until(() => m.exists('indexing-transcripts-state'), Boolean)
    // On with nothing to write down from: said, not silent.
    expect(await m.text('indexing-transcripts-state')).toContain('Turn on recordings or videos first')
    expect(await m.text('indexing-audio-state')).toContain('A 555 MB download')
    expect(await m.exists('media-download')).toBe(false)

    await click(m, 'indexing-audio')
    await until(async () => m.engine.indexing.audio, (on) => on === true)
    await until(() => m.text('indexing-transcripts-state'), (s) => s.includes('1.0 GB'))
    expect(await m.text('indexing-video-state')).toContain('The same downloads as for recordings')

    // The shared download is said once, and the speech model is said to come after it.
    engine.indexing = { pictures: true, audio: true, video: true, transcripts: true }
    engine.setMediaDownload({ received: 200e6 })
    await until(() => m.text('media-download').catch(() => ''), (s) => s === 'Downloading for pictures, recordings and videos, 36% done. The download for transcripts comes after it.')
    engine.setMediaDownload({ received: 0, error: 'offline' })
    await until(() => m.text('media-download').catch(() => ''), (s) => s.startsWith('The download for pictures, recordings and videos failed (offline). Trove keeps trying.'))
    engine.setMediaDownload({ received: 555e6 + 500e6 })
    await until(() => m.text('media-download').catch(() => ''), (s) => s === 'Downloading for transcripts, 50% done.')
    engine.setMediaDownload(null)
    await until(() => m.exists('media-download'), (shown) => !shown)
  })

  it('joins a group with the invite on the clipboard', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-state'), Boolean)
    m.calls.clipboard = 'not an invite'
    await click(m, 'devices-join')
    await until(() => m.text('status'), (s) => s.includes('not a trove invite'))
    m.calls.clipboard = ' trove2.abc\n'
    await click(m, 'devices-join')
    await until(() => m.exists('device-Studio Mac'), Boolean)
  })

  it('keeps each pane to its own rows, and takes keys in every one', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    expect(await m.exists('devices-state')).toBe(false)
    await click(m, 'tab-devices')
    await until(() => m.exists('devices-state'), Boolean)
    expect(await m.exists('source-1')).toBe(false)
    expect(await m.exists('add-folder')).toBe(false)
    // Cmd-9 is the ninth pane, Cmd-1 the first again. The field above the panes has the keys.
    await m.app.getByTestId('find-setting').press('cmd-9')
    await until(() => m.exists('agents-state'), Boolean)
    expect(await m.text('pane-title')).toBe('Agents')
    await m.app.getByTestId('find-setting').press('cmd-1')
    await until(() => m.exists('source-1'), Boolean)
    // The pane chosen is said each time, to be the one opened on next.
    expect(m.calls.panes).toEqual(['devices', 'agents', 'sources'])
  })

  it('finds a setting by a word for it and goes to its pane, and opens on the pane it was left on', async () => {
    const m = await setup({ view: 'sources', pane: 'devices' })
    await until(() => m.exists('devices-state'), Boolean)
    const find = m.app.getByTestId('find-setting')
    await find.fill('hotkey')
    await until(() => m.exists('found-0'), Boolean)
    expect(await m.text('found-0')).toContain('Shortcut')
    expect(await m.exists('tab-sources')).toBe(false)
    await m.app.getByTestId('find-setting').press('enter')
    await until(() => m.exists('change-hotkey'), Boolean)
    expect(await m.exists('tab-sources')).toBe(true)
    await m.app.getByTestId('find-setting').fill('zzzz')
    await until(() => m.exists('found-none'), Boolean)
    // Escape empties the field before it leaves the view.
    await m.app.getByTestId('find-setting').press('escape')
    await until(() => m.exists('tab-sources'), Boolean)
    expect(await m.exists('sources-view')).toBe(true)
  })

  it('says in the Privacy pane when the disk is not encrypted, and nothing when it is or is not known', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-privacy')
    await until(() => m.exists('history-state'), Boolean)
    expect(await m.exists('disk-state')).toBe(false)
    m.engine.setDiskEncrypted(false)
    expect(await until(() => m.exists('disk-state'), Boolean)).toBe(true)
    expect(await m.text('disk-state')).toBe("This disk isn't encrypted")
    expect(await m.exists('disk-warning')).toBe(true)
    m.engine.setDiskEncrypted(undefined)
    await until(() => m.exists('disk-state'), (there) => !there)
  })

  it('says in the Privacy pane when files are read without a sandbox, and what to do where something can be done', async () => {
    const m = await setup({ view: 'sources' })
    await click(m, 'tab-privacy')
    await until(() => m.exists('history-state'), Boolean)
    expect(await m.exists('sandbox-state')).toBe(false)
    m.engine.setSandbox('install')
    expect(await until(() => m.exists('sandbox-state'), Boolean)).toBe(true)
    expect(await m.text('sandbox-state')).toBe('Files are read without a sandbox')
    expect(await until(() => m.text('sources-view'), (text) => text.includes('Install bubblewrap'))).toContain('restart Trove')
    m.engine.setSandbox('none')
    expect(await until(() => m.text('sources-view'), (text) => text.includes('no sandbox on this system'))).not.toContain('Install bubblewrap')
    m.engine.setSandbox('on')
    await until(() => m.exists('sandbox-state'), (there) => !there)
  })

  it('asks for setup again from the General pane', async () => {
    const m = await setup({ view: 'sources', pane: 'general' })
    await until(() => m.exists('show-setup'), Boolean)
    await m.app.getByTestId('show-setup').click()
    await until(async () => m.calls.showSetup, (n) => n === 1)
  })

  it('is worked by the keys alone: arrows through the panes, Tab to a control, Enter or Space to press it', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    // Tab leaves the field for the first control of the pane, and Enter presses it.
    await m.key('tab')
    await m.key('enter')
    await until(() => m.text('pause'), (s) => s === 'Resume Indexing')
    // Space presses it too, as it is let go.
    await m.tap('pause', 'space')
    await until(() => m.text('pause'), (s) => s === 'Pause Indexing')
    // The keys of the view work from a control as they do from the field.
    await m.key('cmd-9')
    await until(() => m.text('pane-title'), (s) => s === 'Agents')
    // A pane opens with the keys in the field again, where the arrows go through the panes.
    await m.key('up')
    await until(() => m.text('pane-title'), (s) => s === 'Shared from here')
    await m.key('down')
    await until(() => m.text('pane-title'), (s) => s === 'Agents')
    expect(m.calls.panes).toEqual(['agents', 'shared', 'agents'])
  })

  it('reaches every pane by the keys: the first nine by number, and all of them by the arrows', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    const titles = ['Folders', 'Accounts', 'Contexts', 'Schedule', 'Media', 'Exclusions', 'Devices', 'Shared from here', 'Agents', 'General', 'Privacy']
    for (const [i, title] of titles.slice(0, 9).entries()) {
      await m.key(`cmd-${i + 1}`)
      await until(() => m.text('pane-title'), (s) => s === title)
    }
    for (const title of titles.slice(9)) {
      await m.key('down')
      await until(() => m.text('pane-title'), (s) => s === title)
    }
    // The last one is the end: the arrows do not go round.
    await m.key('down')
    for (const title of titles.slice(0, -1).reverse()) {
      await m.key('up')
      await until(() => m.text('pane-title'), (s) => s === title)
    }
    expect(m.calls.panes).toEqual([...PANES.slice(1), ...PANES.slice(0, -1).reverse()])
    expect(await m.text('pane-keys')).toBe('Panes⌘1-9↑↓')
  })

  it('cuts a long path or name short of the state of its folder', async () => {
    const m = await setup({ view: 'sources' })
    const deep = await m.engine.addFolder({ path: `/Users/sam/${'Long folder/'.repeat(12)}Archive` })
    const named = await m.engine.addFolder({ path: `/Users/sam/${'Long name '.repeat(12)}` })
    const box = (id: string) => m.app.getByTestId(id).bounds()
    for (const [text, id] of [['beside', deep.id], ['name', named.id]] as const) {
      await until(() => m.exists(`${text}-${id}`), Boolean)
      const cut = await box(`${text}-${id}`)
      expect(cut.width).toBeGreaterThan(100)
      expect(cut.x + cut.width).toBeLessThanOrEqual((await box(`state-${id}`)).x)
    }
    // The name keeps its width: only the path gives way.
    expect((await box(`name-${deep.id}`)).width).toBeGreaterThan(40)
  })

  it('shows the whole of a control that Tab goes to, and moves nothing for one in view', async () => {
    const m = await setup({ view: 'sources', pane: 'exclusions' })
    await until(() => m.exists('indexing-hidden'), Boolean)
    const box = (id: string) => m.app.getByTestId(id).bounds()
    const pane = await box('pane-body')
    const inView = (b: { y: number; height: number }) => b.y >= pane.y && b.y + b.height <= pane.y + pane.height
    const first = await box('indexing-hidden')
    const last = 'list-add-unread.nameHas'
    expect(inView(await box(last))).toBe(false)
    await m.app.getByTestId('find-setting').click()
    await m.key('tab')
    expect((await box('indexing-hidden')).y).toBe(first.y)
    // Back past the field is the end of the pane, whose last control was below the fold.
    await m.key('shift-tab')
    await m.key('shift-tab')
    for (let i = 0; i < PANES.length + 4 && !inView(await box(last)); i++) await m.key('shift-tab')
    await until(() => box(last), inView)
  })

  it('does not scroll a pane that fits', async () => {
    const m = await setup({ view: 'sources', pane: 'schedule' })
    await until(() => m.exists('indexing-battery'), Boolean)
    const before = await m.app.getByTestId('indexing-battery').bounds()
    await m.app.getByTestId('pane-body').wheel(0, -400)
    await sleep(100)
    expect(await m.app.getByTestId('indexing-battery').bounds()).toEqual(before)
  })

  it('has the title of every pane at one height, with a sentence under it or without', async () => {
    const m = await setup({ view: 'sources' })
    const heights = new Set<number>()
    const titles = new Set<string>()
    for (const pane of PANES) {
      await click(m, `tab-${pane}`)
      titles.add(await until(() => m.text('pane-title'), (t) => !titles.has(t)))
      heights.add((await m.app.getByTestId('pane-title').bounds()).y)
    }
    expect(titles.size).toBe(PANES.length)
    expect(heights.size).toBe(1)
  })

  it('names the groups of panes without stopping Tab at them or answering a click', async () => {
    const m = await setup({ view: 'sources', pane: 'general' })
    await until(() => m.exists('update-state'), Boolean)
    expect(await Promise.all(['search', 'indexing', 'sharing', 'trove'].map((g) => m.text(`group-${g}`)))).toEqual(['Search in', 'Indexing', 'Sharing', 'Trove'])
    await m.app.getByTestId('group-search').click()
    expect(await m.text('pane-title')).toBe('General')
    // The first stop after the field is the first control of the pane.
    await m.app.getByTestId('find-setting').click()
    await m.key('tab')
    await m.key('enter')
    await until(async () => m.calls.login, (on) => on === true)
    expect(m.calls.panes).toEqual([])
  })

  it('finds a setting in the pane it is in, and by the group of that pane', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    for (const [word, title, pane, row] of [
      ['battery', 'On battery', 'Schedule', 'indexing-battery'],
      ['ocr', 'Read scanned pages and the text in pictures', 'Media', 'indexing-ocr'],
      ['transcripts', 'Transcribe recordings and videos', 'Media', 'indexing-transcripts'],
      ['share folders', 'Shared from here', 'Shared from Here', 'shared-state'],
      ['clear searches', 'History', 'Privacy', 'history-state'],
      ['sharing invite', 'Your devices', 'Devices', 'devices-state'],
    ] as const) {
      await m.app.getByTestId('find-setting').fill(word)
      await until(() => m.exists('found-0').then((on) => (on ? m.text('found-0') : '')), (s) => s === `${title}${pane}`)
      await m.app.getByTestId('find-setting').press('enter')
      await until(() => m.exists(row), Boolean)
    }
  })

  it('says in the pane of what is shared that there is no group yet, and goes to where one is started', async () => {
    const m = await setup({ view: 'sources', pane: 'shared' })
    await until(() => m.exists('shared-state'), Boolean)
    expect(await m.text('shared-state')).toBe("This Mac isn't in a group")
    expect(await m.exists('share-1')).toBe(false)
    await m.app.getByTestId('shared-devices').click()
    await until(() => m.exists('devices-invite'), Boolean)
    expect(await m.text('pane-title')).toBe('Devices')
  })

  it('says in the pane of what is shared when there is nothing to share', async () => {
    const m = await setup({ view: 'sources', pane: 'shared', engineOptions: { empty: true } })
    await m.engine.peerInvite()
    expect(await until(() => m.exists('shared-state').then((on) => (on ? m.text('shared-state') : '')), (s) => s.startsWith('Nothing'))).toBe('Nothing to share yet')
  })

  it('pauses and resumes indexing', async () => {
    const m = await setup({ view: 'sources' })
    await until(() => m.exists('source-1'), Boolean)
    await m.app.getByTestId('pause').click()
    await until(() => m.text('status'), (s) => s.startsWith('Indexing paused'))
    expect((await m.engine.status()).indexing.paused).toBe(true)
    expect(await m.text('pause')).toBe('Resume Indexing')
    await m.app.getByTestId('pause').click()
    await until(() => m.text('status'), (s) => /^Indexing · \d/.test(s))
    expect((await m.engine.status()).indexing.paused).toBe(false)
  })

  it('shows rescan progress from status events', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ view: 'sources', engine })
    await until(() => m.exists('more-1'), Boolean)
    await act(m, 1, 'rescan')
    await until(() => m.text('status'), (s) => s.startsWith('Indexing') && s.endsWith('left'))
    engine.tick()
    const strip = await until(() => m.text('status'), (s) => /^Indexing · [\d,]+ of [\d,]+ files indexed · about 12 min left$/.test(s))
    expect(strip).toMatch(/^Indexing · [\d,]+ of [\d,]+ files indexed · about 12 min left$/)
  })

  it('says how many recordings and videos come after the estimate', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    engine.setEtaLater(3)
    const m = await setup({ view: 'sources', engine })
    expect(await until(() => m.text('status'), (s) => s.includes('then'))).toMatch(/^Indexing · [\d,]+ of [\d,]+ files indexed · about 12 min left, then 3 recordings and videos$/)
    engine.setEtaLater(1)
    expect(await until(() => m.text('status'), (s) => s.includes('then 1'))).toMatch(/^Indexing · [\d,]+ of [\d,]+ files indexed · about 12 min left, then 1 recording or video$/)
  })

  it('shows how far into a recording the reading has got instead of an estimate', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    engine.setReading({ path: '/Users/sam/Lectures/week 3.m4a', media: { part: 'speech', second: 750 } })
    const m = await setup({ view: 'sources', engine })
    const strip = await until(() => m.text('status'), (s) => s.includes('into'))
    expect(strip).toMatch(/^Indexing · [\d,]+ of [\d,]+ files indexed · 12:30 into week 3\.m4a$/)
    // Once its decoder has said how long the file is, so does the strip.
    engine.setReading({ path: '/Users/sam/Lectures/week 3.m4a', media: { part: 'speech', second: 750, duration: 2890.4 } })
    expect(await until(() => m.text('status'), (s) => s.includes(' of 48:10'))).toMatch(/^Indexing · [\d,]+ of [\d,]+ files indexed · 12:30 of 48:10 in week 3\.m4a$/)
  })

  it('lists the files of a source that not indexed, with why', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } })
    engine.failed.set(1, [{ path: 'Videos/tape.mpg', error: 'the file not indexed: no video stream' }])
    const m = await setup({ view: 'sources', engine })
    // Only a source with such files offers the list.
    await until(() => m.exists('more-2'), Boolean)
    await click(m, 'more-2')
    await until(() => m.exists('rescan-2'), Boolean)
    expect(await m.exists('failed-2')).toBe(false)
    await m.app.getByTestId('rescan-2').click()
    await act(m, 1, 'failed')
    await until(() => m.exists('failed-Videos/tape.mpg'), Boolean)
    await click(m, 'more-1')
    await until(() => m.exists('failed-1'), Boolean)
    expect(await m.text('failed-1')).toBe('Hide Files Not Indexed')
  })
})

describe('first run', () => {
  it('welcomes with an Add a folder button, then searches the new source', async () => {
    const engine = new FakeEngine({ now: FIXED_NOW, empty: true, latency: { keyword: 0, hybrid: 0 } })
    const m = await setup({ engine, folder: '/Users/sam/Notes' })
    await until(() => m.exists('welcome'), Boolean)
    expect(await m.text('status')).toBe('No folders yet')
    await m.app.getByTestId('empty-action').click()
    await until(async () => !(await m.exists('welcome')), Boolean)
    expect((await engine.status()).sources.map((s) => s.source.name)).toEqual(['Notes'])
    expect(await m.exists('idle')).toBe(true)
  })
})
