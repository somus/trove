import { expect, test } from 'bun:test'
import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { type Group, type Signer, addedBy, checkInfo, cleanName, createGroup, isRemoved, members, merge, signAdd, signInfo, signRecovery, signRemoval } from './group.ts'

/** A device: its id is its public key. */
function device(): Signer {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const id = publicKey.export({ type: 'spki', format: 'der' }).toString('hex')
  return {
    id,
    sign: (message) => sign(null, Buffer.from(message), privateKey).toString('hex'),
    verify(who, message, sig) {
      try {
        return verify(null, Buffer.from(message), createPublicKey({ key: Buffer.from(who, 'hex'), type: 'spki', format: 'der' }), Buffer.from(sig, 'hex'))
      } catch {
        return false
      }
    },
  }
}

const with_ = (group: Group, part: Partial<Group>, as: Signer) => merge(group, { id: group.id, adds: [], removals: [], infos: [], ...part }, as)
const add = (group: Group, by: Signer, who: Signer) => with_(group, { adds: [signAdd(by, group, who.id)] }, by)
const remove = (group: Group, by: Signer, who: Signer) => with_(group, { removals: [signRemoval(by, group, who.id)] }, by)

test('any member can add, and the list is the same whichever way it is merged', () => {
  const [a, b, c, d] = [device(), device(), device(), device()]
  const base = add(createGroup(a), a, b)
  const viaA = add(base, a, c)
  const viaB = add(base, b, d)
  expect(members(merge(viaA, viaB, a)).sort()).toEqual([a.id, b.id, c.id, d.id].sort())
  expect(merge(viaA, viaB, a)).toEqual(merge(viaB, viaA, d))
})

test('the devices a removed one let in stay unless they are taken out with it', () => {
  const [a, b, c, d, e] = [device(), device(), device(), device(), device()]
  // b let in c, c let in d; e came in through a.
  const group = add(add(add(add(createGroup(a), a, b), b, c), c, d), a, e)
  expect(addedBy(group, b.id).sort()).toEqual([c.id, d.id].sort())
  expect(addedBy(group, a.id).sort()).toEqual([b.id, c.id, d.id, e.id].sort())
  expect(addedBy(group, e.id)).toEqual([])
  // What the asking device let in itself is not the removed one's: c approved d.
  expect(addedBy(group, b.id, c.id)).toEqual([])
  // Removed alone, b leaves the ones it let in where they are.
  expect(members(remove(group, a, b)).sort()).toEqual([a.id, c.id, d.id, e.id].sort())
  // Removed with them, none is vouched for by the removal of another.
  const out = [b.id, c.id, d.id]
  const without = with_(group, { removals: out.map((id) => signRemoval(a, group, id, out)) }, a)
  expect(members(without).sort()).toEqual([a.id, e.id].sort())
  // What b signs afterwards lets nobody in.
  const late = device()
  expect(members(with_(without, { adds: [signAdd(b, without, late.id)] }, a)).sort()).toEqual([a.id, e.id].sort())
})

test('a name is shown without what would break a line or turn the text around', () => {
  expect(cleanName('Studio Mac')).toBe('Studio Mac')
  expect(cleanName('Lap\u202etop\n2026-01-01 p2p: forged')).toBe('Laptop2026-01-01 p2p: forged')
  expect(cleanName(' \u200b\t ')).toBe('Unnamed device')
  expect(cleanName('x'.repeat(300)).length).toBe(100)
})

test('a device nobody in the group added is not a member', () => {
  const [a, b, stranger, friend] = [device(), device(), device(), device()]
  const group = add(createGroup(a), a, b)
  // Signed by a device outside the group, and a signature that is not the signer's.
  const forged = with_(group, { adds: [signAdd(stranger, group, friend.id), { ...signAdd(stranger, group, friend.id), by: a.id }] }, a)
  expect(members(forged).sort()).toEqual([a.id, b.id].sort())
  expect(forged.adds).toHaveLength(2)
  // An add made for another group does not carry over.
  const other = createGroup(stranger)
  expect(() => merge(group, add(other, stranger, friend), a)).toThrow(/different device group/)
})

test('a removed device is out for good, and what it signs afterwards does not count', () => {
  const [a, b, c, late] = [device(), device(), device(), device()]
  let group = add(add(createGroup(a), a, b), b, c)
  const before = group
  group = remove(group, a, b)
  expect(members(group).sort()).toEqual([a.id, c.id].sort())
  expect(isRemoved(group, b.id)).toBe(true)
  // B adds a device after its removal, working from the copy it had before, and adds itself back.
  const sneaky = with_(before, { adds: [signAdd(b, before, late.id), signAdd(b, before, b.id)] }, b)
  expect(members(merge(group, sneaky, a)).sort()).toEqual([a.id, c.id].sort())
  // Nobody can add it back either: it would join again under a new key.
  expect(members(add(group, a, b)).sort()).toEqual([a.id, c.id].sort())
})

