// The device group: which devices may ask this one for anything. There is no server, so the list is a set of signed
// records that every member keeps and exchanges whenever two of them connect:
//   add      a member vouches for a new device
//   removal  a member (or the device itself, leaving) takes a device out, for good: a device that rejoins does so
//            under a new key
//   info     a device's own name and addresses, newest wins
// The group's id is the key of the device that created it, and every add leads back to it. Records are only ever
// added, so two copies merge to the same list in any order.
//
// A removed device could keep signing adds as if from before its removal. So a removal names the devices its signer
// knew of at the time: what the removed device signed counts only for those, and the signer vouches for them.
// Without a recovery code, any device that was ever a member can remove others. A stolen device can so break the
// group up, but gains no access by it. Two devices that remove each other both end up out, and that is deliberate:
// with no server and no owner's secret, nothing tells the stolen one from the honest one. Any rule that kept one of
// them (the first heard, the older member) would in some order of events keep the stolen one.
//
// The recovery code is that owner's secret. The founder turns it on once: a key made from the code, which no device
// stores. From then on a device can still leave, but only a removal signed with that key takes another device out,
// so a stolen device removes nobody. Each device keeps the first recovery key it is given and takes no other, so a
// stolen founder cannot replace it.

export interface Add {
  id: string
  by: string
  sig: string
}

export interface Removal {
  id: string
  by: string
  /** Members the signer knew of. Adds signed by `id` stay valid for these only. */
  known: string[]
  sig: string
}

export interface Info {
  id: string
  name: string
  /** iroh address ticket, used when discovery by id is unavailable. */
  ticket: string
  /** Fixed `ip:port` addresses the device says it can always be reached on, such as a tailnet address. */
  addrs: string[]
  /** Unix milliseconds. */
  at: number
  sig: string
}

export interface Recovery {
  /** The public key made from the recovery code. Removals of other devices must be signed with it. */
  key: string
  /** The devices already removed when the code was turned on: their removals stand as they were. */
  removed: string[]
  /** By the founder. */
  sig: string
}

export interface Group {
  /** The founder's device id. */
  id: string
  adds: Add[]
  removals: Removal[]
  infos: Info[]
  recovery?: Recovery
}

export interface Signer {
  id: string
  sign(message: string): string
  verify(id: string, message: string, sig: string): boolean
}

/** More than a household of devices is not a group this is built for; the cap bounds what a member can make others store. */
const MAX_RECORDS = 200
const MAX_NAME = 100

const message = (kind: string, group: string, fields: unknown[]) => `trove-group/1\n${kind}\n${JSON.stringify([group, ...fields])}`
const addMessage = (group: string, a: Omit<Add, 'sig'>) => message('add', group, [a.id, a.by])
const removalMessage = (group: string, r: Omit<Removal, 'sig'>) => message('removal', group, [r.id, r.by, r.known])
const recoveryMessage = (group: string, r: Omit<Recovery, 'sig'>) => message('recovery', group, [r.key, r.removed])
// An info is not tied to a group: it says where a device is, not what it may do.
const infoMessage = (i: Omit<Info, 'sig'>) => message('info', '', [i.id, i.name, i.ticket, i.addrs, i.at])

/**
 * A device's name as it may be shown or logged. The name is the device's own word: control characters, which
 * would start a line of their own in the log, and the marks that turn text around are taken out.
 */
export const cleanName = (name: string): string =>
  name
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '')
    .trim()
    .slice(0, MAX_NAME) || 'Unnamed device'

export function createGroup(signer: Signer): Group {
  return { id: signer.id, adds: [], removals: [], infos: [] }
}

export function signInfo(signer: Signer, info: { name: string; ticket: string; addrs: string[] }, at = Date.now()): Info {
  const body = { id: signer.id, name: info.name.slice(0, MAX_NAME), ticket: info.ticket, addrs: info.addrs, at }
  return { ...body, sig: signer.sign(infoMessage(body)) }
}

export function signAdd(signer: Signer, group: Group, id: string): Add {
  const body = { id, by: signer.id }
  return { ...body, sig: signer.sign(addMessage(group.id, body)) }
}

