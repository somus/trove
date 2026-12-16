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
  const join = () => run(async () => engine.peerJoin({ invite: (await actions.paste()).trim() }).then((p) => onNotice({ text: `Joined ${p.name}'s group`, tone: 'info' })))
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
  return [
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
      {status.peers.map((p) => (
        <SettingRow
          key={p.id}
          t={t}
          testId={`device-${p.name}`}
          title={p.name}
          detail={`${p.sources.length ? `Shares ${p.sources.map((s) => s.name).join(', ')} · ${formatCount(p.files)} ${p.files === 1 ? 'file' : 'files'}` : 'Shares no folders'}${p.older ? ` · Has an older Trove${p.version ? ` (${p.version})` : ''}. Update it to search everything` : ''}${p.connected && p.path === 'direct' && p.at ? ` · At ${p.at}` : ''}`}
        >
          <StatusDot t={t} tone={p.connected ? 'ok' : 'warn'} label={p.connected ? (p.path === 'relay' ? 'Connected indirectly' : 'Connected') : 'Not connected'} />
          {confirming === p.id ? (
            <>
              <Button t={t} testId={`device-cancel-${p.name}`} label="Cancel" onClick={() => onConfirm(null)} />
              {status.recovery ? (
                // The code comes from the clipboard, as an invite does: it is long, and it is kept somewhere other than here.
                <Button t={t} testId={`device-confirm-${p.name}`} tone="danger" label="Paste Code and Remove" onClick={() => run(async () => engine.removePeer({ id: p.id, code: (await actions.paste()).trim() }), `Removed ${p.name} from the group`)} />
              ) : (
                <Button t={t} testId={`device-confirm-${p.name}`} tone="danger" label="Remove" onClick={() => run(() => engine.removePeer({ id: p.id }), `Removed ${p.name} from the group`)} />
              )}
            </>
          ) : (
            <Button t={t} testId={`device-remove-${p.name}`} label={'Remove…'} onClick={() => onConfirm(p.id)} />
          )}
        </SettingRow>
      ))}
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
