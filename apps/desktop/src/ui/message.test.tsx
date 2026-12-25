/** Reading a message in the panel, through the harness: what is shown, the keys, and the ways out. */
import { afterEach, describe, expect, it } from 'bun:test'
import { MAIL_MESSAGES, REMOTE_MESSAGES, REPLY } from '../dev/fake-corpus'
import { caps, MAC, mailAppLink } from '../platform'
import { FIXED_NOW, mount, QUICK_SEARCH, until } from '../testing/harness'
import { FakeEngine, type FakeEngineOptions } from '../dev/fake-engine'

type Mounted = Awaited<ReturnType<typeof mount>>
let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

const CMD = MAC ? 'cmd' : 'ctrl'
const [quote, diary, test] = MAIL_MESSAGES as [(typeof MAIL_MESSAGES)[0], (typeof MAIL_MESSAGES)[0], (typeof MAIL_MESSAGES)[0]]
const settled = (s: string) => /keyword \+ semantic/.test(s) && !/pending/.test(s)

/** The panel with the results of `query`, and the row of `title` selected. */
async function found(query: string, title: string, change?: (engine: FakeEngine) => void, more?: FakeEngineOptions) {
  const engine = new FakeEngine({ now: FIXED_NOW, latency: { keyword: 0, hybrid: 0 }, accounts: true, remoteAccount: true, ...more })
  change?.(engine)
  const { hits } = await engine.search({ query, limit: 200 })
  const at = hits.findIndex((h) => h.title === title)
  expect(at).toBeGreaterThanOrEqual(0)
  const m = await mount({ engine, searchDelays: QUICK_SEARCH })
  close = m.close
  await m.input.fill(query)
  await until(() => m.text('meta'), settled)
  for (let i = 0; i < at; i++) await m.key('down')
  await until(() => m.text('preview-title'), (s) => s === title)
  return Object.assign(m, { at, hits })
}
const opened = (m: Mounted, id = 'message-text') => until(() => m.exists(id), Boolean)
const back = async (m: Mounted) => {
  await until(() => m.exists('message'), (is) => !is)
  await until(() => m.exists('preview-title'), Boolean)
}