test('the group goes on when the devices that let others in are gone', () => {
  const [a, b, c, d, late] = [device(), device(), device(), device(), device()]
  // A founded it and added B, B added C. C removes B, then A leaves: C's way in was through both.
  let group = add(add(createGroup(a), a, b), b, c)
  group = add(remove(group, c, b), a, d)
  const before = group
  group = remove(group, a, a)
  expect(members(group).sort()).toEqual([c.id, d.id].sort())
  expect(members(add(group, d, late)).sort()).toEqual([c.id, d.id, late.id].sort())
  // A removed device cannot use "I left" to bring a device in: its own word stands only if nobody removed it.
  const sneaky = with_(before, { adds: [signAdd(b, before, late.id)], removals: [{ ...signRemoval(b, before, b.id), known: [late.id] }].map((r) => ({ ...r, sig: b.sign(`trove-group/1\nremoval\n${JSON.stringify([before.id, r.id, r.by, r.known])}`) })) }, b)
  expect(sneaky.removals).toHaveLength(2)
  expect(members(merge(group, sneaky, c)).sort()).toEqual([c.id, d.id].sort())
})

test('two devices that remove each other are both out, whichever is heard first', () => {
  const [a, b, stolen, away] = [device(), device(), device(), device()]
  const all = add(add(add(createGroup(a), a, b), a, stolen), a, away)
  const honest = remove(all, a, stolen)
  const hostile = remove(remove(all, stolen, a), stolen, b)
  // The stolen device never stays a member, also for a device that heard from it first.
  expect(members(merge(hostile, honest, away))).toEqual([away.id])
  expect(members(merge(honest, hostile, away))).toEqual([away.id])
})

test('a device speaks for its own name and address only, and the newest wins', () => {
  const [a, b] = [device(), device()]
  let group = add(createGroup(a), a, b)
  group = with_(group, { infos: [signInfo(b, { name: 'Laptop', ticket: 't1', addrs: [] }, 1000)] }, a)
  group = with_(group, { infos: [signInfo(b, { name: 'Laptop', ticket: 't2', addrs: ['100.64.0.2:47610'] }, 2000)] }, a)
  group = with_(group, { infos: [signInfo(b, { name: 'Old', ticket: 't0', addrs: [] }, 500)] }, a)
  expect(group.infos).toMatchObject([{ id: b.id, ticket: 't2', addrs: ['100.64.0.2:47610'] }])
  const forged = { ...signInfo(a, { name: 'Laptop', ticket: 'evil', addrs: [] }, 3000), id: b.id }
  expect(checkInfo(forged, a)).toBeNull()
  expect(with_(group, { infos: [forged] }, a).infos[0]!.ticket).toBe('t2')
})

test('with a recovery code only the code removes another device, and a stolen device removes nobody', () => {
  const [a, b, c, old, code] = [device(), device(), device(), device(), device()]
  let group = add(add(add(createGroup(a), a, b), a, c), a, old)
  // Removed the old way, before the code was turned on: that stands.
  group = remove(group, b, old)
  // Only the founder turns it on.
  expect(with_(group, { recovery: signRecovery(b, group, code.id) }, a).recovery).toBeUndefined()
  group = with_(group, { recovery: signRecovery(a, group, code.id) }, a)
  expect(group.recovery).toMatchObject({ key: code.id, removed: [old.id] })
  expect(members(group).sort()).toEqual([a.id, b.id, c.id].sort())

  // C is stolen and removes the others: nothing happens, in any order of arrival.
  const attack = with_(group, { removals: [signRemoval(c, group, a.id), signRemoval(c, group, b.id)] }, c)
  expect(members(attack).sort()).toEqual([a.id, b.id, c.id].sort())
  // The owner removes C with the code, on any device.
  const fixed = with_(group, { removals: [signRemoval(code, group, c.id)] }, b)
  expect(members(fixed).sort()).toEqual([a.id, b.id].sort())
  expect(members(merge(attack, fixed, a)).sort()).toEqual([a.id, b.id].sort())
  expect(merge(attack, fixed, a)).toEqual(merge(fixed, attack, b))
  expect(isRemoved(merge(fixed, attack, b), a.id)).toBe(false)
  // A device still leaves by itself.
  expect(members(remove(fixed, b, b))).toEqual([a.id])
})

test('a device keeps the first recovery key it was given', () => {
  const [a, b, code, thief] = [device(), device(), device(), device()]
  let group = add(createGroup(a), a, b)
  const honest = with_(group, { recovery: signRecovery(a, group, code.id) }, b)
  // The founder is stolen and signs another key: a device that has the first one keeps it, and a forged one is dropped.
  const swapped = with_(honest, { recovery: signRecovery(a, group, thief.id) }, b)
  expect(swapped.recovery!.key).toBe(code.id)
  expect(with_(group, { recovery: { ...signRecovery(a, group, code.id), key: thief.id } }, b).recovery).toBeUndefined()
  // The thief's key removes nobody there.
  expect(members(with_(swapped, { removals: [signRemoval(thief, group, b.id)] }, b)).sort()).toEqual([a.id, b.id].sort())
})
