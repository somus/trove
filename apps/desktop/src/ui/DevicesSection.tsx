// The device group in the Sources view: this Mac's place in it, what it shares, the other devices, copies that
// are running or waiting, and what this Mac gave out. The titles and cards of the Devices tab.
import { MACHINE } from '../platform'
import { useEffect, useState } from 'react'
import type { Engine, Given, P2pStatus, SourceStatus } from '@trove/core/types'

import type { Actions } from '../actions'
import { formatCount, givenDetail, givenLine, sourceLocation } from '../format'
import type { Theme } from '../theme'
import type { Notice } from './App'
import { Button, Card, ProgressBar, SectionTitle, SettingRow, StatusDot, Switch } from './components'

const REFRESH_MS = 1500
/** How many entries of what was given out are shown: `trove log` lists the rest. */
const GIVEN_SHOWN = 20

/** The group as the engine reports it, refreshed while the view is open so that copies show their progress. */
export function useDevices(engine: Engine | null): { status: P2pStatus | null; given: Given[]; refresh: () => void } {
  const [status, setStatus] = useState<P2pStatus | null>(null)
  const [given, setGiven] = useState<Given[]>([])
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!engine) return
    let live = true
    const read = () => {
      engine.p2pStatus().then((s) => live && setStatus(s), () => {})
      engine.given({ limit: GIVEN_SHOWN }).then((g) => live && setGiven(g), () => {})
    }
    read()
    const timer = setInterval(read, REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [engine, tick])
  return { status, given, refresh: () => setTick((n) => n + 1) }
}

