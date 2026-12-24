// Which of this device's sources each other device holds copies of, so that the user is told when one that was
// unshared is still somewhere. It is another machine's word, or a guess from what was sent, and decides nothing else.
import type { TroveStore } from '../db/store.ts'

/** Kept in the index beside the sources it names: an index made anew has other sources. */
const META_HOLDINGS = 'peer_holdings'
const MAX_REPORTED = 10_000

interface Holding {
  /** What the device last said it holds. Absent for one that never said, as on a release from before this. */
  held?: number[]
  /** What it was sent and has not reported on since. */
  sent: number[]
}

const ids = (raw: unknown): number[] => (Array.isArray(raw) ? raw.slice(0, MAX_REPORTED).filter((id): id is number => Number.isSafeInteger(id) && id > 0) : [])

export function createHoldings(store: Pick<TroveStore, 'getMeta' | 'setMeta'>, first: () => { devices: string[]; sourceIds: number[] }) {
  const all = new Map<string, Holding>()
  const save = () => store.setMeta(META_HOLDINGS, JSON.stringify(Object.fromEntries(all)))
  const stored = store.getMeta(META_HOLDINGS)
  if (stored === null) {
    // Nothing was written down before this release: every member may have what is listed for them now.
    const { devices, sourceIds } = first()
    for (const device of devices) all.set(device, { sent: sourceIds })
    save()
  } else {
    for (const [device, h] of Object.entries(JSON.parse(stored) as Record<string, Holding>)) all.set(device, h)
  }
  return {
    /** The device is being given the catalog of these sources. */
    sent(device: string, sourceIds: number[]): void {
      const h = all.get(device) ?? { sent: [] }
      const more = sourceIds.filter((id) => !h.sent.includes(id) && !h.held?.includes(id))
      if (!more.length) return
      all.set(device, { ...h, sent: [...h.sent, ...more] })
      save()
    },
    /** The device says what it holds now. Only sources it was once given count. */
    reported(device: string, raw: unknown): void {
      const h = all.get(device) ?? { sent: [] }
      const said = new Set(ids(raw))
      const held = [...new Set([...(h.held ?? []), ...h.sent])].filter((id) => said.has(id))
      if (h.held && !h.sent.length && h.held.length === held.length) return
      all.set(device, { held, sent: [] })
      save()
    },
    /** What the device holds, or may hold, of `sourceIds`. */
    of(device: string, sourceIds: number[]): Array<{ id: number; sure: boolean }> {
      const h = all.get(device)
      if (!h) return []
      return sourceIds.filter((id) => h.held?.includes(id) || h.sent.includes(id)).map((id) => ({ id, sure: h.held?.includes(id) === true }))
    },
    /** Forgets the devices that are no longer in the group. */
    keep(devices: string[]): void {
      const gone = [...all.keys()].filter((d) => !devices.includes(d))
      if (!gone.length) return
      for (const d of gone) all.delete(d)
      save()
    },
  }
}
