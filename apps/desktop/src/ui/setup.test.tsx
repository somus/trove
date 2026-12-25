import { afterEach, describe, expect, it } from 'bun:test'

import { FakeEngine } from '../dev/fake-engine'
import { FIXED_NOW, mount, until } from '../testing/harness'

let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

const FOLDERS = [
  { name: 'Documents', path: '/Users/sam/Documents' },
  { name: 'Desktop', path: '/Users/sam/Desktop' },
  { name: 'Downloads', path: '/Users/sam/Downloads' },
]

async function setup(opts: Parameters<typeof mount>[0] = {}) {
  const m = await mount({ setup: FOLDERS, engineOptions: { empty: true }, ...opts })
  close = m.close
  await until(() => m.exists('setup'), Boolean)
  return m
}

const sources = async (m: Awaited<ReturnType<typeof mount>>) => (await m.engine.status()).sources.map((s) => s.source.name)
const step = (m: Awaited<ReturnType<typeof mount>>, n: number) => until(() => m.text('setup-step'), (s) => s === `Step ${n} of 4`)

describe('first-run setup', () => {
  it('adds the folders left ticked, shows the model and the shortcut, searches what is indexed, and ends on that search', async () => {
    const m = await setup()
    expect(await m.text('setup-next')).toBe('Add 3 Folders')
    await m.app.getByTestId('setup-pick-1').click()
    await until(() => m.text('setup-next'), (s) => s === 'Add 2 Folders')
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    expect(await sources(m)).toEqual(['Documents', 'Downloads'])
    expect(await m.text('setup-model')).toBe('Ready')

    await m.app.getByTestId('setup-next').click()
    await step(m, 3)
    expect(await m.text('setup-hotkey')).toBe('⌥ Space')
    expect(await m.text('setup-try')).toContain('Try it')
    m.summon()
    await until(() => m.text('setup-try'), (s) => s === 'The shortcut works.')

    expect(await m.exists('setup-login')).toBe(true)
    expect(m.calls.login).toBe(false)
    await m.app.getByTestId('setup-next').click()
    await step(m, 4)
    expect(await m.text('setup-next')).toBe('Start Searching')
    // Searches that find something now are offered, and one picked is asked of the index.
    await until(() => m.exists('setup-example-0'), Boolean)
    await m.app.getByTestId('setup-example-0').click()
    await until(() => m.exists('setup-hit-0'), Boolean)
    await m.app.getByTestId('setup-query').fill('zzqx')
    await until(() => m.exists('setup-no-hits'), Boolean)
    expect(await m.text('setup-no-hits')).toStartWith('Nothing found for "zzqx" yet.')
    await m.app.getByTestId('setup-query').fill('report')
    await until(() => m.exists('setup-hit-0'), Boolean)

    expect(m.calls.setupDone).toBe(0)
    await m.app.getByTestId('setup-next').click()
    // The panel carries on with the search.
    await until(() => m.exists('results'), Boolean)
    expect(m.engine.calls.at(-1)!.query).toBe('report')
    expect(m.calls.setupDone).toBe(1)
    // Starting at sign-in is offered turned on, and is done as setup ends.
    expect(m.calls.login).toBe(true)
  })

  it('starting at sign-in turned off on the last step is left off, skipping leaves it alone, and a run that cannot be started is not asked', async () => {
    const m = await setup()
    for (const n of [2, 3]) {
      await m.app.getByTestId('setup-next').click()
      await step(m, n)
    }
    await m.app.getByTestId('setup-login').click()
    await m.app.getByTestId('setup-next').click()
    await step(m, 4)
    await m.app.getByTestId('setup-next').click()
    await until(async () => m.calls.setupDone, (n) => n === 1)
    expect(m.calls.login).toBe(false)
    await m.close()

    const skipped = await setup()
    await skipped.app.getByTestId('setup-skip').click()
    await until(async () => skipped.calls.setupDone, (n) => n === 1)
    expect(skipped.calls.login).toBe(false)
    await skipped.close()

    // Skipped on the step that shows the switch, it is as the switch says: the person saw it on.
    const late = await setup()
    for (const n of [2, 3]) {
      await late.app.getByTestId('setup-next').click()
      await step(late, n)
    }
    await late.app.getByTestId('setup-skip').click()
    await until(async () => late.calls.setupDone, (n) => n === 1)
    expect(late.calls.login).toBe(true)
    await late.close()

    const source = await setup({ login: null })
    for (const n of [2, 3]) {
      await source.app.getByTestId('setup-next').click()
      await step(source, n)
    }
    expect(await source.exists('setup-hotkey')).toBe(true)
    expect(await source.exists('setup-login')).toBe(false)
  })

  it('skipped, it adds nothing and leaves the welcome that offers a folder', async () => {
    const m = await setup()
    expect(await m.exists('setup-icon')).toBe(true)
    await m.app.getByTestId('setup-skip').click()
    await until(() => m.exists('welcome'), Boolean)
    expect(await m.exists('app-icon')).toBe(true)
    expect(await sources(m)).toEqual([])
    expect(m.calls.setupDone).toBe(1)
  })

  it('a folder chosen by hand joins the list, and going back does not add a folder twice', async () => {
    const m = await setup({ folder: '/Volumes/Work/Clients' })
    await m.app.getByTestId('setup-add').click()
    await until(() => m.text('setup-next'), (s) => s === 'Add 4 Folders')
    expect(m.calls.chooseFolder).toBe(1)
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    expect(await sources(m)).toEqual(['Documents', 'Desktop', 'Downloads', 'Clients'])

    await m.app.getByTestId('setup-back').click()
    await step(m, 1)
    expect(await m.text('setup-added-0')).toBe('Added')
    expect(await m.text('setup-next')).toBe('Continue')
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    expect((await sources(m)).length).toBe(4)
  })

  it('says how far the model has got while it is on its way', async () => {
    const m = await setup({ engine: new FakeEngine({ now: FIXED_NOW, empty: true, embedderReadyAfterMs: Infinity, modelDownload: { received: 124_000_000, total: 327_000_000 } }) })
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    expect(await m.text('setup-model')).toBe('Downloading')
    expect(await m.text('setup-download')).toBe('Downloading 124 MB of 327 MB')
  })

  it('a kind of file switched on is read from then on, and its download is counted', async () => {
    const m = await setup()
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    expect(await m.exists('setup-download')).toBe(false)
    expect((await m.engine.getIndexing()).inForce.pictures).toBe(false)

    m.engine.setMediaDownload({ received: 100_000_000 })
    await m.app.getByTestId('setup-read-pictures').click()
    await until(() => m.exists('setup-download'), Boolean)
    expect(await m.text('setup-download')).toBe('Downloading 100 MB of 555 MB')
    expect((await m.engine.getIndexing()).inForce.pictures).toBe(true)

    // Recordings come with the same download; what is said has one of its own.
    await m.app.getByTestId('setup-read-audio').click()
    await until(async () => (await m.engine.getIndexing()).inForce.audio, Boolean)
    expect(await m.text('setup-download')).toBe('Downloading 100 MB of 555 MB')
    await m.app.getByTestId('setup-read-transcripts').click()
    await until(() => m.text('setup-download'), (s) => s === 'Downloading 100 MB of 1.6 GB')
  })

  it('a folder inside one of them is excluded from its first scan, and one outside it is not taken', async () => {
    const m = await setup({ folder: '/Users/sam/Documents/Archive' })
    await m.app.getByTestId('setup-exclude-1').click()
    await until(() => m.exists('setup-error'), Boolean)
    expect(await m.text('setup-error')).toBe('Choose a folder inside Desktop to exclude.')

    await m.app.getByTestId('setup-exclude-0').click()
    await until(() => m.text('setup-folder-detail-0'), (d) => d.endsWith('excludes Archive'))
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    const documents = (await m.engine.status()).sources.find((x) => x.source.name === 'Documents')!
    expect(documents.source.config.settings).toMatchObject({ exclude: ['Archive/**'] })
  })

  it('joins the group of another device on the last step, with the invite that was copied', async () => {
    const m = await setup()
    for (const i of [0, 1, 2]) await m.app.getByTestId(`setup-pick-${i}`).click()
    await until(() => m.text('setup-next'), (s) => s === 'Continue')
    for (const n of [2, 3, 4]) {
      await m.app.getByTestId('setup-next').click()
      await step(m, n)
    }
    // With no folder and no group there is nothing to search, and the step says so.
    expect(await m.text('setup-try-search')).toStartWith('There is nothing to search yet.')
    expect(await m.exists('setup-query')).toBe(false)
    m.calls.clipboard = ' trove2.fake-invite\n'
    // The other device's user allows it; the digits to compare show until then.
    m.engine.joinWaits = true
    await m.app.getByTestId('setup-join').click()
    expect(await until(() => m.text('setup-join-state'), (d) => d.startsWith('Waiting'))).toBe('Waiting for Studio Mac. Allow this Mac there if it shows 482 915.')
    await m.app.getByTestId('setup-join-cancel').click()
    await until(() => m.exists('setup-join'), Boolean)
    expect(await m.text('setup-join-state')).toContain('Optional.')
    await m.app.getByTestId('setup-join').click()
    await until(() => m.text('setup-join-state'), (d) => d.startsWith('Waiting'))
    m.engine.letIn(true)
    await until(() => m.text('setup-join-state'), (d) => d.includes("Studio Mac's group"))
    expect(await m.exists('setup-join')).toBe(false)
    expect(await m.exists('setup-query')).toBe(true)
  })

  it('says which folder the system would not let it read, on every step, until it can', async () => {
    const m = await setup()
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    const desktop = (await m.engine.status()).sources.find((x) => x.source.name === 'Desktop')!.source.id
    m.engine.setRefused(desktop, 'not allowed to read /Users/sam/Desktop')
    await until(() => m.exists('setup-refused'), Boolean)
    expect(await m.text('setup-refused')).toMatch(/allowed Trove to open Desktop$/)
    if (process.platform === 'darwin') {
      await m.app.getByTestId('setup-privacy').click()
      await until(async () => m.calls.browse.length, Boolean)
      expect(m.calls.browse[0]).toStartWith('x-apple.systempreferences:')
    }
    await m.app.getByTestId('setup-next').click()
    await step(m, 3)
    expect(await m.exists('setup-refused')).toBe(true)
    m.engine.setRefused(desktop, null)
    await until(async () => !(await m.exists('setup-refused')), Boolean)
  })

  it('says so when another app holds the shortcut', async () => {
    const m = await setup({ hotkeyRegistered: false })
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    await m.app.getByTestId('setup-next').click()
    await step(m, 3)
    expect(await m.exists('setup-hotkey-taken')).toBe(true)
    expect(await m.text('setup-try')).toBe('Another app uses ⌥ Space. Choose a different shortcut.')
  })

  it('asked for again in Settings, it is shown to an install that has folders, with those folders as added', async () => {
    const m = await mount({ setup: FOLDERS, setupAgain: true })
    close = m.close
    await until(() => m.exists('setup'), Boolean)
    const documents = (await m.engine.status()).sources.findIndex((s) => s.source.name === 'Documents')
    expect(documents).toBeGreaterThanOrEqual(0)
    const before = (await sources(m)).length
    // A folder that is searched already is not offered again, and going on adds only the others.
    await until(() => m.exists('setup-added-0'), Boolean)
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    expect((await sources(m)).filter((n) => n === 'Documents').length).toBe(1)
    expect((await sources(m)).length).toBeGreaterThanOrEqual(before)
  })

  it('leaves a list of what to try in the empty panel, which ticks off and can be put away', async () => {
    const m = await mount({ started: {} })
    close = m.close
    await until(() => m.exists('started'), Boolean)
    expect(await m.text('started-searched-state')).toBe('Search for a file')
    expect(await m.text('started-actions-state')).toBe('Open the actions menu')

    await m.input.fill('budget')
    await until(async () => m.calls.started?.searched, Boolean)
    expect(m.calls.started?.filtered).toBeUndefined()
    await m.input.fill('')
    await until(() => m.exists('started'), Boolean)
    expect(await m.text('started-searched-state')).toBe('Search for a file · done')

    // The filter step runs a search with one, and the actions step opens the menu.
    await until(() => m.text('started-filtered-note'), (s) => s.startsWith('Try'))
    await m.app.getByTestId('started-filtered').click()
    await until(async () => m.calls.started?.filtered, Boolean)
    await m.input.fill('')
    await until(() => m.exists('started'), Boolean)
    await m.app.getByTestId('started-actions').click()
    await until(async () => m.calls.started?.actions, Boolean)

    await m.close()
    const put = await mount({ started: {} })
    close = put.close
    await until(() => put.exists('started'), Boolean)
    await put.app.getByTestId('started-hide').click()
    await until(async () => !(await put.exists('started')), Boolean)
    expect(put.calls.started?.hidden).toBe(true)
    // The examples have the room again.
    await until(() => put.exists('example-0'), Boolean)
  })

  it('is not shown to an install that has folders, or once it was done', async () => {
    const withSources = await mount({ setup: FOLDERS })
    close = withSources.close
    await until(() => withSources.exists('idle'), Boolean)
    expect(await withSources.exists('setup')).toBe(false)
    await withSources.close()

    const done = await mount({ engineOptions: { empty: true } })
    close = done.close
    await until(() => done.exists('welcome'), Boolean)
    expect(await done.exists('setup')).toBe(false)
  })
})