export function deviceRows({ t, engine, status, given, sources, actions, confirming, onConfirm, recoveryCode, onRecoveryCode, onNotice, refresh }: {
  t: Theme
  engine: Engine | null
  status: P2pStatus | null
  /** What this Mac gave out, newest first. */
  given: Given[]
  sources: SourceStatus[]
  actions: Actions
  /** The row whose destructive button was pressed once: a device id, 'leave' or 'recovery'. */
  confirming: string | null
  onConfirm: (what: string | null) => void
  /** The recovery code just made, shown once. */
  recoveryCode: string | null
  onRecoveryCode: (code: string | null) => void
  onNotice: (notice: Notice | null) => void
  refresh: () => void
}) {
  if (!engine || !status) return []
  const run = (work: () => Promise<unknown>, done?: string) => {
    onConfirm(null)
    work().then(
      () => {
        if (done) onNotice({ text: done, tone: 'info' })
        refresh()
      },
      (e) => onNotice({ text: `That didn't work: ${e instanceof Error ? e.message : String(e)}`, tone: 'error' }),
    )
  }
  const invite = () => run(async () => actions.copy((await engine.peerInvite()).invite), 'Copied the invite. Paste it on the other device within 10 minutes.')
  // Joining waits for the user of the other device. The digits to compare show meanwhile, from the status.
  const join = () =>
    run(async () => {
      const asked = engine.peerJoin({ invite: (await actions.paste()).trim() })
      setTimeout(refresh, 300)
      // Stopping the wait is the user's own doing, not a failure to tell them of.
      await asked.then((p) => onNotice({ text: `Joined ${p.name}'s group`, tone: 'info' }), (e) => (/stopped waiting/.test(String(e)) ? undefined : Promise.reject(e)))
    })
  const answer = (allow: boolean) => {
    const ask = status.asking
    if (ask) run(() => engine.peerAnswer({ id: ask.id, approve: allow }), allow ? `${ask.name} joined the group` : `Didn't allow ${ask.name}. To add a device, copy a new invite.`)
  }
  // A device with this Mac's invite waits here for a yes. The digits tie the request to the device in the user's
  // hands: one that got hold of the invite shows others.
  const asking = status.asking
    ? [
        <SectionTitle key="asking-title" t={t} title="A device is asking to join" />,
        <Card key="asking" t={t}>
          <SettingRow t={t} testId="devices-asking" title={`${status.asking.name} · ${status.asking.code}`} titleTestId="devices-asking-code" detail="Allow it only if it shows the same digits. If it shows others, or you didn't ask to add it, someone else has your invite.">
            <Button t={t} testId="devices-decline" label="Don't Allow" onClick={() => answer(false)} />
            <Button t={t} testId="devices-approve" tone="primary" label="Allow" onClick={() => answer(true)} />
          </SettingRow>
        </Card>,
      ]
    : []
  // The code is shown before it is copied, so that it is not lost if the clipboard fails: it is made only once.
  const makeRecovery = () =>
    run(async () => {
      const { code } = await engine.peerRecovery()
      onRecoveryCode(code)
      await actions.copy(code)
    }, 'Copied the recovery code')
  const nameOf = (device: string) => status.peers.find((p) => p.id === device)?.name ?? 'a device'

  // An agent is given things through MCP by a device in no group too, so the record shows either way.
  const givenOut = given.length
    ? [
        <SectionTitle key="given-title" t={t} title="Shared activity" detail={`What your other devices and agents searched, read and copied on this ${MACHINE}.`} />,
        <Card key="given" t={t}>
          {given.map((g, i) => (
            <SettingRow key={`${g.at}-${i}`} t={t} title={givenLine(g)} titleTestId={`given-${i}`} detail={givenDetail(g)} />
          ))}
          <SettingRow t={t} title={given.length < GIVEN_SHOWN ? `Kept on this ${MACHINE} only` : `The newest ${GIVEN_SHOWN} · kept on this ${MACHINE} only`} titleTestId="given-count" detail="Trove keeps 90 days of it.">
            <Button t={t} testId="given-clear" label="Clear" onClick={() => run(() => engine.given({ clear: true }), 'Cleared the shared activity')} />
          </SettingRow>
        </Card>,
      ]
    : []

  if (status.joining) {
    return [
      <SectionTitle key="devices-title" t={t} title={`This ${MACHINE}`} />,
      <Card key="devices-joining" t={t}>
        <SettingRow t={t} title={`Waiting for ${status.joining.name} · ${status.joining.code}`} titleTestId="devices-state" detail={`On ${status.joining.name}, allow this ${MACHINE} if it shows the same digits.`}>
          <Button t={t} testId="devices-join-cancel" label="Cancel" onClick={() => run(() => engine.peerJoinCancel())} />
        </SettingRow>
      </Card>,
      ...givenOut,
    ]
  }
  if (!status.enabled) {
    return [
      <SectionTitle key="devices-title" t={t} title={`This ${MACHINE}`} />,
      <Card key="devices-off" t={t}>
        <SettingRow t={t} title={`This ${MACHINE} isn't in a group`} titleTestId="devices-state" detail="To start a group, copy an invite and paste it on another device. To join one, copy its invite there and paste it here.">
          <Button t={t} testId="devices-join" label="Paste Invite" onClick={join} />
          <Button t={t} testId="devices-invite" tone="primary" label="Copy Invite" onClick={invite} />
        </SettingRow>
      </Card>,
      ...givenOut,
    ]
  }
  const shared = new Set(status.sharedSourceIds)
  const share = (id: number) => run(() => engine.setShared({ sourceIds: shared.has(id) ? [...shared].filter((x) => x !== id) : [...shared, id] }))
  const copies = [...status.transfers.map((x) => ({ ...x, running: true })), ...status.waiting.map((w) => ({ ...w, running: false, received: 0, size: 0 }))]
  const list = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
  return [
    ...asking,
    <SectionTitle key="devices-title" t={t} title={`This ${MACHINE}`} />,
    <Card key="devices-self" t={t}>
      <SettingRow t={t} title={`${status.name} · ${status.relay ? 'reachable from anywhere' : 'reachable on this network only'}`} titleTestId="devices-state" detail="An invite lets one more device join the group. It works for 10 minutes.">
        {confirming === 'leave' ? (
          <>
            <Button t={t} testId="devices-leave-cancel" label="Cancel" onClick={() => onConfirm(null)} />
            <Button t={t} testId="devices-leave-confirm" tone="danger" label="Leave Group" onClick={() => run(() => engine.leaveGroup(), 'Left the group')} />
          </>
        ) : (
          <>
            <Button t={t} testId="devices-leave" label={'Leave…'} onClick={() => onConfirm('leave')} />
            <Button t={t} testId="devices-invite" label="Copy Invite" onClick={invite} />
          </>
        )}
      </SettingRow>
      {(status.address || status.addressOff) && (
        <SettingRow
          t={t}
          title={status.address ? `Reached at ${status.address}` : 'Tailscale address not used'}
          titleTestId="devices-address"
          detail={
            status.addressFound
              ? 'Trove found this address on Tailscale and shared it with your other devices.'
              : status.address
                ? 'Set from the command line.'
                : `Turn on to share this ${MACHINE}'s Tailscale address with your other devices, so they connect directly.`
          }
        >
          {(status.addressFound || status.addressOff) && (
            <Switch
              t={t}
              checked={status.addressFound}
              onToggle={() => run(() => engine.setPeerAddress({ address: status.addressOff ? 'auto' : null }))}
              testId="devices-address-found"
              label={`Share this ${MACHINE}'s Tailscale address with your devices`}
            />
          )}
        </SettingRow>
      )}
      {recoveryCode ? (
        <SettingRow t={t} title={recoveryCode} titleTestId="devices-recovery" detail="Write it down or save it in a password manager. Trove shows it once and doesn't keep it.">
          <Button t={t} testId="devices-recovery-copy" label="Copy Again" onClick={() => run(() => actions.copy(recoveryCode), 'Copied the recovery code')} />
          <Button t={t} testId="devices-recovery-done" tone="primary" label="Done" onClick={() => onRecoveryCode(null)} />
        </SettingRow>
      ) : status.recovery ? (
        <SettingRow t={t} title="Recovery code is on" titleTestId="devices-recovery" detail="You need it to remove a device from the group." />
      ) : status.founder ? (
        <SettingRow t={t} title="No recovery code" titleTestId="devices-recovery" detail="With a recovery code, removing a device needs the code, so a stolen device can't remove the others. You can't change it or turn it off later.">
          {confirming === 'recovery' ? (
            <>
              <Button t={t} testId="devices-recovery-cancel" label="Cancel" onClick={() => onConfirm(null)} />
              <Button t={t} testId="devices-recovery-confirm" tone="primary" label="Make Recovery Code" onClick={makeRecovery} />
            </>
          ) : (
            <Button t={t} testId="devices-recovery-make" label={'Make Recovery Code…'} onClick={() => onConfirm('recovery')} />
          )}
        </SettingRow>
      ) : (
        <SettingRow t={t} title="No recovery code" titleTestId="devices-recovery" detail="The device that created the group can make one." />
      )}
    </Card>,

    ...(sources.length ? [<SectionTitle key="share-title" t={t} title="Shared from here" detail="The folders your other devices can search and copy from. None until you turn one on." />] : []),
    <Card key="share" t={t}>
      {sources.map((s) => (
        <SettingRow key={s.source.id} t={t} title={`Share ${s.source.name}`} detail={sourceLocation(s)}>
          <Switch t={t} checked={shared.has(s.source.id)} onToggle={() => share(s.source.id)} testId={`share-${s.source.id}`} label={`Share ${s.source.name} with your devices`} />
        </SettingRow>
      ))}
    </Card>,

    ...(status.peers.length ? [<SectionTitle key="peers-title" t={t} title="Other devices" />] : []),
    <Card key="peers" t={t}>
      {status.peers.flatMap((p) => {
        // A device that was stolen may have let others in: they stay unless the user sends them out with it.
        const withAdded = confirming === `${p.id}+`
        const removing = confirming === p.id || withAdded
        const added = p.added.map((d) => d.name)
        const gone = withAdded ? list([p.name, ...added]) : p.name
        const also = withAdded ? { withAdded: p.added.map((d) => d.id) } : {}
        return [
        <SettingRow
          key={p.id}
          t={t}
          testId={`device-${p.name}`}
          title={p.name}
          detail={`${p.sources.length ? `Shares ${p.sources.map((s) => s.name).join(', ')} · ${formatCount(p.files)} ${p.files === 1 ? 'file' : 'files'}` : 'Shares no folders'}${p.older ? ` · Has an older Trove${p.version ? ` (${p.version})` : ''}. Update it to search everything` : ''}${p.connected && p.path === 'direct' && p.at ? ` · At ${p.at}` : ''}`}
        >
          <StatusDot t={t} tone={p.connected ? 'ok' : 'warn'} label={p.connected ? (p.path === 'relay' ? 'Connected indirectly' : 'Connected') : 'Not connected'} />
          {removing ? (
            <>
              <Button t={t} testId={`device-cancel-${p.name}`} label="Cancel" onClick={() => onConfirm(null)} />
              {status.recovery ? (
                // The code comes from the clipboard, as an invite does: it is long, and it is kept somewhere other than here.
                <Button t={t} testId={`device-confirm-${p.name}`} tone="danger" label="Paste Code and Remove" onClick={() => run(async () => engine.removePeer({ id: p.id, code: (await actions.paste()).trim(), ...also }), `Removed ${gone} from the group`)} />
              ) : (
                <Button t={t} testId={`device-confirm-${p.name}`} tone="danger" label="Remove" onClick={() => run(() => engine.removePeer({ id: p.id, ...also }), `Removed ${gone} from the group`)} />
              )}
            </>
          ) : (
            <Button t={t} testId={`device-remove-${p.name}`} label={'Remove…'} onClick={() => onConfirm(p.id)} />
          )}
        </SettingRow>,
        ...(removing && p.added.length
          ? [
              <SettingRow key={`${p.id}-added`} t={t} title={`Also remove ${list(added)}`} detail={`${p.name} let ${p.added.length === 1 ? 'it' : 'them'} in. Turn this on if you don't know ${p.added.length === 1 ? 'it' : 'them'}.`}>
                <Switch t={t} checked={withAdded} onToggle={() => onConfirm(withAdded ? p.id : `${p.id}+`)} testId={`device-with-added-${p.name}`} label={`Also remove ${list(added)}`} />
              </SettingRow>,
            ]
          : []),
        ]
      })}
    </Card>,

    ...(copies.length ? [<SectionTitle key="copies-title" t={t} title="Copies" detail="Files being copied here from another device." />] : []),
    <Card key="copies" t={t}>
      {copies.map((c) => (
        <SettingRow
          key={`${c.device}-${c.itemId}`}
          t={t}
          title={c.running ? `Copying ${c.name} from ${nameOf(c.device)} · ${c.size ? Math.floor((100 * c.received) / c.size) : 0}%` : `Waiting for ${nameOf(c.device)} to copy ${c.name}`}
          titleTestId={`copy-${c.itemId}`}
        >
          {c.running && <ProgressBar t={t} value={c.size ? c.received / c.size : 0} />}
          <Button t={t} testId={`copy-cancel-${c.itemId}`} label="Cancel" onClick={() => run(() => engine.cancelRemoteFile({ device: c.device, itemId: c.itemId }), 'Cancelled the copy')} />
        </SettingRow>
      ))}
    </Card>,
    ...givenOut,
  ]
}
