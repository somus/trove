// Renders the panel in GPUIX's offscreen GPU test renderer and writes PNGs to
// apps/desktop/screenshots/.   bun scripts/shot.tsx
import { existsSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { REPLY } from '../src/dev/fake-corpus'
import { droppingEngine, FakeEngine, REFUSED_PASSWORD } from '../src/dev/fake-engine'
import type { Appearance } from '../src/theme'
import { FIXED_NOW, mount, sleep, until } from '../src/testing/harness'

const out = path.resolve(import.meta.dir, '../screenshots')
mkdirSync(out, { recursive: true })

type Shot = { name: string; run: (m: Awaited<ReturnType<typeof mount>>) => Promise<void> }

async function typeAndSettle(m: Awaited<ReturnType<typeof mount>>, query: string) {
  await m.input.fill(query)
  await until(() => m.text('meta'), (s) => /keyword \+ semantic|keyword only|warming/.test(s) && !/pending/.test(s))
  await sleep(150)
}

async function chooseProvider(m: Awaited<ReturnType<typeof mount>>, provider: string) {
  await m.app.getByTestId('account-preset').click()
  await until(() => m.exists(`account-preset-${provider}`), Boolean)
  await m.app.getByTestId(`account-preset-${provider}`).click()
}

const scenes: Array<Shot & { appearance: Appearance; engine?: () => FakeEngine; view?: 'sources'; setup?: true; started?: { searched?: boolean }; folder?: string }> = []
/** What first-run setup offers, under the home folder so the paths read the same on every machine. */
const USUAL = ['Documents', 'Desktop', 'Downloads'].map((name) => ({ name, path: path.join(homedir(), name) }))
const newInstall = (more: ConstructorParameters<typeof FakeEngine>[0] = {}) => () => new FakeEngine({ now: FIXED_NOW, empty: true, latency: { keyword: 0, hybrid: 0 }, ...more })
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `search-${appearance}`,
    appearance,
    run: async (m) => {
      await typeAndSettle(m, 'budget pdf ')
      await m.input.press('down')
      await m.input.press('down')
    },
  })
  scenes.push({
    name: `sources-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('more-2').click()
      await until(() => m.exists('rescan-2'), Boolean)
      await sleep(100)
    },
  })
}
// Opening a file whose drive is away: the footer warns.
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `offline-${appearance}`,
    appearance,
    run: async (m) => {
      await typeAndSettle(m, 'tax in Old Laptop ')
      await m.input.press('down')
      await m.input.press('enter')
      await until(() => m.exists('notice-warn'), Boolean)
      await sleep(300)
    },
  })
}
scenes.push({
  name: 'empty-dark',
  appearance: 'dark',
  engine: () => new FakeEngine({ now: FIXED_NOW, empty: true, latency: { keyword: 0, hybrid: 0 } }),
  run: async (m) => {
    await until(() => m.exists('welcome'), Boolean)
  },
})
scenes.push({
  name: 'empty-light',
  appearance: 'light',
  engine: () => new FakeEngine({ now: FIXED_NOW, empty: true, latency: { keyword: 0, hybrid: 0 } }),
  run: async (m) => {
    await until(() => m.exists('welcome'), Boolean)
  },
})
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `setup-folders-${appearance}`,
    appearance,
    setup: true,
    engine: newInstall(),
    run: async (m) => {
      await until(() => m.exists('setup'), Boolean)
    },
  })
}
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `setup-read-${appearance}`,
    appearance,
    setup: true,
    engine: newInstall({ embedderReadyAfterMs: Infinity, modelDownload: { received: 124_000_000, total: 327_000_000 } }),
    run: async (m) => {
      await until(() => m.exists('setup'), Boolean)
      await m.app.getByTestId('setup-next').click()
      await until(() => m.exists('setup-model'), Boolean)
      m.engine.setMediaDownload({ received: 60_000_000 })
      await m.app.getByTestId('setup-read-pictures').click()
      await until(() => m.text('setup-download'), (s) => s.includes('882 MB'))
    },
  })
}
scenes.push({
  name: 'setup-exclusions-dark',
  appearance: 'dark',
  setup: true,
  folder: path.join(homedir(), 'Documents', 'Archive'),
  engine: newInstall({ embedderReadyAfterMs: Infinity }),
  run: async (m) => {
    await until(() => m.exists('setup'), Boolean)
    await m.app.getByTestId('setup-exclude-0').click()
    await until(() => m.text('setup-folder-detail-0'), (d) => d.endsWith('Archive'))
  },
})
scenes.push({
  name: 'setup-refused-dark',
  appearance: 'dark',
  setup: true,
  engine: newInstall(),
  run: async (m) => {
    await until(() => m.exists('setup'), Boolean)
    await m.app.getByTestId('setup-next').click()
    await until(() => m.exists('setup-model'), Boolean)
    m.engine.setRefused((await m.engine.status()).sources[1]!.source.id, `not allowed to read ${path.join(homedir(), 'Desktop')}`)
    await until(() => m.exists('setup-refused'), Boolean)
  },
})
scenes.push({
  name: 'setup-shortcut-dark',
  appearance: 'dark',
  setup: true,
  engine: newInstall(),
  run: async (m) => {
    await until(() => m.exists('setup'), Boolean)
    await m.app.getByTestId('setup-next').click()
    await until(() => m.exists('setup-model'), Boolean)
    await m.app.getByTestId('setup-next').click()
    await until(() => m.exists('setup-hotkey'), Boolean)
  },
})
for (const [name, asked] of [['setup-try-dark', ''], ['setup-try-found-light', 'report']] as const) {
  scenes.push({
    name,
    appearance: name.endsWith('light') ? 'light' : 'dark',
    setup: true,
    engine: newInstall(),
    run: async (m) => {
      await until(() => m.exists('setup'), Boolean)
      await m.app.getByTestId('setup-next').click()
      await until(() => m.exists('setup-model'), Boolean)
      await m.app.getByTestId('setup-next').click()
      await until(() => m.exists('setup-hotkey'), Boolean)
      await m.app.getByTestId('setup-next').click()
      await until(() => m.exists('setup-example-0'), Boolean)
      if (!asked) return
      await m.app.getByTestId('setup-query').fill(asked)
      await until(() => m.exists('setup-hit-0'), Boolean)
    },
  })
}
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `started-${appearance}`,
    appearance,
    started: { searched: true },
    run: async (m) => {
      await until(() => m.text('started-filtered-note'), (s) => s.startsWith('Try'))
    },
  })
}
scenes.push({
  name: 'warming-up-dark',
  appearance: 'dark',
  engine: () => new FakeEngine({ now: FIXED_NOW, embedderReadyAfterMs: Infinity, latency: { keyword: 0, hybrid: 0 } }),
  run: async (m) => typeAndSettle(m, 'invoice'),
})
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `recent-${appearance}`,
    appearance,
    run: async (m) => {
      for (const query of ['harbour', 'lease', 'budget pdf', 'image']) {
        const { hits } = await m.engine.search({ query, limit: 3 })
        for (const [i, hit] of hits.entries()) await m.engine.recordOpen({ query, itemId: hit.itemId, rank: i + 1 })
      }
      m.summon()
      await until(() => m.exists('recent'), Boolean)
      await m.input.press('down')
    },
  })
}
scenes.push({
  name: 'idle-dark',
  appearance: 'dark',
  run: async (m) => {
    await until(() => m.exists('idle'), Boolean)
  },
})
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `grid-${appearance}`,
    appearance,
    run: async (m) => {
      await typeAndSettle(m, 'image ')
      await until(() => m.exists('tile-0'), Boolean)
      // To the tiles, then to the second of the second line.
      for (const key of ['down', 'down', 'right']) await m.key(key)
      await until(() => m.exists('preview-picture'), Boolean)
      await sleep(200)
    },
  })
}
// Larger tiles, three to a line, and the actions that choose their size.
scenes.push({
  name: 'grid-large-dark',
  appearance: 'dark',
  run: async (m) => {
    await typeAndSettle(m, 'image ')
    await until(() => m.exists('tile-0'), Boolean)
    await m.input.press('cmd-=')
    await m.input.press('cmd-k')
    await until(() => m.exists('action-larger'), Boolean)
    await sleep(300)
  },
})
scenes.push({
  name: 'grid-small-light',
  appearance: 'light',
  run: async (m) => {
    await typeAndSettle(m, 'image ')
    await until(() => m.exists('tile-0'), Boolean)
    await m.input.press('cmd--')
    await sleep(300)
  },
})
scenes.push({
  name: 'grid-videos-dark',
  appearance: 'dark',
  run: async (m) => {
    await typeAndSettle(m, 'harbour video ')
    await until(() => m.exists('tile-0'), Boolean)
    await sleep(300)
  },
})
scenes.push({
  name: 'actions-dark',
  appearance: 'dark',
  run: async (m) => {
    await typeAndSettle(m, 'harbour')
    await m.input.press('down')
    await m.input.press('cmd-k')
    await until(() => m.exists('action-copy'), Boolean)
  },
})
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `update-${appearance}`,
    appearance,
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, update: '0.2.0', autoUpdate: false }),
    run: async (m) => {
      await typeAndSettle(m, 'budget pdf ')
      await until(() => m.exists('update-banner'), Boolean)
    },
  })
  scenes.push({
    name: `update-later-${appearance}`,
    appearance,
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, update: '0.2.0', autoUpdate: false }),
    run: async (m) => {
      await typeAndSettle(m, 'budget pdf ')
      await until(() => m.exists('update-banner'), Boolean)
      await m.app.getByTestId('update-banner-later').click()
      await until(() => m.exists('update-available'), Boolean)
    },
  })
  scenes.push({
    name: `updated-${appearance}`,
    appearance,
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, updated: '0.2.0' }),
    run: async (m) => {
      await typeAndSettle(m, 'budget pdf ')
      await until(() => m.exists('updated'), Boolean)
    },
  })
  // The Privacy pane on a disk that is not encrypted.
  scenes.push({
    name: `unencrypted-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      m.engine.setDiskEncrypted(false)
      await m.app.getByTestId('tab-privacy').click()
      await until(() => m.exists('disk-state'), Boolean)
    },
  })
  // The Privacy pane on a Linux machine with no bubblewrap to use.
  scenes.push({
    name: `unsandboxed-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      m.engine.setSandbox('install')
      await m.app.getByTestId('tab-privacy').click()
      await until(() => m.exists('sandbox-state'), Boolean)
    },
  })
  scenes.push({
    name: `update-settings-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, update: '0.2.0' }),
    run: async (m) => {
      await m.app.getByTestId('tab-general').click()
      await until(() => m.exists('update-state'), Boolean)
    },
  })
}
scenes.push({
  name: 'find-setting-dark',
  appearance: 'dark',
  view: 'sources',
  run: async (m) => {
    await until(() => m.exists('source-1'), Boolean)
    await m.app.getByTestId('find-setting').fill('fan')
    await until(() => m.exists('found-0'), Boolean)
  },
})
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `keys-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.key('cmd-4')
      await until(() => m.text('pane-title'), (s) => s === 'Schedule')
      // Tab from the field: the control that has the keys wears the ring.
      for (let i = 0; i < 3; i++) await m.key('tab')
    },
  })
}
// The last control of a long pane, scrolled to by Tab.
scenes.push({
  name: 'keys-scrolled-dark',
  appearance: 'dark',
  view: 'sources',
  run: async (m) => {
    await until(() => m.exists('source-1'), Boolean)
    await m.app.getByTestId('tab-exclusions').click()
    await until(() => m.exists('indexing-hidden'), Boolean)
    await m.app.getByTestId('find-setting').click()
    // Hidden files, then Edit and Paste of each of the eight lists, one of which has nothing to edit.
    for (let i = 0; i < 16; i++) await m.key('tab')
    await sleep(200)
  },
})
// Filters that left nothing, searched as words: the line above the results names them.
scenes.push({
  name: 'dropped-dark',
  appearance: 'dark',
  engine: () => droppingEngine(['PDF', '1999']),
  run: async (m) => {
    await m.input.fill('budget pdf from 1999')
    await until(() => m.exists('count'), Boolean)
    await sleep(300)
  },
})
scenes.push({
  name: 'no-results-dark',
  appearance: 'dark',
  run: async (m) => {
    await m.input.fill('zebra pdf last week ')
    await until(() => m.exists('no-results'), Boolean)
  },
})
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `schedule-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-schedule').click()
      await until(() => m.exists('indexing-battery'), Boolean)
    },
  })
  scenes.push({
    name: `media-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-media').click()
      await until(() => m.exists('indexing-ocr'), Boolean)
    },
  })
  for (const pane of ['general', 'privacy'] as const) {
    scenes.push({
      name: `${pane}-${appearance}`,
      appearance,
      view: 'sources',
      run: async (m) => {
        await until(() => m.exists('source-1'), Boolean)
        await m.app.getByTestId(`tab-${pane}`).click()
        await until(() => m.exists(pane === 'general' ? 'update-state' : 'history-state'), Boolean)
      },
    })
  }
  scenes.push({
    name: `exclusions-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-exclusions').click()
      await until(() => m.exists('list-edit-exclude.projectFolders'), Boolean)
    },
  })
  scenes.push({
    name: `contexts-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-contexts').click()
      await until(() => m.exists('context-name'), Boolean)
      await m.app.getByTestId('pick-1').click()
    },
  })
  scenes.push({
    name: `devices-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('devices-state'), Boolean)
      await m.app.getByTestId('devices-invite').click()
      await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac'))
      m.engine.tailnet = '100.64.0.2:47610'
      await m.engine.setPeerAddress({ address: 'auto' })
      await until(() => m.exists('devices-address'), Boolean)
    },
  })
  // What is shared from here: folders, one of them on a drive, and then accounts.
  scenes.push({
    name: `shared-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true }),
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.engine.peerInvite()
      await m.engine.setShared({ sourceIds: [1, 6], catalogAccountIds: [6] })
      await m.app.getByTestId('tab-shared').click()
      await until(() => m.exists('share-away-6'), Boolean)
    },
  })
  // What agents may reach: off as at first, on with no limits, and on with some folders, a context, an account and a device.
  scenes.push({
    name: `agents-off-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-agents').click()
      await until(() => m.exists('agents-state'), Boolean)
    },
  })
  const agentsEngine = (mcp: FakeEngine['mcp']) => () => {
    const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true })
    engine.mcp = mcp
    Object.assign(engine.p2p, { enabled: true, id: 'self', peers: [{ id: 'dev-a', name: 'Studio Mac', connected: true, path: 'direct', version: '0.4.3', added: [], older: false, newer: false, accounts: [], files: 1204, sources: [{ id: 1, name: 'Pottery', files: 804, kept: 0 }, { id: 2, name: 'Invoices', files: 400, kept: 0 }] }] })
    return engine
  }
  const limited = { enabled: true, allowedSourceIds: [1], allowedContextIds: [2], allowedAccountIds: [6], allowedDevices: [{ id: 'dev-a', sourceIds: [1] }], saveTo: '/Users/sam/Inbox' }
  for (const [name, mcp, scroll] of [['on', { enabled: true }, false], ['limited', limited, false], ['limited-more', limited, true]] as const) {
    scenes.push({
      name: `agents-${name}-${appearance}`,
      appearance,
      view: 'sources',
      engine: agentsEngine(structuredClone(mcp) as FakeEngine['mcp']),
      run: async (m) => {
        await until(() => m.exists('source-1'), Boolean)
        await m.app.getByTestId('tab-agents').click()
        await until(() => m.exists('agents-copy-command'), Boolean)
        if (scroll) for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
      },
    })
  }
  // No longer shared, with copies left: a folder on two devices that are away and maybe on an older one, and an account.
  scenes.push({
    name: `shared-copies-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true }),
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.engine.peerJoin({ invite: 'trove2.fake-invite' })
      m.engine.p2p.peers.push({ ...m.engine.p2p.peers[0]!, id: 'dev-b', name: 'Laptop' }, { ...m.engine.p2p.peers[0]!, id: 'dev-c', name: 'Office PC' })
      await m.engine.setShared({ sourceIds: [1, 6], catalogAccountIds: [6] })
      m.engine.setConnected('Studio Mac', false)
      m.engine.setConnected('Laptop', false)
      await m.engine.setShared({ sourceIds: [6], catalogAccountIds: [] })
      m.engine.p2p.peers[2]!.copies = [{ id: 1, sure: false }]
      await m.app.getByTestId('tab-shared').click()
      await until(() => m.exists('share-copies-maybe-1'), Boolean)
    },
  })
  // What another device shares, its folders and then its accounts.
  scenes.push({
    name: `devices-others-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, remoteAccount: true }),
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      Object.assign(m.engine.p2p.peers[0]!, { files: 1204, sources: [{ id: 2, name: 'Pottery', files: 1204, kept: 0 }] })
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.text('device-Studio Mac').catch(() => ''), (s) => s.includes('Pottery'))
    },
  })
  // Two files on their way here: one is being copied, and one waits for its device.
  scenes.push({
    name: `copies-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, remoteAccount: true }),
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      Object.assign(m.engine.p2p, {
        transfers: [{ device: 'dev-a', itemId: 7, name: 'Kiln firing.mov', received: 310, size: 500 }],
        waiting: [{ device: 'dev-b', itemId: 8, name: 'Glaze recipes.pdf', dir: null, at: FIXED_NOW }],
      })
      m.engine.p2p.peers.push({ ...m.engine.p2p.peers[0]!, id: 'dev-b', name: 'Old Laptop', connected: false, path: null, accounts: [] })
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('copy-8'), Boolean)
      for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
      await sleep(100)
    },
  })
  // Settings with no folder yet.
  scenes.push({
    name: `folders-empty-${appearance}`,
    appearance,
    view: 'sources',
    engine: newInstall(),
    run: async (m) => {
      await until(() => m.exists('add-folder'), Boolean)
      await sleep(100)
    },
  })
  // A folder whose path does not fit beside its state, and one whose name does not.
  scenes.push({
    name: `folders-long-${appearance}`,
    appearance,
    view: 'sources',
    engine: newInstall(),
    run: async (m) => {
      await m.engine.addSource({ plugin: 'folder', fields: { folder: '/Users/sam/Documents/Clients/Riverside Community Trust/Correspondence and minutes/2024 to 2026/Archive' } })
      await m.engine.addSource({ plugin: 'folder', fields: { folder: '/Users/sam/Documents/Minutes of the quarterly meetings of the Riverside Community Trust and its two partner organisations' } })
      await until(() => m.exists('source-2'), Boolean)
    },
  })
  // The menu of an account whose sign-in was refused.
  scenes.push({
    name: `accounts-menu-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true }),
    run: async (m) => {
      await m.app.getByTestId('tab-accounts').click()
      await until(() => m.exists('more-7'), Boolean)
      await m.app.getByTestId('more-7').click()
      await until(() => m.exists('menu-mailboxes-7'), Boolean)
    },
  })
  // Sharing could not start: the card says why.
  scenes.push({
    name: `devices-error-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('devices-state'), Boolean)
      await m.app.getByTestId('devices-invite').click()
      await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac'))
      Object.assign(m.engine.p2p, { id: null, error: 'the device key is in the system keychain, which this build does not use' })
      await until(() => m.exists('devices-start-error'), Boolean)
    },
  })
  // Another device runs a newer Trove: this one says it is the one to update.
  scenes.push({
    name: `behind-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('devices-state'), Boolean)
      await m.app.getByTestId('devices-invite').click()
      await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac'))
      m.engine.p2p.peers = [{ id: 'dev-a', name: 'Studio Mac', connected: true, path: 'direct', version: '0.5.0', added: [], older: false, newer: true, accounts: [], files: 1204, sources: [{ id: 2, name: 'Pottery', files: 1204, kept: 0 }] }]
      await until(() => m.exists('device-Studio Mac'), Boolean)
      for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
      await sleep(400)
    },
  })
  // A device with the invite waits for a yes, and both show the digits.
  scenes.push({
    name: `asking-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('devices-state'), Boolean)
      await m.app.getByTestId('devices-invite').click()
      await until(() => m.text('devices-state'), (s) => s.startsWith('This Mac'))
      m.engine.p2p.asking = { id: 'dev-p', name: 'Mira’s Laptop', code: '482 915', expiresAt: 0 }
      await until(() => m.exists('devices-asking'), Boolean)
    },
  })
  scenes.push({
    name: `joining-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('devices-join'), Boolean)
      m.calls.clipboard = 'trove2.fake-invite'
      m.engine.joinWaits = true
      await m.app.getByTestId('devices-join').click()
      await until(() => m.text('devices-state'), (s) => s.startsWith('Waiting'))
    },
  })
  scenes.push({
    name: `recovery-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-devices').click()
      await until(() => m.exists('devices-state'), Boolean)
      await m.app.getByTestId('devices-invite').click()
      await until(() => m.exists('devices-recovery-make'), Boolean)
      // A code with the mix of letters and digits a real one has, so that its width shows.
      const make = m.engine.peerRecovery.bind(m.engine)
      m.engine.peerRecovery = async () => (await make(), { code: 'K7QXW-MZ2RT-9HVWE-3NPDA-6YCLB' })
      await m.app.getByTestId('devices-recovery-make').click()
      await until(() => m.exists('devices-recovery-confirm'), Boolean)
      await m.app.getByTestId('devices-recovery-confirm').click()
      await until(() => m.exists('devices-recovery-done'), Boolean)
    },
  })
  // The shared activity before there is any, which Show Activity in the Agents pane leads to.
  scenes.push({
    name: `given-none-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-shared').click()
      await until(() => m.exists('given-none'), Boolean)
    },
  })
  scenes.push({
    name: `given-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('source-1'), Boolean)
      await m.app.getByTestId('tab-shared').click()
      await until(() => m.exists('shared-state'), Boolean)
      m.engine.givenOut = [
        { at: FIXED_NOW - 240, via: 'mcp', who: 'claude-code', act: 'search', what: 'grant budget 2026', place: null, n: 8 },
        { at: FIXED_NOW - 3_900, via: 'device', who: 'Studio Mac', act: 'file', what: 'Kiln firing schedule.pdf', place: 'Pottery', n: 1 },
        { at: FIXED_NOW - 4_000, via: 'device', who: 'Studio Mac', act: 'text', what: 'Kiln firing schedule.pdf', place: 'Pottery', n: 1 },
        { at: FIXED_NOW - 90_000, via: 'device', who: 'Server', act: 'text', what: 'Annual report.docx', place: 'Documents', n: 212 },
      ]
      await until(() => m.exists('given-0'), Boolean)
      for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
    },
  })
  scenes.push({
    name: `left-out-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await until(() => m.exists('more-1'), Boolean)
      await m.app.getByTestId('more-1').click()
      await m.app.getByTestId('left-out-1').click()
      await until(() => m.exists('left-node_modules'), Boolean)
      m.calls.clipboard = 'Scratch/**'
      await m.app.getByTestId('own-add-1').click()
      await until(() => m.exists('own-remove-1-Scratch/**'), Boolean)
    },
  })
}