describe('reading a message', () => {
  it('opens with Enter in place of the results, shows who, when and the text, and Esc goes back to the same row', async () => {
    const m = await found('borewell', quote.title)
    await m.key('enter')
    await opened(m)
    expect(await m.exists('results')).toBe(false)
    expect(await m.exists('preview')).toBe(false)
    expect(await m.text('message-subject')).toBe(quote.title)
    expect(await m.text('message-from')).toBe('Priya Nair')
    expect(await m.text('message-from-address')).toBe('priya@example.org')
    expect(await m.text('message-to')).toBe('Sam Okafor and Tom Reyes')
    expect(await m.text('message-date')).toMatch(/^2[123] Nov 2026, \d\d:\d\d$/)
    // It is in two mailboxes beside the one its result names.
    expect(await m.text('message-mailboxes')).toBe('Inbox, Projects/Borewell and Suppliers')
    expect(await m.text('message-text')).toBe(quote.text)
    expect(await m.exists('message-truncated')).toBe(false)
    expect([await m.text('attachment-name-0'), await m.text('attachment-size-0'), await m.text('attachment-name-1')]).toEqual(['Pump quote 2026-118.pdf', '248 KB', 'Supplier comparison.xlsx'])
    // It counts as an open, as a file does, and nothing has left the panel.
    expect(await m.engine.recentSearches({})).toEqual(['borewell'])
    expect((await m.engine.recentOpens({})).map((h) => h.title)).toEqual([quote.title])
    expect([m.calls.browse, m.calls.dismiss]).toEqual([[], 0])

    await m.key('escape')
    await back(m)
    expect(await m.text('preview-title')).toBe(quote.title)
    expect(m.engine.calls.at(-1)?.query).toBe('borewell')
    // The field has the keys again: the next Esc clears it.
    await m.key('escape')
    await until(() => m.exists('recent'), Boolean)
    expect(m.calls.dismiss).toBe(0)
  })

  it('goes back by a click on Back, on a tab or into the field', async () => {
    const m = await found('borewell', test.title)
    expect(m.at).toBeGreaterThan(0)
    const open = async () => {
      await m.key('enter')
      await opened(m)
    }
    await open()
    await m.app.getByTestId('message-back').click()
    await back(m)
    expect(await m.text('preview-title')).toBe(test.title)
    await open()
    await m.input.click()
    await back(m)
    await open()
    await m.app.getByTestId('kind-all').click()
    await until(() => m.exists('message'), (is) => !is)
  })

  it('is left when the panel is shown again, which has the keys in its field', async () => {
    const m = await found('borewell', quote.title)
    await m.key('enter')
    await opened(m)
    m.summon()
    await back(m)
    await m.key('x')
    await until(async () => m.engine.calls.at(-1)?.query, (q) => q === 'x')
  })

  it('comes back to results that were scrolled where they were', async () => {
    const m = await found('borewell', quote.title, (engine) => {
      const search = engine.search.bind(engine)
      // The message far down a long list.
      engine.search = async (input) => {
        const mail = (await search(input)).hits.find((h) => h.title === quote.title)!
        const res = await search({ ...input, query: 'budget' })
        return { ...res, hits: [...res.hits.slice(0, 60), mail, ...res.hits.slice(60, 100)] }
      }
    })
    const top = async () => (await m.app.getByTestId(`row-${m.at}`).bounds()).y
    const before = await top()
    await m.key('enter')
    await opened(m)
    await m.key('escape')
    await back(m)
    await until(() => m.exists(`row-${m.at}`), Boolean)
    expect(await until(top, (y) => Math.abs(y - before) < 1)).toBeCloseTo(before, 0)
    expect(await m.text('preview-title')).toBe(quote.title)
  })

  it('shows what the result knows at once, and the rest when it is read', async () => {
    let answer = () => {}
    const m = await found('borewell', quote.title, (engine) => {
      const read = engine.getMessage.bind(engine)
      engine.getMessage = async (input) => (await new Promise<void>((done) => (answer = done)), read(input))
    })
    await m.key('enter')
    await opened(m, 'message')
    expect([await m.text('message-subject'), await m.text('message-from')]).toEqual([quote.title, 'Priya Nair'])
    expect(await m.exists('message-text')).toBe(false)
    answer()
    await opened(m)
  })

  it('says why a message could not be read, and Esc still goes back', async () => {
    const m = await found('borewell', quote.title, (engine) => void (engine.getMessage = async () => Promise.reject(new Error('no message with id 9'))))
    await m.key('enter')
    await opened(m, 'message-error')
    expect(await m.text('message-error')).toBe("Couldn't open the message: no message with id 9")
    await m.key('escape')
    await back(m)
  })

  it('scrolls a long one with the keys, names a few of many people, and says that there is more of it', async () => {
    const m = await found('borewell', diary.title)
    await m.key('enter')
    await opened(m)
    expect(await m.text('message-to')).toBe('Sam Okafor, Priya Nair, Mira Holm and 9 more')
    expect(await m.exists('message-mailboxes')).toBe(false)
    expect(await m.text('message-truncated')).toBe('This message is longer than what is shown here.')
    const top = async () => (await m.app.getByTestId('message-text').bounds()).y
    const start = await top()
    await m.key('down')
    const line = await until(top, (y) => y < start)
    await m.key('pagedown')
    const page = await until(top, (y) => y < line - 100)
    await m.key('pageup')
    await until(top, (y) => y > page)
    await m.key('end')
    const end = await until(top, (y) => y < page - 1000)
    // There is nothing past the end.
    await m.key('down')
    expect(await top()).toBe(end)
    await m.key('home')
    await until(top, (y) => y === start)
  })
})

