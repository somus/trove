import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { KeyEvent } from '@gpuix/react'
import type { Field, Manifest, Preset } from '@trove/core/source/plugin'
import type { AccountDetails, AccountStatus, Engine } from '@trove/core/types'

import type { Actions } from '../actions'
import { sourceStateLabel } from '../format'
import { msg, msgIf } from '../i18n'
import { SPACE, TYPE, type Theme } from '../theme'
import type { Notice } from './App'
import { Button, Card, Checkbox, EmptyState, Icon, Muted, PAST_ICON, Picker, SecretField, Segmented, SettingRow, SourceRow, Switch, TextField } from './components'

const FIELD_WIDTH = 260

/** What a kind of account is called: from the catalog, or as its plugin gives it. */
export const kindName = (plugin: string, manifest?: Manifest): string => msgIf(`accounts.kind.${plugin}`) ?? manifest?.name ?? plugin

/** The words of a field: from the catalog for a plugin it knows, or the plugin's own. */
function fieldWords(plugin: string, field: Field) {
  const key = `accounts.field.${plugin}.${field.key}`
  return { label: msgIf(key) ?? field.label, detail: msgIf(`${key}.detail`), placeholder: msgIf(`${key}.placeholder`) ?? field.placeholder }
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The second line of an account's row: what is wrong with it, or what is indexed. */
function accountDetail(s: AccountStatus): string {
  if (s.signedOut) return msg('accounts.row.signedOut')
  if (s.state === 'offline') return msg('accounts.row.offline')
  if (s.state === 'error' && s.lastError) return msg('accounts.row.error', { error: s.lastError })
  const counts = s.items === s.indexed ? msg('accounts.row.items', { count: s.items }) : msg('folders.row.indexedOf', { indexed: s.indexed, total: s.items })
  return [counts, s.errors ? msg('folders.row.notIndexed', { count: s.errors }) : null].filter(Boolean).join(' · ')
}

const stateLabel = (s: AccountStatus) => (s.signedOut ? msg('accounts.state.signedOut') : s.state === 'scanning' ? msg('accounts.state.scanning') : sourceStateLabel(s.state))

type Values = Record<string, string | boolean>

/** What a sign-in starts from: the settings of the account, or the defaults of its kind. */
const startValues = (kind: Manifest | undefined, settings: Record<string, string | number | boolean> = {}): Values =>
  Object.fromEntries((kind?.fields ?? []).filter((f) => f.type !== 'secret').map((f) => {
    const value = settings[f.key] ?? f.default ?? (f.type === 'toggle' ? false : '')
    return [f.key, typeof value === 'boolean' ? value : String(value)]
  }))

/**
 * The site a preset leaves for the person to replace, while a field still has it: webmail everyone hosts at an address
 * of their own. example.org is reserved for such stand-ins, so a preset for a real site is never taken for one.
 */
function standIn(kind: Manifest | undefined, field: Field, value: string | boolean): string | undefined {
  const sites = (kind?.presets ?? []).map((p) => /^https:\/\/((?:[^/]+\.)?example\.org)\//.exec(String(p.values[field.key] ?? ''))?.[1])
  return sites.find((site) => site && String(value).trim().startsWith(`https://${site}/`))
}

/** The fields of a kind of account, and Sign In. For an account that is there already, signs in to it again. */
function SignInCard({ t, engine, kinds, account, actions, onNotice, onSignedIn, onClose }: {
  t: Theme
  engine: Engine
  kinds: Manifest[]
  account?: AccountStatus['source']
  actions: Actions
  onNotice: (notice: Notice | null) => void
  onSignedIn: (notice: string) => void
  onClose: () => void
}) {
  const [kind, setKind] = useState<Manifest | undefined>(account ? kinds.find((k) => k.id === account.plugin) : kinds.length === 1 ? kinds[0] : undefined)
  const [values, setValues] = useState<Values>(() => startValues(kind, account?.config.settings))
  /** The preset chosen last, or none: Other. */
  const [preset, setPreset] = useState<Preset | undefined>()
  /** Held apart from the settings, so that nothing that shows or names a setting can reach them. */
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const [working, setWorking] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => void (open.current = false)
  }, [])

  const fields = kind?.fields ?? []
  const given = (f: Field) => (f.type === 'secret' ? secrets[f.key] : values[f.key]) ?? ''
  const ready = kind !== undefined && fields.every((f) => !standIn(kind, f, given(f)) && (f.optional || f.default !== undefined || f.type === 'toggle' || (f.type === 'secret' ? given(f) !== '' : String(given(f)).trim() !== '')))
  const first = fields.find((f) => (account ? f.type === 'secret' : f.type !== 'toggle' && f.type !== 'choice'))

  /** Fills in what a preset gives. What the last one filled in goes, unless it was changed since. */
  const choosePreset = (id: string) => {
    const next = kind?.presets?.find((p) => p.id === id)
    const [blank, last, filled] = [startValues(kind), startValues(kind, preset?.values), startValues(kind, next?.values)]
    const pick = (key: string, value: string | boolean) => {
      if (next && key in next.values) return filled[key]!
      return preset && key in preset.values && value === last[key] ? blank[key]! : value
    }
    setValues((v) => Object.fromEntries(Object.entries(v).map(([key, value]) => [key, pick(key, value)])))
    setPreset(next)
    setRefusal(null)
  }

  const signIn = async () => {
    if (!kind || !ready || working) return
    setWorking(true)
    setRefusal(null)
    // An empty field is left to its default, or to there being none. An account keeps what it is not sent, so one that was cleared is sent empty.
    const input = Object.fromEntries(fields.filter((f) => given(f) !== '' || (f.optional && account?.config.settings[f.key] !== undefined)).map((f) => [f.key, given(f)]))
    try {
      const name = account ? account.name : (await engine.addAccount({ plugin: kind.id, fields: input })).name
      if (account) await engine.updateAccount({ id: account.id, fields: input })
      setSecrets({})
      onSignedIn(account ? msg('accounts.notice.signedIn', { name }) : msg('accounts.notice.added', { name }))
    } catch (e) {
      // A server may repeat what it was sent.
      const error = Object.values(secrets).filter(Boolean).reduce((text, secret) => text.replaceAll(secret, '•••'), said(e))
      const text = msg('accounts.signIn.error', { error })
      if (open.current) setRefusal(text)
      else onNotice({ text, tone: 'error' })
    }
    setWorking(false)
  }
  const close = () => {
    if (working) return
    setSecrets({})
    onClose()
  }
  const onKeyDown = (event: KeyEvent) => {
    if (event.key !== 'escape') return
    close()
    event.stopPropagation()
    event.preventDefault()
  }

  const control = (plugin: string, f: Field) => {
    const testId = `account-field-${f.key}`
    const { label, placeholder } = fieldWords(plugin, f)
    const set = (value: string | boolean) => setValues((v) => ({ ...v, [f.key]: value }))
    const submit = () => void signIn()
    if (f.type === 'secret') {
      return <SecretField t={t} testId={testId} label={label} width={FIELD_WIDTH} autoFocus={f === first} value={secrets[f.key] ?? ''} onChange={(change) => setSecrets((s) => ({ ...s, [f.key]: change(s[f.key] ?? '') }))} onSubmit={submit} paste={actions.paste} onPasteError={(e) => onNotice({ text: msg('accounts.signIn.pasteError', { error: said(e) }), tone: 'error' })} />
    }
    if (f.type === 'toggle') return <Switch t={t} testId={testId} label={label} checked={values[f.key] === true} onToggle={() => set(values[f.key] !== true)} />
    if (f.type === 'choice') return <Segmented t={t} testId={testId} value={String(values[f.key])} options={f.options ?? []} onChange={set} />
    return <TextField t={t} testId={testId} label={label} width={FIELD_WIDTH} autoFocus={f === first} value={String(values[f.key] ?? '')} placeholder={placeholder} onChange={set} onSubmit={submit} />
  }

  return (
    <div testId="account-card" onKeyDown={onKeyDown} style={{ display: 'flex', flexDirection: 'column', width: '100%', paddingBottom: SPACE.medium, keyboardFocusDim: false }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', height: 40, paddingBottom: SPACE.small, paddingLeft: SPACE.small + SPACE.medium, paddingRight: SPACE.large }}>
        <text testId="account-card-title" style={{ color: t.text, fontSize: TYPE.body, fontWeight: 600, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {account ? msg('accounts.signIn.againTitle', { name: account.name }) : kind && kinds.length === 1 ? kindName(kind.id, kind) : msg('accounts.add')}
        </text>
      </div>
      <Card t={t}>
        {!account && kinds.length > 1 && (
          <SettingRow t={t} title={msg('accounts.kind.title')}>
            <Segmented
              t={t}
              testId="account-kind"
              value={kind?.id ?? ''}
              options={kinds.map((k) => ({ value: k.id, label: kindName(k.id, k) }))}
              onChange={(id) => {
                const next = kinds.find((k) => k.id === id)
                setKind(next)
                setValues(startValues(next))
                setPreset(undefined)
                setSecrets({})
                setRefusal(null)
              }}
            />
          </SettingRow>
        )}
        {!account && !!kind?.presets?.length && (
          <SettingRow t={t} title={msg('accounts.preset.title')}>
            <Picker
              t={t}
              testId="account-preset"
              label={msg('accounts.preset.title')}
              width={FIELD_WIDTH}
              value={preset?.id ?? 'other'}
              options={[...kind.presets.map((p) => ({ value: p.id, label: p.name })), { value: 'other', label: msg('accounts.preset.other') }]}
              onChange={choosePreset}
            />
          </SettingRow>
        )}
        {kind && fields.map((f) => {
          const { label, detail } = fieldWords(kind.id, f)
          const site = standIn(kind, f, given(f))
          return (
            <SettingRow key={`${kind.id}-${f.key}`} t={t} title={label} detail={site ? msg('accounts.preset.replaceSite', { site }) : detail} detailTestId={`account-detail-${f.key}`}>
              {control(kind.id, f)}
            </SettingRow>
          )
        })}
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minHeight: 44, paddingTop: SPACE.small, paddingBottom: SPACE.small, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
          <div style={{ flexGrow: 1, minWidth: 0, display: 'flex' }}>
            {refusal && (
              <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: SPACE.small }}>
                <Icon name="danger-triangle" color={t.danger} size="small" />
                <text testId="account-error" style={{ color: t.danger, fontSize: TYPE.small, lineHeight: 17, minWidth: 0 }}>{refusal}</text>
              </div>
            )}
          </div>
          <Button t={t} testId="account-cancel" label={msg('common.cancel')} onClick={close} disabled={working} />
          <Button t={t} testId="account-submit" tone={ready ? 'primary' : 'plain'} label={working ? msg('accounts.signIn.working') : msg('accounts.signIn')} onClick={() => void signIn()} disabled={!ready || working} />
        </div>
      </Card>
    </div>
  )
}

/** The accounts Trove searches, each with its menu, and what an account is added with. */
export function AccountsPane({ t, engine, accounts, actions, heading, listStyle, run, onNotice, confirming, onConfirm, onRemove, menuFor, onMenu }: {
  t: Theme
  engine: Engine | null
  accounts: AccountStatus[]
  actions: Actions
  heading: (title: string, detail?: string, actions?: ReactNode) => ReactNode
  listStyle: object
  /** Does something to an account, says so, and reads the status again. */
  run: (work: () => Promise<unknown>, done?: string) => Promise<void>
  onNotice: (notice: Notice | null) => void
  /** The account that is asked about before it is removed. */
  confirming: number | null
  onConfirm: (id: number | null) => void
  onRemove: (s: AccountStatus) => void
  menuFor: number | null
  onMenu: (id: number | null) => void
}) {
  const [kinds, setKinds] = useState<Manifest[]>([])
  useEffect(() => {
    engine?.accountKinds().then(setKinds, () => setKinds([]))
  }, [engine])
  /** The card that is open: for a new account, or for the account with this id. */
  const [card, setCard] = useState<'new' | number | null>(null)
  /** The account whose mailboxes are listed under its row. */
  const [mailboxes, setMailboxes] = useState<number | null>(null)
  const [collections, setCollections] = useState<{ id: number; rows: AccountDetails['collections'] } | null>(null)
  const listMailboxes = (id: number) =>
    engine?.getAccount({ id }).then(
      (a) => setCollections({ id, rows: a.collections }),
      (e) => onNotice({ text: msg('accounts.mailboxes.error', { error: said(e) }), tone: 'error' }),
    )
  // Read again as the account's state changes: signing in and indexing find mailboxes that are new.
  const shown = accounts.find((s) => s.source.id === mailboxes)
  useEffect(() => {
    if (shown) void listMailboxes(shown.source.id)
  }, [engine, shown?.source.id, shown?.state, shown?.signedOut]) // eslint-disable-line react-hooks/exhaustive-deps
  const tick = (id: number, mailbox: string, read: boolean) =>
    engine?.updateAccount({ id, collections: { [mailbox]: read } }).then(
      () => listMailboxes(id),
      (e) => onNotice({ text: msg('settings.error.save', { error: said(e) }), tone: 'error' }),
    )

  const signInCard = (account?: AccountStatus['source']) =>
    engine && (
      <SignInCard
        key={account?.id ?? 'new'}
        t={t}
        engine={engine}
        kinds={kinds}
        account={account}
        actions={actions}
        onNotice={onNotice}
        onSignedIn={(notice) => {
          setCard(null)
          void run(async () => {}, notice)
        }}
        onClose={() => setCard(null)}
      />
    )

  /** The mailboxes of an account, under its row. */
  const under = (id: number) => {
    if (mailboxes !== id || collections?.id !== id) return null
    return (
      <div testId={`mailboxes-${id}`} style={{ display: 'flex', flexDirection: 'column', paddingBottom: SPACE.small }}>
        {collections.rows.map((c) => (
          <div key={c.id} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, minHeight: 30, paddingLeft: PAST_ICON, paddingRight: SPACE.medium }}>
            <Checkbox t={t} testId={`mailbox-${id}-${c.id}`} label={msg('accounts.mailboxes.include', { name: c.name })} checked={c.read} onToggle={() => void tick(id, c.id, !c.read)} />
            <text style={{ color: t.text, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{c.name}</text>
          </div>
        ))}
        <Muted t={t} text={collections.rows.length ? msg('accounts.mailboxes.note') : msg('accounts.mailboxes.none')} />
      </div>
    )
  }

  return (
    <>
      {heading(msg('settings.pane.accounts'), msg('accounts.detail'), (
        <Button t={t} testId="add-account" tone={card === null ? 'primary' : 'plain'} label={msg('accounts.add')} onClick={() => setCard('new')} disabled={!kinds.length || card !== null} />
      ))}
      {accounts.length === 0 && card === null ? (
        <EmptyState t={t} testId="accounts-empty" icon="letter" title={msg('accounts.empty.title')} body={msg('accounts.empty.body')} />
      ) : (
        <virtual-list style={listStyle}>
          {card === 'new' && signInCard()}
          <Card t={t}>
            {accounts.map((s) => {
              const id = s.source.id
              const manifest = kinds.find((k) => k.id === s.source.plugin)
              const again = () => setCard(id)
              return (
                <div key={id} style={{ display: 'flex', flexDirection: 'column' }}>
                  <SourceRow
                    t={t}
                    s={s}
                    warning={s.signedOut}
                    beside={kindName(s.source.plugin, manifest)}
                    detail={accountDetail(s)}
                    state={stateLabel(s)}
                    ask={msg('accounts.remove.ask')}
                    confirming={confirming === id}
                    onCancelRemove={() => onConfirm(null)}
                    onRemove={() => onRemove(s)}
                    menuOpen={menuFor === id}
                    onMenu={(open) => onMenu(open ? id : null)}
                    menu={[
                      { id: `rescan-${id}`, icon: 'refresh', label: msg('folders.menu.indexAgain'), disabled: s.signedOut, run: () => engine && void run(() => engine.rescanSource({ id }), msg('folders.notice.indexingAgain', { name: s.source.name })) },
                      { id: `menu-sign-in-${id}`, icon: 'login-2', label: msg('accounts.signIn.again'), disabled: !manifest, run: again },
                      { id: `menu-mailboxes-${id}`, icon: 'inbox', label: mailboxes === id ? msg('accounts.menu.hideMailboxes') : msg('accounts.menu.mailboxes'), run: () => setMailboxes(mailboxes === id ? null : id) },
                      { id: `remove-${id}`, icon: 'minus-circle', label: msg('common.removeAsk'), tone: 'danger', run: () => onConfirm(id) },
                    ]}
                  >
                    {s.signedOut && card !== id && <Button t={t} testId={`sign-in-${id}`} label={msg('accounts.signIn.again')} onClick={again} disabled={!manifest} />}
                  </SourceRow>
                  {card === id && signInCard(s.source)}
                  {under(id)}
                </div>
              )
            })}
          </Card>
        </virtual-list>
      )}
    </>
  )
}