for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `accounts-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true }),
    run: async (m) => {
      await m.app.getByTestId('tab-accounts').click()
      await until(() => m.exists('more-6'), Boolean)
      await m.app.getByTestId('more-6').click()
      await m.app.getByTestId('menu-mailboxes-6').click()
      await until(() => m.exists('mailbox-6-INBOX'), Boolean)
    },
  })
  scenes.push({
    name: `accounts-empty-${appearance}`,
    appearance,
    view: 'sources',
    run: async (m) => {
      await m.app.getByTestId('tab-accounts').click()
      await until(() => m.exists('accounts-empty'), Boolean)
    },
  })
  // The card with what is typed in it, after a sign-in was refused.
  scenes.push({
    name: `accounts-add-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true }),
    run: async (m) => {
      await m.app.getByTestId('tab-accounts').click()
      await until(() => m.exists('source-6'), Boolean)
      // The kinds of account are asked for as the tab opens: until they are here the button does nothing.
      await until(async () => (await m.app.getByTestId('add-account').click(), m.exists('account-card')), Boolean)
      await chooseProvider(m, 'gmail')
      await m.app.getByTestId('account-field-user').fill('mira@example.org')
      await m.app.getByTestId('account-field-password').click()
      await m.key([...REFUSED_PASSWORD].join(' '))
      await m.key('enter')
      await until(() => m.exists('account-error'), Boolean)
    },
  })
}
// The providers to choose from, with one chosen and the arrow keys on another.
for (const appearance of ['dark', 'light'] as const) {
  scenes.push({
    name: `accounts-provider-${appearance}`,
    appearance,
    view: 'sources',
    engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } }),
    run: async (m) => {
      await m.app.getByTestId('tab-accounts').click()
      await until(async () => (await m.app.getByTestId('add-account').click(), m.exists('account-card')), Boolean)
      await chooseProvider(m, 'fastmail')
      await m.key('enter')
      await until(() => m.exists('account-preset-other'), Boolean)
      await m.key('down')
    },
  })
}
// The link of a preset with a site that is still to be replaced.
scenes.push({
  name: 'accounts-roundcube-light',
  appearance: 'light',
  view: 'sources',
  engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } }),
  run: async (m) => {
    await m.app.getByTestId('tab-accounts').click()
    await until(async () => (await m.app.getByTestId('add-account').click(), m.exists('account-card')), Boolean)
    await chooseProvider(m, 'roundcube')
    await until(() => m.text('account-detail-link'), (s) => s.startsWith('Replace'))
  },
})
scenes.push({
  name: 'accounts-remove-dark',
  appearance: 'dark',
  view: 'sources',
  engine: () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true }),
  run: async (m) => {
    await m.app.getByTestId('tab-accounts').click()
    await until(() => m.exists('more-6'), Boolean)
    await m.app.getByTestId('more-6').click()
    await m.app.getByTestId('remove-6').click()
    await until(() => m.exists('confirm-remove-6'), Boolean)
  },
})