describe('the web addresses in a message', () => {
  const [seal, guide] = ['https://pumps.example.com/parts/seal-kit?size=50', REPLY.text.split('\n').find((line) => line.endsWith('.pdf'))!]
  const reply = async () => {
    const m = await found('handpump', REPLY.title, undefined, { mail: [REPLY] })
    await m.key('enter')
    await opened(m)
    return m
  }

  it('are links, opened with Tab and Enter or a click, and nothing but a web page is one', async () => {
    const m = await reply()
    expect([await m.text('message-link-0'), await m.text('message-link-1')]).toEqual([seal, guide])
    // The address of a file server is text like the words around it.
    expect(await m.exists('message-link-2')).toBe(false)
    expect(await m.text('message-text')).toContain('ftp://files.example.com/price-list,')
    // From the text, Tab goes from link to link.
    await m.key('tab')
    await m.key('enter')
    await until(async () => m.calls.browse.length, (n) => n === 1)
    await m.key('tab')
    await m.key('enter')
    await until(async () => m.calls.browse.length, (n) => n === 2)
    await m.app.getByTestId('message-link-0').click()
    await until(async () => m.calls.browse.length, (n) => n === 3)
    expect(m.calls.browse).toEqual([seal, guide, seal])
    // The panel makes way for the browser, as it does for a file that is opened.
    expect(m.calls.dismiss).toBe(3)
  })

  it('stand in the line they were written in, and one longer than the line is cut short of its end', async () => {
    const m = await reply()
    const [text, first, long] = await Promise.all(['message-text', 'message-link-0', 'message-link-1'].map((id) => m.app.getByTestId(id).bounds()))
    // After "The seal kit is at", not on a line of its own.
    expect(first!.x).toBeGreaterThan(text!.x + 50)
    expect(first!.height).toBeLessThanOrEqual(22)
    expect(long!.x).toBeCloseTo(text!.x, 0)
    expect(long!.x + long!.width).toBeLessThanOrEqual(text!.x + text!.width + 1)
    expect(long!.height).toBeLessThanOrEqual(22)
  })

  it('leave the arrows to the text while one of them has the keys', async () => {
    const m = await found('handpump', REPLY.title, undefined, { mail: [{ ...REPLY, text: `${REPLY.text}\n\n${diary.text}` }] })
    await m.key('enter')
    await opened(m)
    const top = async () => (await m.app.getByTestId('message-text').bounds()).y
    const start = await top()
    await m.key('tab')
    await m.key('down')
    await until(top, (y) => y < start)
    // The link still has them.
    await m.key('enter')
    await until(async () => m.calls.browse.length, (n) => n === 1)
    expect(m.calls.browse).toEqual([seal])
  })
})

