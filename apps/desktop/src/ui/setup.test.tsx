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
const step = (m: Awaited<ReturnType<typeof mount>>, n: number) => until(() => m.text('setup-step'), (s) => s === `Step ${n} of 3`)

describe('first-run setup', () => {
  it('adds the folders left ticked, shows the model and the shortcut, and ends on a search', async () => {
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

    expect(m.calls.setupDone).toBe(0)
    await m.app.getByTestId('setup-next').click()
    await until(() => m.exists('idle'), Boolean)
    expect(m.calls.setupDone).toBe(1)
  })

  it('skipped, it adds nothing and leaves the welcome that offers a folder', async () => {
    const m = await setup()
    await m.app.getByTestId('setup-skip').click()
    await until(() => m.exists('welcome'), Boolean)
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
    expect(await m.text('setup-model-detail')).toBe('124 MB of 327 MB')
  })

  it('says so when another app holds the shortcut', async () => {
    const m = await setup({ hotkeyRegistered: false })
    await m.app.getByTestId('setup-next').click()
    await step(m, 2)
    await m.app.getByTestId('setup-next').click()
    await step(m, 3)
    expect(await m.exists('setup-hotkey-taken')).toBe(true)
    expect(await m.text('setup-try')).toBe('Another app holds ⌥ Space. Choose a different one.')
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