// A message read in the panel: one with files and both ways out of it, and one longer than what is shown.
for (const appearance of ['dark', 'light'] as const) {
  const engine = () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true })
  scenes.push({
    name: `message-${appearance}`,
    appearance,
    engine,
    run: async (m) => {
      await typeAndSettle(m, 'quote borewell')
      await m.key('enter')
      await until(() => m.exists('attachment-1'), Boolean)
      await m.key('cmd-k')
      await until(() => m.exists('action-browser'), Boolean)
    },
  })
  scenes.push({
    name: `message-long-${appearance}`,
    appearance,
    engine,
    run: async (m) => {
      await typeAndSettle(m, 'diary borewell')
      await m.key('enter')
      await until(() => m.exists('message-text'), Boolean)
      await m.key('end')
    },
  })
  // A reply with web addresses in it, the first with the keys, and the message it quotes hidden and then shown.
  const reply = () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true, mail: [REPLY] })
  scenes.push({
    name: `message-links-${appearance}`,
    appearance,
    engine: reply,
    run: async (m) => {
      await typeAndSettle(m, 'handpump')
      await m.key('enter')
      await until(() => m.exists('message-quoted-toggle'), Boolean)
      await m.key('tab')
    },
  })
  scenes.push({
    name: `message-quoted-${appearance}`,
    appearance,
    engine: reply,
    run: async (m) => {
      await typeAndSettle(m, 'handpump')
      await m.key('enter')
      await until(() => m.exists('message-quoted-toggle'), Boolean)
      await m.key("cmd-'")
      await until(() => m.exists('message-quoted'), Boolean)
      // The text has grown: its new height is known a frame later.
      await sleep(100)
      await m.key('end')
    },
  })
  scenes.push({
    name: `message-quoted-actions-${appearance}`,
    appearance,
    engine: reply,
    run: async (m) => {
      await typeAndSettle(m, 'handpump')
      await m.key('enter')
      await until(() => m.exists('message-quoted-toggle'), Boolean)
      await m.key('cmd-k')
      await until(() => m.exists('action-quoted'), Boolean)
    },
  })
  // A message of an account another device shares, as a result and read from that device.
  const shared = () => new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, remoteAccount: true })
  scenes.push({ name: `message-remote-results-${appearance}`, appearance, engine: shared, run: (m) => typeAndSettle(m, 'glaze') })
  scenes.push({
    name: `message-remote-${appearance}`,
    appearance,
    engine: shared,
    run: async (m) => {
      await typeAndSettle(m, 'glaze')
      await m.key('enter')
      await until(() => m.exists('attachment-0'), Boolean)
    },
  })
  // The results with a file that came with a message selected, and what can be done with it.
  scenes.push({
    name: `message-results-${appearance}`,
    appearance,
    engine,
    run: async (m) => {
      await typeAndSettle(m, 'comparison borewell')
      await m.input.press('down')
      await m.input.press('cmd-k')
      await until(() => m.exists('action-copy'), Boolean)
    },
  })
}