describe('what a message quotes', () => {
  const old = 'https://pumps.example.com/parts/old-seal-kit'
  const label = (shown: boolean) => caps(shown ? 'Hide Quoted Text' : 'Show Quoted Text')

  it('is hidden until it is asked for, by its button, its key or the menu, and its links open too', async () => {
    const m = await found('handpump', REPLY.title, undefined, { mail: [REPLY] })
    await m.key('enter')
    await opened(m)
    await until(() => m.exists('message-quoted-toggle'), Boolean)
    expect([await m.text('message-quoted-toggle'), await m.exists('message-quoted')]).toEqual([label(false), false])
    expect(await m.text('message-text')).not.toContain('Do you have the seal kit')
    // Past the two links of the text, Tab is on the button.
    for (let i = 0; i < 3; i++) await m.key('tab')
    await m.key('enter')
    await until(() => m.exists('message-quoted'), Boolean)
    expect(await m.text('message-quoted')).toContain('> Do you have the seal kit for the handpump? The old one is listed at')
    expect(await m.text('message-quoted-toggle')).toBe(label(true))
    // The link in it comes after the button.
    await m.key('tab')
    await m.key('enter')
    await until(async () => m.calls.browse.length, (n) => n === 1)
    expect(m.calls.browse).toEqual([old])

    // Hidden under the link that has the keys, it leaves them with the text: the menu still opens.
    await m.key(`${CMD}-'`)
    await until(() => m.exists('message-quoted'), (is) => !is)
    expect(await m.exists('message')).toBe(true)
    // The key of the system's cancel command is none of the view's, and the Escape a Mac adds to it goes nowhere.
    await m.key(`${CMD}-.`)
    expect([await m.exists('message'), await m.exists('message-quoted')]).toEqual([true, false])
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-quoted'), Boolean)
    expect(await m.exists('action-quoted-icon')).toBe(true)
    await m.app.getByTestId('action-quoted').click()
    await until(() => m.exists('message-quoted'), Boolean)
    await m.app.getByTestId('message-quoted-toggle').click()
    await until(() => m.exists('message-quoted'), (is) => !is)
  })

  it('comes into view, as a link does, when Tab reaches its button below the end of what shows', async () => {
    const m = await found('handpump', REPLY.title, undefined, { mail: [{ ...REPLY, text: `${Array.from({ length: 60 }, (_, i) => `Part ${i + 1} is in stock.`).join('\n')}\n\n${REPLY.text}` }] })
    await m.key('enter')
    await opened(m)
    await until(() => m.exists('message-quoted-toggle'), Boolean)
    const shows = (id: string) => async () => {
      const [room, part] = await Promise.all(['message-body', id].map((of) => m.app.getByTestId(of).bounds()))
      return part!.y >= room!.y && part!.y + part!.height <= room!.y + room!.height
    }
    expect([await shows('message-link-0')(), await shows('message-quoted-toggle')()]).toEqual([false, false])
    await m.key('tab')
    await until(shows('message-link-0'), Boolean)
    expect(await shows('message-quoted-toggle')()).toBe(false)
    await m.key('tab')
    await m.key('tab')
    await until(shows('message-quoted-toggle'), Boolean)
  })

  it('has no button in a message that quotes nothing, or while its account does not answer', async () => {
    let asked = 0
    const counted = (fail: boolean) => (engine: FakeEngine) => {
      const read = engine.getMessage.bind(engine)
      engine.getMessage = async (input) => {
        if (!input.quoted) return read(input)
        try {
          if (fail) throw new Error('sam@example.org cannot be reached now')
          return await read(input)
        } finally {
          asked++
        }
      }
    }
    for (const [title, fail] of [[quote.title, false], [REPLY.title, true]] as const) {
      asked = 0
      const m = await found(title === quote.title ? 'borewell' : 'handpump', title, counted(fail), { mail: [REPLY] })
      await m.key('enter')
      await opened(m)
      await until(async () => asked, (n) => n === 1)
      await m.key(`${CMD}-k`)
      await until(() => m.exists('action-back'), Boolean)
      expect([await m.exists('message-quoted-toggle'), await m.exists('action-quoted'), await m.exists('message-error')]).toEqual([false, false, false])
      await close!()
    }
  })
})

