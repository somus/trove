// Where a file of this device is: its source, its volume and, while the volume is mounted, its path.
import { join } from 'node:path'
import type { TroveStore } from '../db/store.ts'
import type { Item, Provenance } from '../types.ts'

export function provenanceOf(store: TroveStore, item: Item): Provenance {
  const source = store.getSource(item.sourceId)!
  const slash = item.path.lastIndexOf('/')
  const folder = slash < 0 ? '' : item.path.slice(0, slash)
  // An account's item is on no volume and has no path to open.
  if (source.volumeUuid === null) {
    return { sourceId: source.id, sourceName: source.name, volumeUuid: '', volumeName: '', online: store.syncState(source.id).error === null, folder, absolutePath: null, account: true }
  }
  const volume = store.getVolume(source.volumeUuid)!
  const online = volume.online && volume.mountPoint !== null
  return {
    sourceId: source.id,
    sourceName: source.name,
    volumeUuid: volume.uuid,
    volumeName: volume.name,
    online,
    folder,
    absolutePath: online ? join(volume.mountPoint!, source.root, item.path) : null,
  }
}
