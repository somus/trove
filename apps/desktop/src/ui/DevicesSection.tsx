// The device group in Settings, as the rows of two panes: this Mac's place in it, the other devices and the copies
// that are running or waiting; and what this Mac shares and gave out.
import { useEffect, useState, type Ref } from 'react'
import type { PublicInstance } from '@gpuix/react'
import type { Engine, Given, P2pStatus, SourceStatus } from '@trove/core/types'

import type { Actions } from '../actions'
import { givenDetail, givenLine, sourceLocation } from '../format'
import { formatList, msg } from '../i18n'
import { SPACE, type Theme } from '../theme'
import type { Notice } from './App'
import { Button, Card, deviceIcon, Icon, ProgressBar, SectionTitle, SettingRow, sourceIcon, StatusDot, Switch, WarningIcon } from './components'
import type { IconName } from './icons'

const REFRESH_MS = 1500
/** How many entries of what was given out are shown: `trove log` lists the rest. */
const GIVEN_SHOWN = 20

/** The group as the engine reports it, refreshed while the view is open so that copies show their progress. */
export function useDevices(engine: Engine | null, refreshMs = REFRESH_MS): { status: P2pStatus | null; given: Given[] | null; refresh: () => void } {
  const [status, setStatus] = useState<P2pStatus | null>(null)
  const [given, setGiven] = useState<Given[] | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!engine) return
    let live = true
    const read = () => {
      engine.p2pStatus().then((s) => live && setStatus(s), () => {})
      engine.given({ limit: GIVEN_SHOWN }).then((g) => live && setGiven(g), () => {})
    }
    read()
    const timer = setInterval(read, refreshMs)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [engine, tick, refreshMs])
  return { status, given, refresh: () => setTick((n) => n + 1) }
}