describe('what came with a message', () => {
  it('is reached with the arrows and with Tab, and opened with Enter or a click', async () => {
    const m = await found('borewell', quote.title)
    await m.key('enter')
    await opened(m, 'attachment-1')
    // Past the end of the text, down goes on to the files.
    await m.key('end')
    await m.key('down')
    await m.key('down')
    await m.key('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(m.calls.open[0]).toEndWith('/Supplier comparison.xlsx')
    await m.key('up')
    await m.key('enter')
    await until(async () => m.calls.open.length, (n) => n === 2)
    expect(m.calls.open[1]).toEndWith('/Pump quote 2026-118.pdf')
    // From the first one up to the text, and by Tab to the first again.
    await m.key('up')
    await m.key('tab')
    await m.key('enter')
    await until(async () => m.calls.open.length, (n) => n === 3)
    expect(m.calls.open[2]).toEndWith('/Pump quote 2026-118.pdf')
    await m.app.getByTestId('attachment-1').click()
    await until(async () => m.calls.open.length, (n) => n === 4)
    expect(m.calls.open[3]).toEndWith('/Supplier comparison.xlsx')
  })

  it('is shown in its folder and not opened when opening it would run it', async () => {
    const m = await found('borewell', quote.title, (engine) => void (engine.getAccountFile = async () => ({ path: '/data/opened/quote.command', size: 1 })))
    await m.key('enter')
    await opened(m, 'attachment-0')
    await m.app.getByTestId('attachment-0').click()
    await until(async () => m.calls.reveal.length, (n) => n === 1)
    expect(m.calls.open).toEqual([])
    expect(await m.exists('message')).toBe(true)
  })

  it('opens as before from the results, and shows the message it came with', async () => {
    const file = quote.files![1]!
    const m = await found('comparison', file.name)
    await m.key('enter')
    await until(async () => m.calls.open.length, (n) => n === 1)
    expect(await m.exists('message')).toBe(false)
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-message'), Boolean)
    await m.app.getByTestId('action-message').click()
    await opened(m)
    expect(await m.text('message-subject')).toBe(quote.title)
    await m.key('escape')
    await back(m)
    expect(await m.text('preview-title')).toBe(file.name)
    await m.key(`${CMD}-shift-m`)
    await opened(m)
  })
})

describe('the ways out of a message', () => {
  const mail = mailAppLink(quote.link!)
  for (const [id, shortcut, does] of [
    ['action-mail-app', 'o', { browse: [mail], copy: [], dismiss: 1 }],
    ['action-browser', 'shift-o', { browse: [quote.webLink!], copy: [], dismiss: 1 }],
    ['action-copy', 'shift-c', { browse: [], copy: [quote.webLink!], dismiss: 0 }],
  ] as const) {
    for (const reading of [true, false]) {
      it(`${id} runs from the menu and by its key, ${reading ? 'in the message' : 'in the results'}`, async () => {
        const m = await found('borewell', quote.title)
        if (reading) {
          await m.key('enter')
          await opened(m)
        }
        const did = () => ({ browse: [...m.calls.browse], copy: [...m.calls.copy], dismiss: m.calls.dismiss })
        await m.key(`${CMD}-${shortcut}`)
        await until(async () => did(), (d) => d.browse.length + d.copy.length === 1)
        expect(did()).toEqual({ browse: [...does.browse], copy: [...does.copy], dismiss: does.dismiss })
        await m.key(`${CMD}-k`)
        await until(() => m.exists(id), Boolean)
        await m.app.getByTestId(id).click()
        await until(async () => did(), (d) => d.browse.length + d.copy.length === 2)
        expect(did()).toEqual({ browse: [...does.browse, ...does.browse], copy: [...does.copy, ...does.copy], dismiss: does.dismiss * 2 })
      })
    }
  }

  it('are left out where they cannot work, and copying takes the address of the mail app when there is no page', async () => {
    const m = await found('borewell', test.title)
    const ways = async () => Promise.all(['action-mail-app', 'action-browser', 'action-copy'].map((id) => m.exists(id)))
    await m.key('enter')
    await opened(m)
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-back'), Boolean)
    expect(await ways()).toEqual([false, false, false])
    // Nor do their keys do anything.
    await m.key('escape')
    await m.key(`${CMD}-o`)
    await m.key(`${CMD}-shift-o`)
    await m.key('escape')
    await back(m)
    expect([m.calls.browse, m.calls.dismiss]).toEqual([[], 0])
    await close!()

    const long = await found('borewell', diary.title)
    await long.key('enter')
    await opened(long)
    await long.key(`${CMD}-k`)
    await until(() => long.exists('action-back'), Boolean)
    expect([await long.exists('action-mail-app'), await long.exists('action-browser')]).toEqual([true, false])
    await long.app.getByTestId('action-copy').click()
    await until(async () => long.calls.copy, (c) => c.length === 1)
    expect(long.calls.copy).toEqual([mailAppLink(diary.link!)])
    close = long.close
  })

  it('have an icon each, in the menu of the results and in that of the message', async () => {
    const m = await found('borewell', quote.title)
    const icons = (ids: string[]) => Promise.all(ids.map((id) => m.exists(`${id}-icon`)))
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-open'), Boolean)
    const listed = ['action-open', 'action-reveal', 'action-mail-app', 'action-browser', 'action-copy', ...(MAC ? ['action-quicklook'] : []), 'action-sources']
    expect(await icons(listed)).toEqual(listed.map(() => true))
    await m.key('escape')
    await m.key('enter')
    await opened(m)
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-back'), Boolean)
    const read = ['action-mail-app', 'action-browser', 'action-copy', 'action-back', 'action-sources']
    expect(await icons(read)).toEqual(read.map(() => true))
  })

  it('are none of them what Enter does: the menu has to be opened first, and the arrows go through it', async () => {
    const m = await found('borewell', quote.title)
    await m.key('enter')
    await opened(m)
    await m.key('enter')
    expect(m.calls.browse).toEqual([])
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-browser'), Boolean)
    await m.key('down')
    await m.key('enter')
    await until(async () => m.calls.browse.length, (n) => n === 1)
    expect(m.calls.browse).toEqual([quote.webLink!])
    // The menu is closed by Esc before the message is.
    await m.key(`${CMD}-k`)
    await until(() => m.exists('action-back'), Boolean)
    await m.key('escape')
    await until(() => m.exists('action-back'), (is) => !is)
    expect(await m.exists('message')).toBe(true)
  })

  it('Tab goes through every control and round again', async () => {
    const m = await found('borewell', quote.title)
    await m.key('enter')
    await opened(m, 'attachment-1')
    // From the text through the two files and Back to Actions.
    for (let i = 0; i < 4; i++) await m.key('tab')
    await m.key('enter')
    await until(() => m.exists('action-back'), Boolean)
    expect(m.calls.browse).toEqual([])
    await m.key('escape')
    await until(() => m.exists('action-back'), (is) => !is)
    // The text has the keys again: back past Actions, round the end, to Back.
    for (let i = 0; i < 2; i++) await m.key('shift-tab')
    await m.key('enter')
    await back(m)
  })
})

describe('a message of another device', () => {
  const glaze = REMOTE_MESSAGES[0]!
  const file = glaze.files![0]!
  const away = (m: Mounted) => void (m.engine.p2p.peers[0]!.connected = false)

  it('is read from that device in the same view, and has the same ways out', async () => {
    const m = await found('glaze', glaze.title)
    expect(await m.text('preview')).toContain('On Studio Mac. Trove reads it from there when you open it.')
    await m.key('enter')
    await opened(m)
    expect(await m.text('message-subject')).toBe(glaze.title)
    expect([await m.text('message-from'), await m.text('message-from-address'), await m.text('message-to')]).toEqual(['Joana Prado', 'joana@example.org', 'Mira Holm'])
    expect(await m.text('message-text')).toBe(glaze.text)
    expect(await m.text('attachment-name-0')).toBe(file.name)
    // The item is the other device's: this one's history has no place for it.
    expect(await m.engine.recentOpens({})).toEqual([])
    await m.key(`${CMD}-shift-c`)
    await until(async () => m.calls.copy, (c) => c.length === 1)
    expect(m.calls.copy).toEqual([glaze.webLink!])
    await m.key(`${CMD}-o`)
    await m.key(`${CMD}-shift-o`)
    await until(async () => m.calls.browse, (b) => b.length === 2)
    expect(m.calls.browse).toEqual([mailAppLink(glaze.link!), glaze.webLink!])
    await m.key('escape')
    await back(m)
    expect(await m.text('preview-title')).toBe(glaze.title)
  })

  it('has what it quotes read from that device, and none of it from a device on an older Trove', async () => {
    const asks: Array<true | undefined> = []
    const device = (quoted?: string) => (engine: FakeEngine) => {
      const read = engine.getRemoteMessage.bind(engine)
      engine.getRemoteMessage = async (input) => {
        const got = { ...(await read(input)), ...(input.quoted && quoted ? { quoted } : {}) }
        asks.push(input.quoted)
        return got
      }
    }
    const m = await found('glaze', glaze.title, device('> Which celadon did we use last year?'))
    await m.key('enter')
    await opened(m)
    await until(() => m.exists('message-quoted-toggle'), Boolean)
    await m.key(`${CMD}-'`)
    await until(() => m.exists('message-quoted'), Boolean)
    expect(await m.text('message-quoted')).toBe('> Which celadon did we use last year?')
    expect(asks).toEqual([undefined, true])
    await close!()

    // It answers as before it was asked for them: the message is read, and nothing offers what it does not send.
    asks.length = 0
    const older = await found('glaze', glaze.title, device())
    await older.key('enter')
    await opened(older)
    await until(async () => asks.length, (n) => n === 2)
    await older.key(`${CMD}-'`)
    await older.key(`${CMD}-k`)
    await until(() => older.exists('action-back'), Boolean)
    expect([await older.exists('message-quoted-toggle'), await older.exists('message-quoted'), await older.exists('action-quoted')]).toEqual([false, false, false])
    expect(await older.text('message-text')).toBe(glaze.text)
  })

  it('has its link copied from the results, and no folder to be shown in', async () => {
    const m = await found('glaze', glaze.title)
    await m.key(`${CMD}-enter`)
    await m.key(`${CMD}-shift-c`)
    expect(await until(() => m.text('status'), (s) => s.startsWith('Copied'))).toBe('Copied the link')
    expect([m.calls.copy, m.calls.reveal]).toEqual([[glaze.webLink!], []])
  })

  it('shows no more of a long one than of a message here, and says so', async () => {
    const m = await found('glaze', glaze.title, (engine) => {
      const read = engine.getRemoteMessage.bind(engine)
      engine.getRemoteMessage = async (input) => ({ ...(await read(input)), text: 'clay '.repeat(20_000) })
    })
    await m.key('enter')
    await opened(m)
    expect((await m.text('message-text')).length).toBeLessThanOrEqual(60_000)
    expect(await m.text('message-truncated')).toBe('This message is longer than what is shown here.')
  })

  it('has its file copied from that device before it opens, from the message and from the results', async () => {
    const m = await found('glaze', glaze.title, (engine) => void (engine.getAccountFile = async () => Promise.reject(new Error('not an account here'))))
    const path = `/Users/sam/Downloads/${file.name}`
    await m.key('enter')
    await opened(m, 'attachment-0')
    await m.app.getByTestId('attachment-0').click()
    await until(async () => m.calls.open, (o) => o.length === 1)
    expect(m.calls.open).toEqual([path])
    expect(await until(() => m.text('status'), (s) => s.startsWith('Copied'))).toBe('Copied to Downloads')
    await close!()

    const results = await found('glaze', file.name)
    await results.key('enter')
    await until(async () => results.calls.open, (o) => o.length === 1)
    expect(results.calls.open).toEqual([path])
    // The message it came with is that device's too.
    await results.key(`${CMD}-shift-m`)
    await opened(results)
    expect(await results.text('message-subject')).toBe(glaze.title)
  })

  it('says that its device is not answering, and that a file of it is copied later', async () => {
    const m = await found('glaze', glaze.title)
    away(m)
    await m.key('enter')
    await opened(m, 'message-error')
    expect(await m.text('message-error')).toBe("Couldn't open the message: Studio Mac is away. You can read it here when that device is back.")
    await m.key('escape')
    await back(m)
    await close!()

    const reading = await found('glaze', glaze.title)
    await reading.key('enter')
    await opened(reading, 'attachment-0')
    away(reading)
    await reading.app.getByTestId('attachment-0').click()
    expect(await until(() => reading.text('status'), (s) => s.startsWith('Studio Mac'))).toBe("Studio Mac isn't connected. Trove copies the file to Downloads when it is.")
    expect(reading.calls.open).toEqual([])
    // It waits under its own name, from the message and from the results alike.
    expect(reading.engine.p2p.waiting.map((w) => w.name)).toEqual([file.name])
    await close!()

    const results = await found('glaze', file.name)
    away(results)
    await results.key('enter')
    await until(async () => results.engine.p2p.waiting.map((w) => w.name), (names) => names.length === 1)
    expect(results.engine.p2p.waiting[0]!.name).toBe(file.name)
  })

  it('is marked with its device in its row and beside where it is, and otherwise once that device is away', async () => {
    const m = await found('joana glaze', glaze.title)
    const marks = () => Promise.all([`row-device-${m.at}`, 'preview-device', `row-device-away-${m.at}`, 'preview-device-away'].map(m.exists))
    expect(await marks()).toEqual([true, true, false, false])
    await m.close()
    const away = await found('joana glaze', glaze.title, (engine) => engine.remoteLeaves())
    expect(await Promise.all([`row-device-${away.at}`, 'preview-device', `row-device-away-${away.at}`, 'preview-device-away'].map(away.exists))).toEqual([false, false, true, true])
  })

  it('is found by subject and sender while its device is away, and handed to the mail app from there', async () => {
    const m = await found('joana glaze', glaze.title, (engine) => engine.remoteLeaves())
    expect(await m.text('preview')).toContain('On Studio Mac, which is away. You can read it here when that device is back.')
    await m.key('enter')
    await opened(m, 'message-error')
    expect([await m.text('message-subject'), await m.text('message-from')]).toEqual([glaze.title, 'Joana Prado'])
    expect(await m.exists('message-to')).toBe(false)
    expect(await m.text('message-error')).toBe("Couldn't open the message: Studio Mac is away. You can read it here when that device is back.")
    // The keys reach the button: from the text, the first Tab.
    await m.key('tab')
    await m.key('enter')
    await until(async () => m.calls.browse, (b) => b.length === 1)
    expect(m.calls.browse).toEqual([mailAppLink(glaze.link!)])
    // Its web page is made by the device that is away, so the link is the message's own.
    await m.app.getByTestId('message-copy-link').click()
    expect(await until(() => m.text('status'), (s) => s.startsWith('Copied'))).toBe('Copied the link')
    expect(m.calls.copy).toEqual([mailAppLink(glaze.link!)])
  })

  it('is read again once its device is back', async () => {
    const m = await found('glaze', glaze.title, (engine) => engine.remoteLeaves())
    await m.key('enter')
    await opened(m, 'message-error')
    await m.key('escape')
    await back(m)
    m.engine.p2p.peers[0]!.connected = true
    await m.key('enter')
    await opened(m)
    expect(await m.text('message-text')).toBe(glaze.text)
  })

  it('has a file that is copied once its device is back', async () => {
    const m = await found('glaze', file.name, (engine) => engine.remoteLeaves())
    expect(await m.text('preview')).toContain('On Studio Mac, which is away. Opening it copies it to Downloads when that device is back.')
    await m.key('enter')
    await until(async () => m.engine.p2p.waiting.map((w) => w.name), (names) => names.length === 1)
  })

  it('says that its device no longer shares it', async () => {
    const m = await found('glaze', glaze.title)
    m.engine.remoteShared = false
    await m.key('enter')
    await opened(m, 'message-error')
    expect(await m.text('message-error')).toBe("Couldn't open the message: Studio Mac no longer has it or no longer shares it.")
    // Trying later does not help, and nothing says that it would.
    expect(await m.exists('message-mail-app')).toBe(false)
  })
})
