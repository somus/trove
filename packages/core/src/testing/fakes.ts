// Test doubles for the indexer: a deterministic embedder and a scripted volume service.
import { sep } from 'node:path'
import { EMBEDDING_DIM, type EmbedDocumentInput, type Embedder } from '../types.ts'
import { EmbedderUnavailableError } from '../embed/embedder.ts'
import type { MountedVolume, VolumeEvent, VolumeService } from '../fs/volumes.ts'

/** Unit vector derived from the text, so equal texts give equal vectors. */
function vectorFor(text: string): Float32Array {
  const v = new Float32Array(EMBEDDING_DIM)
  let h = Bun.hash.wyhash(text, 0n)
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    h = (h * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn
    v[i] = Number(h >> 40n) / 2 ** 24 - 0.5
  }
  let s = 0
  for (const x of v) s += x * x
  const k = 1 / Math.sqrt(s)
  for (let i = 0; i < v.length; i++) v[i]! *= k
  return v
}

export class FakeEmbedder implements Embedder {
  readonly modelId = 'fake'
  calls: EmbedDocumentInput[][] = []
  /** Throw for inputs whose text matches. */
  failOn: RegExp | null = null
  delayMs = 0
  /** While set, every call fails as if the server could not be reached. */
  unavailable: string | null = null
  /** Set by a test whose model reads pictures. */
  embedPictures?: (images: Uint8Array[]) => Promise<Float32Array[]>
  /** Set by a test whose model hears sound. */
  embedSounds?: (wavs: Uint8Array[]) => Promise<Float32Array[]>

  async embedDocuments(inputs: EmbedDocumentInput[]): Promise<Float32Array[]> {
    if (this.unavailable) throw new EmbedderUnavailableError(this.unavailable)
    this.calls.push(inputs)
    if (this.delayMs) await Bun.sleep(this.delayMs)
    if (this.failOn && inputs.some((i) => this.failOn!.test(i.text))) throw new Error('fake embedder failure')
    return inputs.map((i) => vectorFor(i.text))
  }
  async embedQuery(text: string): Promise<Float32Array> {
    return vectorFor(text)
  }
  async stop() {}

  get chunksEmbedded(): number {
    return this.calls.reduce((n, c) => n + c.length, 0)
  }
}

/** Volumes keyed by mount point; `emit` plays a mount event to the watcher. */
export class FakeVolumes implements VolumeService {
  mounted: MountedVolume[] = []
  private listener: ((e: VolumeEvent) => void) | null = null

  constructor(volumes: MountedVolume[] = []) {
    this.mounted = volumes
  }

  async info(path: string): Promise<MountedVolume> {
    const v = [...this.mounted]
      .sort((a, b) => b.mountPoint.length - a.mountPoint.length)
      .find((m) => path === m.mountPoint || path.startsWith(m.mountPoint.endsWith(sep) ? m.mountPoint : m.mountPoint + sep))
    if (!v) throw new Error(`no volume for ${path}`)
    return v
  }
  async listMounted() {
    return this.mounted
  }
  watch(onEvent: (e: VolumeEvent) => void) {
    this.listener = onEvent
    return { stop: () => (this.listener = null) }
  }
  emit(e: VolumeEvent) {
    if (e.type === 'mount') this.mounted.push(e.volume)
    else if (e.type === 'rename') this.mounted = [...this.mounted.filter((m) => m.uuid !== e.volume.uuid), e.volume]
    else if (e.type === 'unmount') this.mounted = this.mounted.filter((m) => m.mountPoint !== e.mountPoint)
    this.listener?.(e)
  }
}

export function fakeVolume(uuid: string, mountPoint: string): MountedVolume {
  return { uuid, name: uuid, mountPoint, isExternal: false, isRemovable: false, fsType: 'apfs' }
}
