import { afterEach, describe, expect, it } from 'bun:test'
import { SOURCE_API } from '@trove/core/source/plugin'
import { FakeEngine, REFUSED_PASSWORD } from '../dev/fake-engine'
import { FIXED_NOW, mount, sleep, until } from '../testing/harness'

let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

const MOD = process.platform === 'darwin' ? 'cmd' : 'ctrl'
type Mounted = Awaited<ReturnType<typeof mount>>

async function setup(options: ConstructorParameters<typeof FakeEngine>[0] = {}, change?: (engine: FakeEngine) => void) {
  const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, ...options })
  change?.(engine)
  const m = await mount({ view: 'sources', pane: 'accounts', engine })
  close = m.close
  await until(() => m.exists('add-account'), Boolean)
  return m
}

const press = (m: Mounted, testId: string) => m.app.getByTestId(testId).click()
const field = (m: Mounted, key: string) => m.app.getByTestId(`account-field-${key}`)
const bullets = (m: Mounted) => m.text('account-field-password')
const accounts = async (m: Mounted) => (await m.engine.status()).sources.filter((s) => s.volume === null)
/** The keys of a text, one at a time, as a person types them. */
const keysOf = (text: string) => [...text].join(' ')

async function choose(m: Mounted, provider: string) {
  await press(m, 'account-preset')
  await until(() => m.exists(`account-preset-${provider}`), Boolean)
  await press(m, `account-preset-${provider}`)
  await until(() => m.exists(`account-preset-${provider}`), (there) => !there)
}
async function openCard(m: Mounted) {
  await until(async () => (await press(m, 'add-account'), m.exists('account-card')), Boolean)
}
/** Waits for the kinds of account: until they are read, Add Account and Sign In Again are drawn but disabled, and a click on one is lost. */
async function kindsRead(m: Mounted) {
  await openCard(m)
  await press(m, 'account-cancel')
  await until(() => m.exists('account-card'), (there) => !there)
}
async function fillIn(m: Mounted, password: string, host: string | null = 'imap.example.org') {
  if (host !== null) await field(m, 'host').fill(host)
  await field(m, 'user').fill('mira@example.org')
  await press(m, 'account-field-password')
  await m.key(keysOf(password))
  await until(() => bullets(m), (s) => s.length === password.length)
}
/** What the engine is given as accounts are added. */
function sentBy(m: Mounted) {
  const sent: Record<string, unknown>[] = []
  const add = m.engine.addAccount.bind(m.engine)
  m.engine.addAccount = (input) => (sent.push(input.fields), add(input))
  return sent
}
async function act(m: Mounted, id: number, item: string) {
  await press(m, `more-${id}`)
  await until(() => m.exists(`${item}-${id}`), Boolean)
  await press(m, `${item}-${id}`)
}

