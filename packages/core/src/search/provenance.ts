// Where a file of this device is: its source, its volume and, while the volume is mounted, its path.
import { join } from 'node:path'
import type { TroveStore } from '../db/store.ts'
import type { Item, Provenance } from '../types.ts'

export function provenanceOf(store: TroveStore, item: Item): Provenance {
  const source = store.getSource(item.sourceId)!
  const volume = store.getVolume(source.volumeUuid)!
  const online = volume.online && volume.mountPoint !== null
  const slash = item.path.lastIndexOf('/')
  return {
    sourceId: source.id,
    sourceName: source.name,
    volumeUuid: volume.uuid,
    volumeName: volume.name,
    online,
    folder: slash < 0 ? '' : item.path.slice(0, slash),
    absolutePath: online ? join(volume.mountPoint!, source.root, item.path) : null,
  }
}