/** Does something to the group, says so, and reads the group again. */
const runner = (onNotice: (notice: Notice | null) => void, refresh: () => void) => (work: () => Promise<unknown>, done?: string) =>
  void work().then(
    () => {
      if (done) onNotice({ text: done, tone: 'info' })
      refresh()
    },
    (e) => onNotice({ text: msg('devices.error', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' }),
  )

/** The pane of this Mac's own place in the group, the other devices and the copies between them. */
export function deviceRows({ t, engine, status, actions, confirming, onConfirm, recoveryCode, onRecoveryCode, onNotice, refresh }: {
  t: Theme
  engine: Engine | null
  status: P2pStatus | null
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
  const act = runner(onNotice, refresh)
  const run = (work: () => Promise<unknown>, done?: string) => {
    onConfirm(null)
    act(work, done)
  }
  const invite = () => run(async () => actions.copy((await engine.peerInvite()).invite), msg('devices.notice.invite'))
  // Joining waits for the user of the other device. The digits to compare show meanwhile, from the status.
  const join = () =>
    run(async () => {
      const asked = engine.peerJoin({ invite: (await actions.paste()).trim() })
      setTimeout(refresh, 300)
      // Stopping the wait is the user's own doing, not a failure to tell them of.
      await asked.then((p) => onNotice({ text: msg('devices.notice.joined', { name: p.name }), tone: 'info' }), (e) => (/stopped waiting/.test(String(e)) ? undefined : Promise.reject(e)))
    })
  const answer = (allow: boolean) => {
    const ask = status.asking
    if (ask) run(() => engine.peerAnswer({ id: ask.id, approve: allow }), allow ? msg('devices.notice.allowed', { name: ask.name }) : msg('devices.notice.declined', { name: ask.name }))
  }
  // A device with this Mac's invite waits here for a yes. The digits tie the request to the device in the user's
  // hands: one that got hold of the invite shows others.
  const asking = status.asking
    ? [
        <SectionTitle key="asking-title" t={t} title={msg('devices.asking.title')} />,
        <Card key="asking" t={t}>
          <SettingRow t={t} icon="laptop" testId="devices-asking" title={`${status.asking.name} · ${status.asking.code}`} titleTestId="devices-asking-code" detail={msg('devices.asking.detail')}>
            <Button t={t} testId="devices-decline" label={msg('devices.dontAllow')} onClick={() => answer(false)} />
            <Button t={t} testId="devices-approve" tone="primary" label={msg('devices.allow')} onClick={() => answer(true)} />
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
    }, msg('devices.notice.recoveryCopied'))
  const nameOf = (device: string) => status.peers.find((p) => p.id === device)?.name ?? msg('devices.aDevice')

  if (status.joining) {
    return [
      <SectionTitle key="devices-title" t={t} title={msg('devices.this')} />,
      <Card key="devices-joining" t={t}>
        <SettingRow t={t} title={`${msg('devices.joining.title', { name: status.joining.name })} · ${status.joining.code}`} titleTestId="devices-state" detail={msg('devices.joining.detail', { name: status.joining.name })}>
          <Button t={t} testId="devices-join-cancel" label={msg('common.cancel')} onClick={() => run(() => engine.peerJoinCancel())} />
        </SettingRow>
      </Card>,
    ]
  }
  if (!status.enabled) {
    return [
      <SectionTitle key="devices-title" t={t} title={msg('devices.this')} />,
      <Card key="devices-off" t={t}>
        <SettingRow t={t} icon="monitor-smartphone" title={msg('devices.off.title')} titleTestId="devices-state" detail={msg('devices.off.detail')}>
          <Button t={t} testId="devices-join" label={msg('devices.pasteInvite')} onClick={join} />
          <Button t={t} testId="devices-invite" tone="primary" label={msg('devices.copyInvite')} onClick={invite} />
        </SettingRow>
      </Card>,
    ]
  }
  const copies = [...status.transfers.map((x) => ({ ...x, running: true })), ...status.waiting.map((w) => ({ ...w, running: false, received: 0, size: 0 }))]
  return [
    ...asking,
    <SectionTitle key="devices-title" t={t} title={msg('devices.this')} />,
    <Card key="devices-self" t={t}>
      <SettingRow t={t} title={status.error ? status.name : `${status.name} · ${status.relay ? msg('devices.reach.anywhere') : msg('devices.reach.network')}`} titleTestId="devices-state" detail={msg('devices.invite.detail')}>
        {confirming === 'leave' ? (
          <>
            <Button t={t} testId="devices-leave-cancel" label={msg('common.cancel')} onClick={() => onConfirm(null)} />
            <Button t={t} testId="devices-leave-confirm" tone="danger" label={msg('devices.leave')} onClick={() => run(() => engine.leaveGroup(), msg('devices.notice.left'))} />
          </>
        ) : (
          <>
            <Button t={t} testId="devices-leave" label={msg('devices.leaveAsk')} onClick={() => onConfirm('leave')} />
            <Button t={t} testId="devices-invite" label={msg('devices.copyInvite')} onClick={invite} />
          </>
        )}
      </SettingRow>
      {status.error && <SettingRow t={t} leading={<WarningIcon t={t} testId="devices-start-warning" />} title={msg('devices.startFailed', { error: status.error })} titleTestId="devices-start-error" detail={msg('devices.startFailed.detail')} />}
      {(status.address || status.addressOff) && (
        <SettingRow
          t={t}
          title={status.address ? msg('devices.address.at', { address: status.address }) : msg('devices.address.unused')}
          titleTestId="devices-address"
          detail={
            status.addressFound
              ? msg('devices.address.found')
              : status.address
                ? msg('devices.address.set')
                : msg('devices.address.offer')
          }
        >
          {(status.addressFound || status.addressOff) && (
            <Switch
              t={t}
              checked={status.addressFound}
              onToggle={() => run(() => engine.setPeerAddress({ address: status.addressOff ? 'auto' : null }))}
              testId="devices-address-found"
              label={msg('devices.address.share')}
            />
          )}
        </SettingRow>
      )}
      {recoveryCode ? (
        <SettingRow t={t} title={recoveryCode} titleTestId="devices-recovery" detail={msg('devices.recovery.shown')}>
          <Button t={t} testId="devices-recovery-copy" label={msg('devices.recovery.copyAgain')} onClick={() => run(() => actions.copy(recoveryCode), msg('devices.notice.recoveryCopied'))} />
          <Button t={t} testId="devices-recovery-done" tone="primary" label={msg('common.done')} onClick={() => onRecoveryCode(null)} />
        </SettingRow>
      ) : status.recovery ? (
        <SettingRow t={t} title={msg('devices.recovery.on')} titleTestId="devices-recovery" detail={msg('devices.recovery.on.detail')} />
      ) : status.founder ? (
        <SettingRow t={t} title={msg('devices.recovery.none')} titleTestId="devices-recovery" detail={msg('devices.recovery.none.detail')}>
          {confirming === 'recovery' ? (
            <>
              <Button t={t} testId="devices-recovery-cancel" label={msg('common.cancel')} onClick={() => onConfirm(null)} />
              <Button t={t} testId="devices-recovery-confirm" tone="primary" label={msg('devices.recovery.make')} onClick={makeRecovery} />
            </>
          ) : (
            <Button t={t} testId="devices-recovery-make" label={msg('devices.recovery.makeAsk')} onClick={() => onConfirm('recovery')} />
          )}
        </SettingRow>
      ) : (
        <SettingRow t={t} title={msg('devices.recovery.none')} titleTestId="devices-recovery" detail={msg('devices.recovery.founderOnly')} />
      )}
    </Card>,

    ...(status.peers.length ? [<SectionTitle key="peers-title" t={t} title={msg('devices.others')} />] : []),
    <Card key="peers" t={t}>
      {status.peers.flatMap((p) => {
        // A device that was stolen may have let others in: they stay unless the user sends them out with it.
        const withAdded = confirming === `${p.id}+`
        const removing = confirming === p.id || withAdded
        const added = p.added.map((d) => d.name)
        const gone = msg('devices.notice.removed', { names: withAdded ? formatList([p.name, ...added]) : p.name })
        const shares = [...p.sources, ...p.accounts].map((s) => s.name)
        const facts = [
          shares.length ? msg('devices.peer.shares', { names: shares.join(', ') }) : msg('devices.peer.sharesNone'),
          ...(p.sources.length ? [msg('devices.peer.files', { count: p.files })] : []),
          ...(p.older ? [p.version ? msg('devices.peer.olderVersion', { version: p.version }) : msg('devices.peer.older')] : []),
          ...(p.newer && p.version ? [msg('devices.peer.newer', { version: p.version })] : []),
          ...(p.connected && p.path === 'direct' && p.at ? [msg('devices.peer.at', { address: p.at })] : []),
        ]
        const also = withAdded ? { withAdded: p.added.map((d) => d.id) } : {}
        return [
        <SettingRow
          key={p.id}
          t={t}
          icon="laptop"
          testId={`device-${p.name}`}
          title={p.name}
          detail={facts.join(' · ')}
        >
          <StatusDot t={t} tone={p.connected ? 'ok' : 'warn'} label={p.connected ? (p.path === 'relay' ? msg('devices.connectedIndirectly') : msg('devices.connected')) : msg('devices.notConnected')} />
          {removing ? (
            <>
              <Button t={t} testId={`device-cancel-${p.name}`} label={msg('common.cancel')} onClick={() => onConfirm(null)} />
              {status.recovery ? (
                // The code comes from the clipboard, as an invite does: it is long, and it is kept somewhere other than here.
                <Button t={t} testId={`device-confirm-${p.name}`} tone="danger" label={msg('devices.pasteCodeRemove')} onClick={() => run(async () => engine.removePeer({ id: p.id, code: (await actions.paste()).trim(), ...also }), gone)} />
              ) : (
                <Button t={t} testId={`device-confirm-${p.name}`} tone="danger" label={msg('common.remove')} onClick={() => run(() => engine.removePeer({ id: p.id, ...also }), gone)} />
              )}
            </>
          ) : (
            <Button t={t} testId={`device-remove-${p.name}`} label={msg('common.removeAsk')} onClick={() => onConfirm(p.id)} />
          )}
        </SettingRow>,
        ...(removing && p.added.length
          ? [
              <SettingRow key={`${p.id}-added`} t={t} indent="icon" title={msg('devices.alsoRemove', { names: formatList(added) })} detail={msg('devices.alsoRemove.detail', { name: p.name, count: p.added.length })}>
                <Switch t={t} checked={withAdded} onToggle={() => onConfirm(withAdded ? p.id : `${p.id}+`)} testId={`device-with-added-${p.name}`} label={msg('devices.alsoRemove', { names: formatList(added) })} />
              </SettingRow>,
            ]
          : []),
        ]
      })}
    </Card>,

    ...(copies.length ? [<SectionTitle key="copies-title" t={t} title={msg('devices.copies.title')} detail={msg('devices.copies.detail')} />] : []),
    <Card key="copies" t={t}>
      {copies.map((c) => (
        <SettingRow
          key={`${c.device}-${c.itemId}`}
          t={t}
          leading={<Icon name={c.running ? 'download-minimalistic' : 'hourglass'} color={t.secondary} testId={`copy-${c.running ? 'running' : 'waiting'}-${c.itemId}`} />}
          title={c.running ? `${msg('devices.copy.running', { name: c.name, device: nameOf(c.device) })} · ${msg('common.percent', { percent: c.size ? Math.floor((100 * c.received) / c.size) : 0 })}` : msg('devices.copy.waiting', { device: nameOf(c.device), name: c.name })}
          titleTestId={`copy-${c.itemId}`}
        >
          {c.running && <ProgressBar t={t} value={c.size ? c.received / c.size : 0} />}
          <Button t={t} testId={`copy-cancel-${c.itemId}`} label={msg('common.cancel')} onClick={() => run(() => engine.cancelRemoteFile({ device: c.device, itemId: c.itemId }), msg('devices.notice.copyCancelled'))} />
        </SettingRow>
      ))}
    </Card>,
  ]
}

/** Which devices still have a copy of what is no longer shared of `s`, or may have. One that is connected is dropping it now. */
function copyRows(t: Theme, peers: P2pStatus['peers'], { source }: SourceStatus) {
  return [true, false].flatMap((sure) => {
    const on = peers.filter((p) => !(sure && p.connected) && p.copies?.some((c) => c.id === source.id && c.sure === sure)).map((p) => p.name)
    if (!on.length) return []
    const names = { name: source.name, devices: formatList(on) }
    const id = `share-copies-${sure ? '' : 'maybe-'}${source.id}`
    const title = !sure ? msg('devices.share.copies.maybe', names) : source.volumeUuid === null ? msg('devices.share.copies.account', names) : msg('devices.share.copies.folder', names)
    return [<SettingRow key={id} t={t} indent="icon" dim title={title} titleTestId={id} detail={msg(sure ? 'devices.share.copies.detail' : 'devices.share.copies.maybe.detail', { count: on.length })} detailTestId={`${id}-detail`} />]
  })
}

const ACT_ICON: Record<Given['act'], IconName> = { search: 'magnifier', text: 'glasses', file: 'file-send' }
/** What was done, and beside it who did it: Solar has no icon that says both. */
const GivenIcons = ({ t, g, index }: { t: Theme; g: Given; index: number }) => (
  <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
    <Icon name={ACT_ICON[g.act]} color={t.secondary} testId={`given-${g.act}-${index}`} />
    <Icon name={g.via === 'mcp' ? 'bot' : deviceIcon(false)} color={t.tertiary} size="small" testId={`given-${g.via === 'mcp' ? 'agent' : 'device'}-${index}`} />
  </div>
)

/** The pane of what this Mac shares with the group, and of what it gave out. */
export function sharedRows({ t, engine, status, given, givenTitle, sources, onDevices, onNotice, refresh }: {
  t: Theme
  engine: Engine | null
  status: P2pStatus | null
  /** What this Mac gave out, newest first. Null until it is read. */
  given: Given[] | null
  /** The title of what was given out, for Show Activity to scroll to. */
  givenTitle: Ref<PublicInstance>
  /** What this Mac can share: its folders, then its accounts. */
  sources: SourceStatus[]
  /** Goes to the pane where a group is started or joined. */
  onDevices: () => void
  onNotice: (notice: Notice | null) => void
  refresh: () => void
}) {
  if (!engine || !status) return []
  const run = runner(onNotice, refresh)
  const shared = new Set(status.sharedSourceIds)
  const share = (id: number) => run(() => engine.setShared({ sourceIds: shared.has(id) ? [...shared].filter((x) => x !== id) : [...shared, id] }))
  const found = new Set(status.catalogAccountIds)
  const findAway = (id: number) => run(() => engine.setShared({ sourceIds: [...shared], catalogAccountIds: found.has(id) ? [...found].filter((x) => x !== id) : [...found, id] }))
  // An agent is given things through MCP by a device in no group too, so the record shows either way,
  // and the Agents pane leads here before there is any.
  const givenOut = given
    ? [
        <SectionTitle key="given-title" ref={givenTitle} t={t} title={msg('devices.given.title')} detail={msg('devices.given.detail')} />,
        <Card key="given" t={t}>
          {given.map((g, i) => (
            <SettingRow key={`${g.at}-${i}`} t={t} leading={<GivenIcons t={t} g={g} index={i} />} title={givenLine(g)} titleTestId={`given-${i}`} detail={givenDetail(g)} />
          ))}
          {!given.length && <SettingRow t={t} title={msg('devices.given.none')} titleTestId="given-none" detail={msg('devices.given.none.detail')} />}
          {given.length > 0 && (
            <SettingRow t={t} title={given.length < GIVEN_SHOWN ? msg('devices.given.kept') : msg('devices.given.newestKept', { count: GIVEN_SHOWN })} titleTestId="given-count" detail={msg('devices.given.days')}>
              <Button t={t} testId="given-clear" label={msg('common.clear')} onClick={() => run(() => engine.given({ clear: true }), msg('devices.notice.givenCleared'))} />
            </SettingRow>
          )}
        </Card>,
      ]
    : []
  const list = !status.enabled ? (
    <Card key="share-off" t={t}>
      <SettingRow t={t} icon="monitor-smartphone" title={msg('devices.off.title')} titleTestId="shared-state" detail={msg('shared.off.detail')}>
        <Button t={t} testId="shared-devices" label={msg('shared.off.devices')} onClick={onDevices} />
      </SettingRow>
    </Card>
  ) : !sources.length ? (
    <Card key="share-none" t={t}>
      <SettingRow t={t} icon="share" title={msg('shared.none.title')} titleTestId="shared-state" detail={msg('shared.none.detail')} />
    </Card>
  ) : (
    <Card key="share" t={t}>
      {sources.flatMap((s) => [
        <SettingRow key={s.source.id} t={t} icon={sourceIcon(s)} title={msg('devices.share', { name: s.source.name })} detail={s.volume ? sourceLocation(s) : msg(found.has(s.source.id) ? 'devices.share.accountFound' : 'devices.share.account')} detailTestId={`share-detail-${s.source.id}`}>
          <Switch t={t} checked={shared.has(s.source.id)} onToggle={() => share(s.source.id)} testId={`share-${s.source.id}`} label={msg('devices.shareWith', { name: s.source.name })} />
        </SettingRow>,
        ...(s.source.volumeUuid === null && shared.has(s.source.id)
          ? [
              <SettingRow key={`${s.source.id}-away`} t={t} indent="icon" title={msg('devices.share.whileAway')} detail={msg('devices.share.whileAway.detail')} detailTestId={`share-away-detail-${s.source.id}`}>
                <Switch t={t} checked={found.has(s.source.id)} onToggle={() => findAway(s.source.id)} testId={`share-away-${s.source.id}`} label={msg('devices.share.whileAwayOf', { name: s.source.name })} />
              </SettingRow>,
            ]
          : []),
        ...copyRows(t, status.peers, s),
      ])}
    </Card>
  )
  return [list, ...givenOut]
}
