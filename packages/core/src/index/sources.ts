// Adding a source that is in a folder: volume detection, volume-relative roots and overlap checks.
import { realpathSync, statSync } from 'node:fs'
import { basename, relative, sep } from 'node:path'
import { helperVolumes, type VolumeService } from '../fs/volumes.ts'
import { FOLDER_PLUGIN } from '../source/folder.ts'
import type { Config } from '../source/plugin.ts'
import type { FolderSource, Store } from '../types.ts'

export interface AddFolderOptions {
  name?: string
  /** The plugin that reads the folder, `folder` unless given, and what its other fields were filled in with. */
  plugin?: string
  settings?: Config
  /** Default: the native volume-helper. */
  volumes?: VolumeService
}

/** Whether volume-relative root `inner` is `outer` or lies below it. '' is the volume root. */
function within(inner: string, outer: string): boolean {
  return outer === '' || inner === outer || inner.startsWith(outer + '/')
}

export async function addFolderSource(store: Store, absolutePath: string, opts: AddFolderOptions = {}): Promise<FolderSource> {
  const path = realpathSync(absolutePath)
  if (!statSync(path).isDirectory()) throw new Error(`not a folder: ${absolutePath}`)
  const volume = await (opts.volumes ?? helperVolumes()).info(path)
  // Paths inside a volume are written with forward slashes everywhere, Windows included.
  const root = relative(volume.mountPoint, path).split(sep).join('/')
  if (root.startsWith('..')) throw new Error(`${path} is not under its volume mount point ${volume.mountPoint}`)

  for (const s of store.listSources()) {
    if (s.volumeUuid !== volume.uuid) continue
    if (within(root, s.root)) throw new Error(`${path} is already inside the source "${s.name}"`)
    if (within(s.root, root)) throw new Error(`${path} contains the existing source "${s.name}"; remove that source first`)
  }

  store.upsertVolume({ ...volume, online: true })
  const added = store.addSource({
    plugin: opts.plugin ?? FOLDER_PLUGIN,
    name: opts.name ?? (basename(path) || volume.name),
    volumeUuid: volume.uuid,
    root,
    enabled: true,
    config: { settings: opts.settings ?? { exclude: [], includeCode: false, readAnyway: [] }, collections: {} },
  })
  return added as FolderSource
}