// A message whose device is away, listed here by its subject and sender: as a result, and opened.
for (const appearance of ['dark', 'light'] as const) {
  const engine = () => {
    const away = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, remoteAccount: true })
    away.remoteLeaves()
    return away
  }
  scenes.push({ name: `message-away-results-${appearance}`, appearance, engine, run: (m) => typeAndSettle(m, 'glaze') })
  scenes.push({
    name: `message-away-${appearance}`,
    appearance,
    engine,
    run: async (m) => {
      await typeAndSettle(m, 'glaze')
      await m.key('enter')
      await until(() => m.exists('message-error'), Boolean)
    },
  })
}

scenes.push({
  name: 'unreachable-dark',
  appearance: 'dark',
  run: async (m) => {
    await until(() => m.text('status'), (s) => s.includes('Trying again'))
  },
})

// On a Mac the pictures show the system's icons, as the app does there; elsewhere, the glyphs it shows elsewhere.
const helper = path.join(import.meta.dir, '..', '..', '..', 'native', 'bin', 'trove-hotkey-helper')
const iconDir = path.join(tmpdir(), 'trove-icons')
const iconOf =
  process.platform === 'darwin' && existsSync(helper)
    ? async (ext: string) => {
        mkdirSync(iconDir, { recursive: true })
        return (await Bun.$`${helper} --icons ${iconDir} ${/^[a-z0-9]{1,12}$/.test(ext) ? ext : ''}`.text()).trim() || null
      }
    : undefined

const only = process.argv[2]
for (const scene of scenes) {
  if (only && !scene.name.includes(only)) continue
  const m = await mount({
    appearance: scene.appearance,
    view: scene.view,
    setup: scene.setup && USUAL,
    started: scene.started,
    folder: scene.folder,
    iconOf,
    engine: scene.engine?.() ?? new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 } }),
    connect: scene.name.startsWith('unreachable') ? () => Promise.reject(new Error('not wired')) : undefined,
  })
  await scene.run(m)
  await sleep(320)
  const file = path.join(out, `${scene.name}.png`)
  await m.app.screenshot({ path: file })
  console.log('wrote', file)
  await m.close()
}
process.exit(0)
