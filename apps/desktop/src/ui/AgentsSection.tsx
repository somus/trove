// The pane of what agents may do and reach through Trove: whether they can search at all, how one is connected, and
// which folders, contexts, accounts and other devices are open to them. What an agent was given is in the shared activity.
import { useEffect, useRef, useState } from 'react'
import { type McpChange, type McpSettings, withMcpChange } from '@trove/core/settings'
import type { Context, Engine, P2pStatus, SourceStatus } from '@trove/core/types'

import type { Actions } from '../actions'
import { sourceLocation } from '../format'
import { formatList, msg } from '../i18n'
import type { Theme } from '../theme'
import type { Notice } from './App'
import { kindName } from './AccountsSection'
import { Button, Card, SectionTitle, SettingRow, sourceIcon, Switch } from './components'

type Held = Awaited<ReturnType<Engine['getMcp']>>
type Change = (to: (now: McpSettings) => McpChange) => void

/** What agents may reach, read each time the pane is `shown`: a command may have changed it. */
export function useAgents(engine: Engine | null, shown: boolean, onError: (e: unknown) => void): { held: Held | null; change: Change } {
  const [held, setHeld] = useState<Held | null>(null)
  // The next change is made to this, not to what was drawn: of two quick clicks the second must not undo the first.
  const latest = useRef<Held | null>(null)
  const put = (next: Held) => {
    latest.current = next
    setHeld(next)
  }
  const read = () => engine?.getMcp().then(put, onError)
  useEffect(() => {
    if (shown) void read()
  }, [engine, shown]) // eslint-disable-line react-hooks/exhaustive-deps
  const change: Change = (to) => {
    const now = latest.current
    if (!engine || !now) return
    const input = to(now.settings)
    put({ ...now, settings: withMcpChange(now.settings, input) })
    engine.setMcp(input).catch((e) => {
      onError(e)
      void read()
    })
  }
  return { held, change }
}

const toggled = (ids: number[] | undefined, id: number): number[] => (ids?.includes(id) ? ids.filter((x) => x !== id) : [...(ids ?? []), id])