describe('accounts', () => {
  it('has a tab of its own, and keeps folders and accounts apart', async () => {
    const m = await setup({ accounts: true })
    await until(() => m.exists('source-6'), Boolean)
    expect(await m.text('pane-title')).toBe('Accounts')
    expect(await m.exists('source-1')).toBe(false)
    expect(await m.text('source-6')).toContain('Mail (IMAP)')
    expect(await m.text('detail-6')).toBe('12,480 messages and files')
    await press(m, 'tab-sources')
    await until(() => m.exists('source-1'), Boolean)
    expect(await m.exists('source-6')).toBe(false)
  })

  it('says what an account is for while there is none, and adds one', async () => {
    const m = await setup()
    expect(await m.text('accounts-empty')).toContain('Add a mail account')
    await openCard(m)
    expect(await m.text('account-card-title')).toBe('Mail (IMAP)')
    // Nothing is sent before what is required is filled in.
    await press(m, 'account-submit')
    expect(await m.exists('account-error')).toBe(false)
    let answer = () => {}
    m.engine.signInWaits = new Promise((done) => (answer = done))
    await fillIn(m, 'made-up-1')
    await press(m, 'account-submit')
    await until(() => m.text('account-submit'), (s) => s.startsWith('Signing'))
    // An account that is being added is not left half way.
    await press(m, 'account-cancel')
    expect(await m.exists('account-card')).toBe(true)
    answer()
    await until(() => m.exists('source-6'), Boolean)
    expect(await m.exists('account-card')).toBe(false)
    expect(await until(() => m.text('status'), (s) => s.startsWith('Added'))).toBe('Added mira@example.org. Indexing starts now.')
    expect((await accounts(m))[0]!.source.config).toEqual({ settings: { host: 'imap.example.org', port: 993, user: 'mira@example.org' }, collections: {} })
  })

  it('takes a webmail link, and does without one', async () => {
    const m = await setup()
    const sent = sentBy(m)
    await openCard(m)
    expect(await m.exists('account-field-link')).toBe(true)
    expect(await m.text('account-card')).toContain('{mailbox} and {uid}')
    await fillIn(m, 'made-up-1')
    await press(m, 'account-submit')
    await until(() => m.exists('source-6'), Boolean)
    expect(sent[0]).toEqual({ host: 'imap.example.org', port: '993', user: 'mira@example.org', password: 'made-up-1' })

    const link = 'https://mail.example.org/?_mbox={mailbox}&_uid={uid}'
    await openCard(m)
    await fillIn(m, 'made-up-1')
    await field(m, 'link').fill(link)
    await press(m, 'account-submit')
    await until(() => m.exists('source-7'), Boolean)
    expect(sent[1]).toEqual({ host: 'imap.example.org', port: '993', user: 'mira@example.org', password: 'made-up-1', link })

    // Signing in again with the link cleared takes it off the account.
    const settings = async () => (await m.engine.getAccount({ id: 7 })).source.config.settings
    expect((await settings()).link).toBe(link)
    await act(m, 7, 'menu-sign-in')
    await until(() => m.exists('account-card'), Boolean)
    await field(m, 'link').fill('')
    await press(m, 'account-field-password')
    await m.key(keysOf('made-up-2'))
    await until(() => bullets(m), (s) => s.length === 9)
    await press(m, 'account-submit')
    await until(() => m.exists('account-card'), (there) => !there)
    expect(await settings()).toEqual({ host: 'imap.example.org', port: 993, user: 'mira@example.org' })
  })

  const GMAIL = { host: 'imap.gmail.com', port: '993', link: 'https://mail.google.com/mail/u/?authuser={user}#search/rfc822msgid%3A{messageId}' }
  const ROUNDCUBE_LINK = '/?_task=mail&_mbox={mailbox}&_uid={uid}&_action=show'
  const REPLACE = "Replace webmail.example.org at the start of the link with your webmail site's name."
  const linkDetail = (m: Mounted, start: string) => until(() => m.text('account-detail-link'), (s) => s.startsWith(start))

  it('fills in what a preset gives', async () => {
    const m = await setup()
    const sent = sentBy(m)
    await openCard(m)
    await choose(m, 'gmail')
    await fillIn(m, 'made-up-1', null)
    await press(m, 'account-submit')
    await until(() => m.exists('source-6'), Boolean)
    expect(sent).toEqual([{ ...GMAIL, user: 'mira@example.org', password: 'made-up-1' }])
    // An account that is there already is not asked for its provider.
    await act(m, 6, 'menu-sign-in')
    await until(() => m.exists('account-card'), Boolean)
    expect(await m.exists('account-preset')).toBe(false)
  })

  it('takes back what a preset filled in, and keeps what was changed since', async () => {
    const m = await setup()
    const sent = sentBy(m)
    // A refused sign-in leaves the card open, so one card can be sent again and again.
    const typed = { user: 'mira@example.org', password: REFUSED_PASSWORD }
    const send = async () => {
      const before = sent.length
      await press(m, 'account-submit')
      await until(async () => sent.length, (n) => n > before)
      await until(() => m.exists('account-error'), Boolean)
      return sent.at(-1)
    }
    await openCard(m)
    await choose(m, 'gmail')
    await fillIn(m, REFUSED_PASSWORD, null)
    expect(await send()).toEqual({ ...GMAIL, ...typed })
    await choose(m, 'other')
    // Without a server there is nothing to send.
    await until(() => m.exists('account-error'), (there) => !there)
    await press(m, 'account-submit')
    await sleep(50)
    expect(sent).toHaveLength(1)
    await field(m, 'host').fill('imap.example.org')
    expect(await send()).toEqual({ host: 'imap.example.org', port: '993', ...typed })

    // What was typed over a preset stays when it is taken back.
    await choose(m, 'gmail')
    await field(m, 'host').fill('imap.acme.example')
    await choose(m, 'other')
    expect(await send()).toEqual({ host: 'imap.acme.example', port: '993', ...typed })

    // From one preset to another, the first one's server does not stay.
    await choose(m, 'gmail')
    await choose(m, 'roundcube')
    await linkDetail(m, REPLACE)
    await field(m, 'link').fill('')
    await linkDetail(m, 'Optional.')
    await press(m, 'account-submit')
    await sleep(50)
    expect(sent).toHaveLength(3)
  })

  it('waits for the site of a Roundcube link', async () => {
    const m = await setup()
    const sent = sentBy(m)
    await openCard(m)
    await choose(m, 'roundcube')
    expect(await linkDetail(m, 'Replace')).toBe(REPLACE)
    await fillIn(m, 'made-up-1')
    await m.key('enter')
    await press(m, 'account-submit')
    // A change past the site leaves the site to be replaced.
    await field(m, 'link').fill(`https://webmail.example.org/mail${ROUNDCUBE_LINK}`)
    await press(m, 'account-submit')
    await sleep(50)
    expect(await m.text('account-detail-link')).toBe(REPLACE)
    expect(sent).toEqual([])
    const link = `https://post.acme.example${ROUNDCUBE_LINK}`
    await field(m, 'link').fill(link)
    await linkDetail(m, 'Optional.')
    await press(m, 'account-submit')
    await until(() => m.exists('source-6'), Boolean)
    expect(sent).toEqual([{ host: 'imap.example.org', port: '993', user: 'mira@example.org', password: 'made-up-1', link }])
  })

  it('fills in the server and the link of Purelymail, with no site to replace', async () => {
    const m = await setup()
    const sent = sentBy(m)
    await openCard(m)
    await choose(m, 'purelymail')
    expect(await m.text('account-preset')).toBe('Purelymail')
    expect(await m.text('account-detail-link')).toStartWith('Optional.')
    await fillIn(m, 'made-up-1', null)
    await press(m, 'account-submit')
    await until(() => m.exists('source-6'), Boolean)
    expect(sent).toEqual([{ host: 'imap.purelymail.com', port: '993', link: `https://inbox.purelymail.com${ROUNDCUBE_LINK}`, user: 'mira@example.org', password: 'made-up-1' }])
  })

  const menuOpen = (m: Mounted, open: boolean) => until(() => m.exists('account-preset-other'), (there) => there === open)

  it('reaches the provider by Tab, before the fields, and chooses by the keys', async () => {
    const m = await setup()
    const sent = sentBy(m)
    await openCard(m)
    expect(await m.text('account-preset')).toBe('Other')
    // Server has the keys as the card opens. Back from it is the provider, whose menu opens at what is chosen.
    await m.key('shift-tab')
    await m.key('enter')
    await menuOpen(m, true)
    // Up from Other: Yahoo, Roundcube.
    for (const key of ['up', 'up', 'enter']) await m.key(key)
    await menuOpen(m, false)
    expect(await m.text('account-preset')).toBe('Roundcube')
    await linkDetail(m, 'Replace')
    // The provider has the keys again, and Space opens it too. Down past Yahoo and Other to the top: Fastmail, Gmail.
    await m.key('space')
    await menuOpen(m, true)
    for (const key of ['down', 'down', 'down', 'down', 'enter']) await m.key(key)
    await menuOpen(m, false)
    expect(await m.text('account-preset')).toBe('Gmail')
    // On past Server and Port to the user name.
    for (let i = 0; i < 3; i++) await m.key('tab')
    await m.key(keysOf('mira'))
    await m.key('tab')
    await m.key(keysOf('made-up-1'))
    await until(() => bullets(m), (s) => s.length === 9)
    await m.key('enter')
    await until(() => m.exists('source-6'), Boolean)
    expect(sent).toEqual([{ ...GMAIL, user: 'mira', password: 'made-up-1' }])
  })

  it('leaves the provider as it was on Escape, and the card open', async () => {
    const m = await setup()
    await openCard(m)
    await choose(m, 'gmail')
    await m.key('enter')
    await menuOpen(m, true)
    await m.key('down')
    await m.key('escape')
    await menuOpen(m, false)
    expect(await m.exists('account-card')).toBe(true)
    expect(await m.text('account-preset')).toBe('Gmail')
    // The keys are back on the provider: Return opens it at Gmail, and the next one down is iCloud.
    for (const key of ['enter', 'down', 'enter']) await m.key(key)
    await until(() => m.text('account-preset'), (s) => s === 'iCloud')
    // With the menu closed, Escape closes the card.
    await m.key('escape')
    await until(() => m.exists('account-card'), (there) => !there)
  })

  it('keeps the card and what was typed when the sign-in is refused', async () => {
    const m = await setup()
    await openCard(m)
    await fillIn(m, REFUSED_PASSWORD)
    await m.key('enter')
    expect(await until(() => m.exists('account-error').then((on) => (on ? m.text('account-error') : '')), Boolean)).toBe("Couldn't sign in: the server refused the user name or password (Invalid credentials)")
    expect(await bullets(m)).toBe('•'.repeat(REFUSED_PASSWORD.length))
    expect(await accounts(m)).toEqual([])
    // One character taken off, and it goes in: the rest was kept.
    await press(m, 'account-field-password')
    await m.key('backspace')
    await press(m, 'account-submit')
    await until(() => m.exists('source-6'), Boolean)
  })

  it('draws a secret as bullets and names it nowhere, not even where the server repeats it', async () => {
    const m = await setup({}, (engine) => {
      engine.addAccount = async (input) => {
        throw new Error(`LOGIN mira ${input.fields.password} rejected`)
      }
    })
    await openCard(m)
    await fillIn(m, 'qzx7')
    expect(await bullets(m)).toBe('••••')
    const box = await field(m, 'password').element()
    expect(JSON.stringify(box)).not.toContain('qzx7')
    await press(m, 'account-submit')
    expect(await until(() => m.exists('account-error').then((on) => (on ? m.text('account-error') : '')), Boolean)).toBe("Couldn't sign in: LOGIN mira ••• rejected")
    expect(await m.text('settings-root')).not.toContain('qzx7')
  })

  it('takes characters, Backspace and paste in a secret, and lets none of it out', async () => {
    const m = await setup()
    let sent: unknown
    const add = m.engine.addAccount.bind(m.engine)
    m.engine.addAccount = (input) => ((sent = input.fields.password), add(input))
    await openCard(m)
    await fillIn(m, 'abc')
    await m.key('shift-d space')
    await until(() => bullets(m), (s) => s === '•••••')
    await m.key('backspace')
    await until(() => bullets(m), (s) => s === '••••')
    m.calls.clipboard = 'pasted é\n'
    await m.key(`${MOD}-v`)
    await until(() => bullets(m), (s) => s === '•'.repeat(12))
    await m.key(`${MOD}-a ${MOD}-c ${MOD}-x left delete`)
    expect(m.calls.copy).toEqual([])
    expect(await bullets(m)).toBe('•'.repeat(12))
    await m.key('enter')
    await until(() => m.exists('source-6'), Boolean)
    expect(sent).toBe('abcDpasted é')

    // The command key with Backspace takes all of it.
    await openCard(m)
    expect(await bullets(m)).toBe('')
    await press(m, 'account-field-password')
    await m.key('a b c')
    await until(() => bullets(m), (s) => s === '•••')
    await m.key(`${MOD}-backspace`)
    await until(() => bullets(m), (s) => s === '')
  })

  it('forgets what was typed when the card is closed', async () => {
    const m = await setup()
    await openCard(m)
    await fillIn(m, 'made-up-1')
    await m.key('escape')
    await until(() => m.exists('account-card'), (there) => !there)
    await openCard(m)
    expect(await bullets(m)).toBe('')
    await press(m, 'account-cancel')
    await until(() => m.exists('accounts-empty'), Boolean)
  })

  it('asks for the kind first where there are several, and draws the fields of a plugin it has no words for', async () => {
    const m = await setup({}, (engine) => {
      engine.kinds = [...engine.kinds, { id: 'notes', name: 'Notes', api: SOURCE_API, watches: false, fields: [{ key: 'user', type: 'text', label: 'Member' }, { key: 'shared', type: 'toggle', label: 'Shared notes too' }] }]
    })
    await openCard(m)
    expect(await m.exists('account-field-host')).toBe(false)
    await press(m, 'account-kind-notes')
    await until(() => m.exists('account-field-shared'), Boolean)
    expect(await m.text('account-card')).toContain('Shared notes too')
    expect(await m.exists('account-field-password')).toBe(false)
    await field(m, 'user').fill('mira')
    await press(m, 'account-field-shared')
    await press(m, 'account-submit')
    await until(() => m.exists('source-6'), Boolean)
    expect((await accounts(m))[0]!.source).toMatchObject({ plugin: 'notes', config: { settings: { user: 'mira', shared: true } } })
  })

  it('selects and clears a mailbox at once', async () => {
    const m = await setup({ accounts: true })
    await until(() => m.exists('source-6'), Boolean)
    const read = async (name: string) => (await m.engine.getAccount({ id: 6 })).collections.find((c) => c.id === name)!.read
    await act(m, 6, 'menu-mailboxes')
    await until(() => m.exists('mailbox-6-Newsletters'), Boolean)
    expect([await read('Newsletters'), await read('Junk')]).toEqual([true, false])
    await press(m, 'mailbox-6-Newsletters')
    await until(() => read('Newsletters'), (on) => !on)
    await press(m, 'mailbox-6-Junk')
    await until(() => read('Junk'), Boolean)
    // Once more, from what the view was told of the first press.
    await sleep(50)
    await press(m, 'mailbox-6-Newsletters')
    await until(() => read('Newsletters'), Boolean)
    await act(m, 6, 'menu-mailboxes')
    await until(() => m.exists('mailboxes-6'), (there) => !there)
  })

  it('says that an account is signed out, and signs in again from its row', async () => {
    const m = await setup({ accounts: true })
    await until(() => m.exists('sign-in-7'), Boolean)
    await kindsRead(m)
    expect(await m.exists('sign-in-6')).toBe(false)
    expect(await m.text('state-7')).toBe('Signed out')
    expect([await m.exists('warning-7'), await m.exists('warning-6')]).toEqual([true, false])
    expect(await m.text('detail-7')).toBe('Signed out. Sign in again to index new messages.')
    await press(m, 'sign-in-7')
    await until(() => m.exists('account-card'), Boolean)
    expect(await m.text('account-card-title')).toBe('Sign in to office@example.com again')
    expect(await bullets(m)).toBe('')
    // The secret has the keys: it is all there is to type.
    await m.key(keysOf('made-up-2'))
    await until(() => bullets(m), (s) => s.length === 9)
    await m.key('enter')
    await until(() => m.text('state-7'), (s) => s === 'Up to date')
    expect(await m.exists('account-card')).toBe(false)
    expect(await m.exists('sign-in-7')).toBe(false)
    expect((await m.engine.getAccount({ id: 7 })).source.config.settings).toEqual({ host: 'mail.example.com', port: 993, user: 'office@example.com' })
  })

  it('indexes an account again, and removes it only after confirming', async () => {
    const m = await setup({ accounts: true })
    await until(() => m.exists('source-6'), Boolean)
    await act(m, 6, 'rescan')
    await until(async () => m.engine.rescanned, (ids) => ids.length === 1)
    await act(m, 6, 'remove')
    expect(await until(() => m.exists('ask-remove-6').then((on) => (on ? m.text('ask-remove-6') : '')), Boolean)).toBe('Remove from Trove? The account is no longer searched. Nothing in its mailboxes is changed.')
    await press(m, 'cancel-remove-6')
    await until(() => m.exists('confirm-remove-6'), (there) => !there)
    expect(await accounts(m)).toHaveLength(2)
    await act(m, 6, 'remove')
    await until(() => m.exists('confirm-remove-6'), Boolean)
    await press(m, 'confirm-remove-6')
    await until(() => m.exists('source-6'), (there) => !there)
    expect((await accounts(m)).map((s) => s.source.id)).toEqual([7])
    expect(await until(() => m.text('status'), (s) => s.startsWith('Removed'))).toBe('Removed sam@example.org. The account itself is not changed.')
  })

  it('reaches every control by Tab', async () => {
    const m = await setup({ accounts: true })
    await until(() => m.exists('sign-in-7'), Boolean)
    await kindsRead(m)
    // One key to a call: a burst goes to what had the keys when the view was last drawn.
    /** Tabs from the field above the panes and presses what has the keys, until `done`. */
    const tabTo = async (steps: number, key?: string) => {
      await press(m, 'find-setting')
      for (let i = 0; i < steps; i++) await m.key('tab')
      if (key) await m.key(key)
    }
    // Add Account, then the first account's menu, then the second's Sign In Again and menu.
    await tabTo(2, 'enter')
    await until(() => m.exists('menu-sign-in-6'), Boolean)
    await m.key('escape')
    await tabTo(4, 'enter')
    await until(() => m.exists('menu-sign-in-7'), Boolean)
    await m.key('escape')
    await tabTo(1, 'enter')
    await until(() => m.exists('account-card'), Boolean)
    // Server has the keys as the card opens; Port, User name and Password follow.
    await m.key(keysOf('host'))
    for (const key of ['tab', 'tab']) await m.key(key)
    await m.key(keysOf('mira'))
    await m.key('tab')
    await m.key(keysOf(REFUSED_PASSWORD))
    await until(() => bullets(m), (s) => s.length === REFUSED_PASSWORD.length)
    // The webmail link, Cancel, then Sign In.
    for (const key of ['tab', 'tab', 'tab', 'enter']) await m.key(key)
    await until(() => m.exists('account-error'), Boolean)
    await press(m, 'account-field-password')
    for (const key of ['tab', 'tab', 'enter']) await m.key(key)
    await until(() => m.exists('account-card'), (there) => !there)
    await tabTo(3, 'enter')
    expect(await until(() => m.exists('account-card-title').then((on) => (on ? m.text('account-card-title') : '')), Boolean)).toContain('office@example.com')
    await m.key('escape')
    // The mailboxes come after the menu of their account.
    await act(m, 6, 'menu-mailboxes')
    await until(() => m.exists('mailbox-6-INBOX'), Boolean)
    await tabTo(3, 'enter')
    await until(async () => (await m.engine.getAccount({ id: 6 })).collections[0]!.read, (on) => !on)
  })

  it('is found by words for it in the search of Settings', async () => {
    const m = await setup()
    for (const [word, title] of [['imap', 'Add an account'], ['inbox', 'Mailboxes to index'], ['signed out', 'Sign in to an account again']] as const) {
      await m.app.getByTestId('find-setting').fill(word)
      expect(await until(() => m.exists('found-0').then((on) => (on ? m.text('found-0') : '')), (s) => s.includes(title))).toContain('Accounts')
    }
  })

  it('can be in a context', async () => {
    const m = await setup({ accounts: true })
    await m.engine.saveContext({ name: 'Mail', sourceIds: [1, 6] })
    await press(m, 'tab-contexts')
    await until(() => m.exists('context-name'), Boolean)
    await m.engine.saveContext({ name: 'Office', sourceIds: [7] })
    for (let i = 0; i < 2; i++) await m.app.getByTestId('sources-view').wheel(0, -20000)
    await until(() => m.exists('pick-6'), Boolean)
    await press(m, 'pick-6')
    await m.app.getByTestId('context-name').fill('Letters')
    await press(m, 'create-context')
    await until(() => m.exists('context-5'), Boolean)
    expect(await m.text('context-5')).toContain('sam@example.org')
    expect(await m.text('context-3')).toContain('Documents, sam@example.org')
  })
})
