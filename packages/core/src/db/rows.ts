// Rows of the volumes, sources and items tables, and what the store hands out for them.
import type { Item, ItemKind, ItemState, Source, SourceConfig, SourceKind, Volume } from '../types.ts'

export type VolumeRow = {
  uuid: string
  name: string
  mount_point: string | null
  is_external: number
  is_removable: number
  fs_type: string
  online: number
  last_seen_at: number
}
export type SourceRow = {
  id: number
  kind: string
  name: string
  volume_uuid: string
  root: string
  enabled: number
  config: string
  created_at: number
}
export type ItemRow = {
  id: number
  source_id: number
  kind: string
  path: string
  title: string
  ext: string
  size: number
  mtime: number
  birthtime: number | null
  inode: number | null
  content_hash: Uint8Array | null
  state: string
  error: string | null
  indexed_at: number | null
}

export const toVolume = (r: VolumeRow): Volume => ({
  uuid: r.uuid,
  name: r.name,
  mountPoint: r.mount_point,
  isExternal: r.is_external === 1,
  isRemovable: r.is_removable === 1,
  fsType: r.fs_type,
  online: r.online === 1,
  lastSeenAt: r.last_seen_at,
})

export const toSource = (r: SourceRow): Source => ({
  id: r.id,
  kind: r.kind as SourceKind,
  name: r.name,
  volumeUuid: r.volume_uuid,
  root: r.root,
  enabled: r.enabled === 1,
  config: JSON.parse(r.config) as SourceConfig,
  createdAt: r.created_at,
})

export const toItem = (r: ItemRow): Item => ({
  id: r.id,
  sourceId: r.source_id,
  kind: r.kind as ItemKind,
  path: r.path,
  title: r.title,
  ext: r.ext,
  size: r.size,
  mtime: r.mtime,
  birthtime: r.birthtime,
  inode: r.inode,
  contentHash: r.content_hash,
  state: r.state as ItemState,
  error: r.error,
  indexedAt: r.indexed_at,
})
