import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addFolderSource } from './sources.ts'
import { FakeStore } from '../testing/fake-store.ts'
import { FakeVolumes, fakeVolume } from '../testing/fakes.ts'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'trove-src-')))
afterAll(() => rmSync(base, { recursive: true, force: true }))
for (const d of ['vol/docs/work', 'vol/docs/home', 'vol/photos', 'other/docs']) mkdirSync(join(base, d), { recursive: true })

function setup() {
  const store = new FakeStore()
  const volumes = new FakeVolumes([fakeVolume('VOL-A', join(base, 'vol')), fakeVolume('VOL-B', join(base, 'other'))])
  return { store, volumes }
}

describe('addFolderSource', () => {
  test('stores the volume and a root relative to the mount point', async () => {
    const { store, volumes } = setup()
    const s = await addFolderSource(store, join(base, 'vol/docs/work'), { volumes, settings: { includeCode: true } })
    expect(s).toMatchObject({ plugin: 'folder', name: 'work', volumeUuid: 'VOL-A', root: 'docs/work', enabled: true })
    expect(s.config).toEqual({ settings: { includeCode: true }, collections: {} })
    expect(store.getVolume('VOL-A')).toMatchObject({ online: true, mountPoint: join(base, 'vol') })
    const root = await addFolderSource(store, join(base, 'other'), { volumes, name: 'Other drive' })
    expect(root).toMatchObject({ root: '', name: 'Other drive', volumeUuid: 'VOL-B' })
  })

  test('rejects a folder inside an existing source', async () => {
    const { store, volumes } = setup()
    await addFolderSource(store, join(base, 'vol/docs'), { volumes })
    await expect(addFolderSource(store, join(base, 'vol/docs/work'), { volumes })).rejects.toThrow(/already inside the source "docs"/)
    await expect(addFolderSource(store, join(base, 'vol/docs'), { volumes })).rejects.toThrow(/already inside/)
  })

  test('rejects a folder that contains an existing source', async () => {
    const { store, volumes } = setup()
    await addFolderSource(store, join(base, 'vol/docs/home'), { volumes })
    await expect(addFolderSource(store, join(base, 'vol/docs'), { volumes })).rejects.toThrow(/contains the existing source "home"/)
    await expect(addFolderSource(store, join(base, 'vol'), { volumes })).rejects.toThrow(/contains/)
  })

  test('siblings and other volumes do not overlap; the check works while offline', async () => {
    const { store, volumes } = setup()
    await addFolderSource(store, join(base, 'vol/docs/work'), { volumes })
    store.setVolumeMount('VOL-A', null)
    await addFolderSource(store, join(base, 'vol/docs/home'), { volumes })
    await addFolderSource(store, join(base, 'vol/photos'), { volumes })
    await addFolderSource(store, join(base, 'other/docs'), { volumes })
    expect(store.listSources().length).toBe(4)
    // A prefix that is not a path boundary is not containment.
    mkdirSync(join(base, 'vol/docs/work2'), { recursive: true })
    await addFolderSource(store, join(base, 'vol/docs/work2'), { volumes })
  })

  test('rejects files and missing paths', async () => {
    const { store, volumes } = setup()
    writeFileSync(join(base, 'vol/notes.txt'), 'x')
    await expect(addFolderSource(store, join(base, 'vol/notes.txt'), { volumes })).rejects.toThrow(/not a folder/)
    await expect(addFolderSource(store, join(base, 'nope'), { volumes })).rejects.toThrow(/ENOENT/)
    expect(store.listSources()).toEqual([])
  })
})