/** `without` are devices going out with `id`: the signer does not vouch for them. */
export function signRemoval(signer: Signer, group: Group, id: string, without: string[] = []): Removal {
  const body = { id, by: signer.id, known: members(group).filter((m) => m !== id && !without.includes(m)) }
  return { ...body, sig: signer.sign(removalMessage(group.id, body)) }
}

/**
 * The members that are in the group only on the word of `id`: those it added, and those they added in turn. A
 * device that was stolen may have let these in, so whoever removes it is asked about them. `self` is the device
 * that asks: what it let in itself, its user approved.
 */
export function addedBy(group: Group, id: string, self?: string): string[] {
  const now = members(group)
  const out = new Set([id])
  for (let grew = true; grew; ) {
    grew = false
    for (const m of now) {
      const by = group.adds.filter((a) => a.id === m).map((a) => a.by)
      if (out.has(m) || m === group.id || m === self || !by.length || !by.every((b) => out.has(b))) continue
      out.add(m)
      grew = true
    }
  }
  out.delete(id)
  return [...out]
}

/** The member that let `id` in, if a record says so. */
export const adderOf = (group: Group, id: string): string | null => group.adds.find((a) => a.id === id)?.by ?? null

/** Turns the recovery code on. `signer` must be the founder; `key` is the public key made from the code. */
export function signRecovery(signer: Signer, group: Group, key: string): Recovery {
  const body = { key, removed: [...standing(group).gone].sort() }
  return { ...body, sig: signer.sign(recoveryMessage(group.id, body)) }
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

/** An info as received from another device, or null if it is malformed or not signed by the device it names. */
export function checkInfo(raw: unknown, signer: Signer): Info | null {
  const i = raw as Info | null
  if (typeof i !== 'object' || i === null || typeof i.id !== 'string' || typeof i.name !== 'string' || typeof i.ticket !== 'string') return null
  if (!isStrings(i.addrs) || i.addrs.length > 8 || typeof i.at !== 'number' || typeof i.sig !== 'string' || i.name.length > MAX_NAME || i.ticket.length > 2000) return null
  const info = { id: i.id, name: i.name, ticket: i.ticket, addrs: i.addrs, at: i.at }
  return signer.verify(i.id, infoMessage(info), i.sig) ? { ...info, sig: i.sig } : null
}

/**
 * `mine` with every valid record of `theirs` added. `theirs` comes from another device: records that are malformed
 * or carry a bad signature are left out, and one for another group is an error.
 */
export function merge(mine: Group, theirs: unknown, signer: Signer): Group {
  const t = theirs as Group | null
  if (typeof t !== 'object' || t === null || t.id !== mine.id) throw new Error('that is a different device group')
  if (!Array.isArray(t.adds) || !Array.isArray(t.removals) || !Array.isArray(t.infos)) throw new Error('malformed device group')
  if (t.adds.length + t.removals.length + t.infos.length > MAX_RECORDS * 3) throw new Error('device group is too large')

  const adds = new Map(mine.adds.map((a) => [`${a.id} ${a.by}`, a]))
  for (const a of t.adds as Add[]) {
    if (typeof a?.id !== 'string' || typeof a.by !== 'string' || typeof a.sig !== 'string' || adds.has(`${a.id} ${a.by}`)) continue
    const body = { id: a.id, by: a.by }
    if (signer.verify(a.by, addMessage(mine.id, body), a.sig)) adds.set(`${a.id} ${a.by}`, { ...body, sig: a.sig })
  }
  const removals = new Map(mine.removals.map((r) => [`${r.id} ${r.by}`, r]))
  for (const r of t.removals as Removal[]) {
    if (typeof r?.id !== 'string' || typeof r.by !== 'string' || typeof r.sig !== 'string' || !isStrings(r.known) || removals.has(`${r.id} ${r.by}`)) continue
    const body = { id: r.id, by: r.by, known: r.known }
    if (signer.verify(r.by, removalMessage(mine.id, body), r.sig)) removals.set(`${r.id} ${r.by}`, { ...body, sig: r.sig })
  }
  const infos = new Map(mine.infos.map((i) => [i.id, i]))
  for (const raw of t.infos) {
    const i = checkInfo(raw, signer)
    if (i && i.at > (infos.get(i.id)?.at ?? -1)) infos.set(i.id, i)
  }
  if (adds.size > MAX_RECORDS || removals.size > MAX_RECORDS) throw new Error('device group is too large')

  const merged: Group = { id: mine.id, adds: [...adds.values()], removals: [...removals.values()], infos: [] }
  // The first recovery key this device was given stays: nothing a member sends later replaces it.
  const r = t.recovery as Recovery | undefined
  if (mine.recovery) merged.recovery = mine.recovery
  else if (typeof r === 'object' && r !== null && typeof r.key === 'string' && typeof r.sig === 'string' && isStrings(r.removed) && r.removed.length <= MAX_RECORDS) {
    const body = { key: r.key, removed: r.removed }
    if (signer.verify(mine.id, recoveryMessage(mine.id, body), r.sig)) merged.recovery = { ...body, sig: r.sig }
  }
  // Only the devices the group has heard of keep an info, so nobody can fill it with strangers'.
  const heard = new Set([mine.id, ...merged.adds.map((a) => a.id)])
  merged.infos = [...infos.values()].filter((i) => heard.has(i.id))
  // A fixed order, so two devices holding the same records hold the same text.
  const by = <T>(key: (x: T) => string) => (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
  merged.adds.sort(by((a) => `${a.id} ${a.by}`))
  merged.removals.sort(by((r) => `${r.id} ${r.by}`))
  merged.infos.sort(by((i) => i.id))
  return merged
}

/** Follows adds out from the founder, and from the recovery key, which vouches as a member does. `counts` decides which adds are followed. */
function reach(group: Group, adds: Array<Omit<Add, 'sig'>>, counts: (add: Omit<Add, 'sig'>) => boolean): Set<string> {
  const reached = new Set([group.id, ...(group.recovery ? [group.recovery.key] : [])])
  for (let grew = true; grew; ) {
    grew = false
    for (const a of adds) {
      if (reached.has(a.by) && !reached.has(a.id) && counts(a)) {
        reached.add(a.id)
        grew = true
      }
    }
  }
  return reached
}

function standing(group: Group): { current: string[]; gone: Set<string> } {
  // Whoever was ever let in may remove. Removals are judged against this list, not the current one, so the answer
  // does not depend on the order records arrived in.
  const ever = reach(group, group.adds, () => true)
  // With a recovery code a member's word takes nobody else out: a device leaves by itself, the code removes any, and
  // what was removed before the code was turned on stays removed.
  const rec = group.recovery
  const removals = group.removals.filter((r) => ever.has(r.by) && (!rec || r.by === r.id || r.by === rec.key || rec.removed.includes(r.id)))
  const gone = new Set(removals.map((r) => r.id))
  // What a removed device signed stays valid for the devices its removers knew of. Its own word on that (it left)
  // stands only if nobody else removed it.
  const known = new Map<string, Set<string>>()
  for (const id of gone) {
    const about = removals.filter((r) => r.id === id)
    const others = about.filter((r) => r.by !== id)
    known.set(id, new Set((others.length ? others : about).flatMap((r) => r.known)))
  }
  // A removal also vouches for the devices its signer knew of, as an add would. Without that, a device would drop
  // out when the one that invited it was removed and the one that vouched for that left.
  const adds = [...group.adds, ...removals.flatMap((r) => r.known.map((id) => ({ id, by: r.by })))]
  const current = reach(group, adds, (a) => !gone.has(a.by) || known.get(a.by)!.has(a.id))
  return { current: [...current].filter((id) => !gone.has(id) && id !== rec?.key), gone }
}

/** Ids of the current members, the founder first if still one. */
export function members(group: Group): string[] {
  return standing(group).current
}

export function isRemoved(group: Group, id: string): boolean {
  return standing(group).gone.has(id)
}