/** A command as it is typed into a shell: a part with a space or the like in it is quoted. */
export function commandLine({ command, env }: Pick<Held, 'command' | 'env'>, platform: NodeJS.Platform = process.platform): string {
  const vars = Object.entries(env)
  if (platform === 'win32') {
    const line = command.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(' ')
    // Through cmd, as PowerShell and cmd set a variable differently. A space before && would be part of the value.
    return vars.length ? `cmd /c "${vars.map(([name, value]) => `set ${name}=${value.replace(/[&^]/g, '^$&')}&& `).join('')}${line}"` : line
  }
  const quoted = (part: string) => (/[^\w@%+=:,./-]/.test(part) ? `'${part.replaceAll("'", `'\\''`)}'` : part)
  // Through env, as an agent runs the words it is given without a shell and would take NAME=value for the program.
  return [...(vars.length ? ['env'] : []), ...vars.map(([name, value]) => `${name}=${quoted(value)}`), ...command.map(quoted)].join(' ')
}

/** The entry most agents take in their configuration file. */
export const configuration = ({ command: [command, ...args], env }: Pick<Held, 'command' | 'env'>): string =>
  JSON.stringify({ mcpServers: { trove: { command, args, ...(Object.keys(env).length ? { env } : {}) } } }, null, 2)

export function agentRows({ t, held, change, sources, contexts, group, actions, chooseFolder, onDevices, onActivity, onNotice }: {
  t: Theme
  held: Held | null
  change: Change
  /** The folders and accounts of this device. */
  sources: SourceStatus[]
  contexts: Context[]
  group: P2pStatus | null
  actions: Actions
  chooseFolder: (prompt: string) => Promise<string | null>
  /** Goes to the pane where a group is started or joined. */
  onDevices: () => void
  /** Goes to the pane that lists what agents were given. */
  onActivity: () => void
  onNotice: (notice: Notice | null) => void
}) {
  if (!held) return []
  const { settings: mcp } = held
  const copy = (text: string, done: string) =>
    void actions.copy(text).then(() => onNotice({ text: done, tone: 'info' }), (e) => onNotice({ text: msg('agents.error.copy', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' }))

  const folders = sources.flatMap((s) => (s.volume ? [s] : []))
  const accounts = sources.flatMap((s) => (s.volume ? [] : [s]))
  const every = !mcp.allowedSourceIds && !mcp.allowedContextIds
  const allowedContexts = contexts.filter((c) => mcp.allowedContextIds?.includes(c.id))
  /** The contexts that open a folder, which its own switch does not show. */
  const through = (id: number) => allowedContexts.filter((c) => c.sourceIds.includes(id)).map((c) => `@${c.name}`)
  const reachable = folders.some((s) => mcp.allowedSourceIds?.includes(s.source.id) || through(s.source.id).length)
  // Turned off, what was open stays open: the limit is on folders added from then on, and on each one turned off below.
  const toggleEvery = () => change(() => (every ? { allowedSourceIds: folders.map((s) => s.source.id) } : { allowedSourceIds: null, allowedContextIds: null }))

  const devices = mcp.allowedDevices ?? []
  const setDevice = (id: string, to: { id: string; sourceIds?: number[] } | null) =>
    change((now) => {
      const others = (now.allowedDevices ?? []).filter((d) => d.id !== id)
      return { allowedDevices: to ? [...others, to] : others.length ? others : null }
    })
  const toggleDeviceFolder = (device: string, id: number) =>
    change((now) => ({ allowedDevices: (now.allowedDevices ?? []).map((d) => (d.id === device ? { ...d, sourceIds: toggled(d.sourceIds, id) } : d)) }))
  const chooseSaveTo = async () => {
    const folder = await chooseFolder(msg('agents.copies.prompt'))
    if (folder) change(() => ({ saveTo: folder }))
  }

  return [
    <Card key="agents" t={t}>
      <SettingRow t={t} title={msg('agents.allow.title')} detail={mcp.enabled ? msg('agents.allow.on') : msg('agents.allow.off')} detailTestId="agents-state">
        <Switch t={t} testId="agents-toggle" label={msg('agents.allow.title')} checked={mcp.enabled} onToggle={() => change((now) => ({ enabled: !now.enabled }))} />
      </SettingRow>
      {mcp.enabled && (
        <SettingRow t={t} title={msg('agents.connect.title')} detail={msg('agents.connect.detail')}>
          <Button t={t} testId="agents-copy-command" label={msg('agents.connect.command')} onClick={() => copy(commandLine(held), msg('agents.notice.command'))} />
          <Button t={t} testId="agents-copy-configuration" label={msg('agents.connect.configuration')} onClick={() => copy(configuration(held), msg('agents.notice.configuration'))} />
        </SettingRow>
      )}
    </Card>,

    <SectionTitle key="folders-title" t={t} title={msg('agents.folders.title')} detail={msg('agents.folders.detail')} />,
    <Card key="folders" t={t}>
      <SettingRow t={t} title={msg('agents.folders.every')} detail={every ? msg('agents.folders.every.on') : reachable ? msg('agents.folders.every.off') : msg('agents.folders.none')} detailTestId="agents-folders-state">
        <Switch t={t} testId="agents-every-folder" label={msg('agents.folders.every.label')} checked={every} onToggle={toggleEvery} />
      </SettingRow>
      {!every &&
        folders.map((s) => {
          const by = through(s.source.id)
          return (
            <SettingRow key={s.source.id} t={t} icon={sourceIcon(s)} title={s.source.name} detail={by.length ? msg('agents.folders.through', { names: formatList(by) }) : sourceLocation(s)} detailTestId={`agents-folder-detail-${s.source.id}`}>
              <Switch t={t} testId={`agents-folder-${s.source.id}`} label={msg('agents.search', { name: s.source.name })} checked={!!mcp.allowedSourceIds?.includes(s.source.id)} onToggle={() => change((now) => ({ allowedSourceIds: toggled(now.allowedSourceIds, s.source.id) }))} />
            </SettingRow>
          )
        })}
      {!every &&
        contexts.map((c) => {
          const names = folders.filter((s) => c.sourceIds.includes(s.source.id)).map((s) => s.source.name)
          return (
            <SettingRow key={`context-${c.id}`} t={t} icon="layers-minimalistic" title={`@${c.name}`} detail={names.length ? msg('agents.context.detail', { names: formatList(names) }) : msg('contexts.noFolders')}>
              <Switch t={t} testId={`agents-context-${c.id}`} label={msg('agents.search', { name: `@${c.name}` })} checked={!!mcp.allowedContextIds?.includes(c.id)} onToggle={() => change((now) => ({ allowedContextIds: toggled(now.allowedContextIds, c.id) }))} />
            </SettingRow>
          )
        })}
    </Card>,

    ...(accounts.length
      ? [
          <SectionTitle key="accounts-title" t={t} title={msg('agents.accounts.title')} detail={msg('agents.accounts.detail')} />,
          <Card key="accounts" t={t}>
            {accounts.map((s) => (
              <SettingRow key={s.source.id} t={t} icon={sourceIcon(s)} title={s.source.name} detail={kindName(s.source.plugin)}>
                <Switch t={t} testId={`agents-account-${s.source.id}`} label={msg('agents.search', { name: s.source.name })} checked={!!mcp.allowedAccountIds?.includes(s.source.id)} onToggle={() => change((now) => ({ allowedAccountIds: toggled(now.allowedAccountIds, s.source.id) }))} />
              </SettingRow>
            ))}
          </Card>,
        ]
      : []),

    ...(group
      ? [
          <SectionTitle key="devices-title" t={t} title={msg('devices.others')} detail={msg('agents.devices.detail')} />,
          <Card key="devices" t={t}>
            {!group.peers.length && (
              <SettingRow t={t} icon="monitor-smartphone" title={group.enabled ? msg('agents.devices.none') : msg('devices.off.title')} titleTestId="agents-devices-state" detail={msg('agents.devices.none.detail')}>
                <Button t={t} testId="agents-devices" label={msg('shared.off.devices')} onClick={onDevices} />
              </SettingRow>
            )}
            {group.peers.flatMap((p) => {
              const allowed = devices.find((d) => d.id === p.id)
              const shares = p.sources.length ? msg('devices.peer.shares', { names: formatList(p.sources.map((s) => s.name)) }) : msg('devices.peer.sharesNone')
              return [
                <SettingRow key={p.id} t={t} icon="laptop" title={p.name} detail={shares}>
                  <Switch t={t} testId={`agents-device-${p.name}`} label={msg('agents.search', { name: p.name })} checked={!!allowed} onToggle={() => setDevice(p.id, allowed ? null : { id: p.id })} />
                </SettingRow>,
                ...(allowed && (p.sources.length || allowed.sourceIds)
                  ? [
                      <SettingRow key={`${p.id}-every`} t={t} indent="icon" title={msg('agents.devices.every')} detail={!allowed.sourceIds ? msg('agents.devices.every.on') : allowed.sourceIds.length ? msg('agents.folders.every.off') : msg('agents.devices.noFolder')} detailTestId={`agents-device-state-${p.name}`}>
                        <Switch t={t} testId={`agents-device-every-${p.name}`} label={msg('agents.devices.every.label', { name: p.name })} checked={!allowed.sourceIds} onToggle={() => setDevice(p.id, allowed.sourceIds ? { id: p.id } : { id: p.id, sourceIds: p.sources.map((s) => s.id) })} />
                      </SettingRow>,
                    ]
                  : []),
                ...(allowed?.sourceIds
                  ? p.sources.map((s) => (
                      <SettingRow key={`${p.id}-${s.id}`} t={t} indent="icon" title={s.name}>
                        <Switch t={t} testId={`agents-device-folder-${p.name}-${s.id}`} label={msg('agents.devices.search', { name: s.name, device: p.name })} checked={allowed.sourceIds!.includes(s.id)} onToggle={() => toggleDeviceFolder(p.id, s.id)} />
                      </SettingRow>
                    ))
                  : []),
              ]
            })}
            {(group.peers.length > 0 || mcp.saveTo) && (
              <SettingRow t={t} title={msg('agents.copies.title')} detail={mcp.saveTo ?? msg('agents.copies.downloads')} detailTestId="agents-copies">
                {mcp.saveTo && <Button t={t} testId="agents-copies-reset" label={msg('agents.copies.reset')} onClick={() => change(() => ({ saveTo: null }))} />}
                <Button t={t} testId="agents-copies-choose" label={msg('agents.copies.choose')} onClick={() => void chooseSaveTo()} />
              </SettingRow>
            )}
          </Card>,
        ]
      : []),

    <SectionTitle key="activity-title" t={t} title={msg('devices.given.title')} />,
    <Card key="activity" t={t}>
      <SettingRow t={t} title={msg('agents.activity.title')} detail={msg('agents.activity.detail')}>
        <Button t={t} testId="agents-activity" label={msg('agents.activity.show')} onClick={onActivity} />
      </SettingRow>
    </Card>,
  ]
}
