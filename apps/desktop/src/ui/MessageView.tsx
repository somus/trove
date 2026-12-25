import { useEffect, useMemo, useRef, useState } from 'react'
import { useGpuixRequired, type KeyEvent, type PublicInstance } from '@gpuix/react'
import type { Engine, ItemKind, Message, SearchHit } from '@trove/core/types'

import { formatDateTime, formatSize } from '../format'
import { formatList, msg } from '../i18n'
import { blocksOf, type Block } from '../links'
import { cancelTwin, keys, mod } from '../platform'
import { RADIUS, SPACE, TYPE, type Theme } from '../theme'
import type { FooterInfo, HitAction } from './App'
import { ActionsMenu, Button, FileIcon, firstEnabled, Footer, Hint, type Icons, type MenuItem, nextEnabled, press, ring, TabStops } from './components'

/** The most of a message that is read into the panel. */
const MAX_CHARS = 60_000
const LINE = 20
/** How far an arrow key scrolls the text. */
const STEP = 2 * LINE
const FILE_ROW = 32
/** More files than this scroll. The half that shows of the next one says so. */
const FILES_SHOWN = 3
/** With more people than this, the first few are named and the rest are counted. */
const NAMED = 4

const whom = (p: Message['recipients'][number]) => p.name ?? p.address ?? ''
const recipients = (to: Message['recipients']) => {
  const names = to.map(whom).filter(Boolean)
  return formatList(names.length > NAMED ? [...names.slice(0, NAMED - 1), msg('message.toMore', { count: names.length - NAMED + 1 })] : names)
}
/** A message that was read, here or on another device: it and the files that came with it as the results they would be. */
type Read = Pick<Message, 'text' | 'truncated' | 'recipients'> & { shown: SearchHit; files: SearchHit[]; /** Its mailboxes, when it is in more than the one its result names. */ mailboxes: string[] }

async function read(engine: Engine, hit: SearchHit): Promise<Read> {
  const { device } = hit.provenance
  const result = (of: { itemId: number; kind: ItemKind; title: string; ext: string; size: number; mtime: number }, provenance = hit.provenance): SearchHit => ({ ...of, score: 0, snippet: '', loc: null, matched: [], provenance })
  if (device) {
    const m = await engine.getRemoteMessage({ device: device.id, itemId: hit.itemId })
    return {
      // The other device sends all it has of the text.
      text: m.text.slice(0, MAX_CHARS),
      truncated: m.truncated || m.text.length > MAX_CHARS,
      recipients: m.recipients,
      shown: { ...result({ itemId: m.itemId, kind: 'message', title: m.title, ext: '', size: m.text.length, mtime: m.mtime }), ...(m.author ? { author: m.author } : {}), ...(m.link ? { link: m.link } : {}), ...(m.webLink ? { webLink: m.webLink } : {}) },
      files: m.attachments.map((f) => result({ ...f, mtime: m.mtime })),
      mailboxes: [],
    }
  }
  const { item, provenance, webLink, attachments, alsoIn, ...m } = await engine.getMessage({ itemId: hit.itemId, maxChars: MAX_CHARS })
  return {
    ...m,
    shown: { ...result({ ...pick(item), kind: 'message' }, provenance), ...(item.author ? { author: item.author } : {}), ...(item.link ? { link: item.link } : {}), ...(webLink ? { webLink } : {}) },
    files: attachments.map((f) => result(pick(f), provenance)),
    mailboxes: alsoIn.length ? [provenance.folder, ...alsoIn] : [],
  }
}
const pick = ({ id, kind, title, ext, size, mtime }: Message['item']) => ({ itemId: id, kind, title, ext, size, mtime })

/**
 * The earlier messages a message quotes, or null when it quotes none. They are not in the index: its account is
 * asked for them, which takes longer than reading the message and fails while the account does not answer. A
 * device on a Trove from before they were asked for sends none.
 */
async function readQuoted(engine: Engine, hit: SearchHit): Promise<Pick<Message, 'text' | 'truncated'> | null> {
  const { device } = hit.provenance
  const { quoted } = device ? await engine.getRemoteMessage({ device: device.id, itemId: hit.itemId, quoted: true }) : await engine.getMessage({ itemId: hit.itemId, maxChars: 0, quoted: true })
  return quoted?.trim() ? { text: quoted.slice(0, MAX_CHARS), truncated: quoted.length > MAX_CHARS } : null
}

const linksIn = (blocks: Block[]) => blocks.reduce((n, b) => n + ('pieces' in b ? b.pieces.filter((p) => p.link).length : 0), 0)

/**
 * The text of a message, with each web address in it as a link that Tab stops at. `first`: the number its first
 * link has among those of the view. A line that holds an address is drawn word by word, as the toolkit draws no
 * link inside a text; the rest is text as it came.
 */
function Body({ t, testId, text, blocks, color, first, links, onOpenLink, onShow }: { t: Theme; testId: string; text: string; blocks: Block[]; color: string; first: number; links: { current: Array<PublicInstance | null> }; onOpenLink: (address: string) => void; onShow: (el: PublicInstance | null | undefined) => void }) {
  const style = { color, fontSize: TYPE.body, lineHeight: LINE }
  if (blocks.every((b) => 'text' in b)) return <text testId={testId} style={style}>{text}</text>
  let link = first
  return (
    <div testId={testId} style={{ display: 'flex', flexDirection: 'column', flexShrink: 0 }}>
      {blocks.map((b, i) =>
        'text' in b ? (
          <text key={i} style={{ ...style, marginTop: b.gap * LINE }}>{b.text}</text>
        ) : (
          <div key={i} style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', marginTop: b.gap * LINE }}>
            {b.pieces.map((p, j) => {
              // The space after a word is drawn with it, as wide as the font makes it.
              if (!p.link) return <text key={j} style={style}>{p.space ? `${p.text} ` : p.text}</text>
              const address = p.link
              const n = link++
              return (
                <div key={j} style={{ display: 'flex', flexDirection: 'row', minWidth: 0 }}>
                  {/* Underlined in the colour of the text: the accent is kept for the one action of a screen. */}
                  <div
                    testId={`message-link-${n}`}
                    role="link"
                    aria-label={msg('message.openLink', { address: p.text })}
                    {...press(true, () => onOpenLink(address))}
                    ref={(el: PublicInstance | null) => void (links.current[n] = el)}
                    onFocus={() => onShow(links.current[n])}
                    style={{ ...ring(true, t), display: 'flex', flexDirection: 'row', minWidth: 0, borderRadius: RADIUS.badge, cursor: 'pointer', hover: { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
                  >
                    {/* One line at most: a long address ends in an ellipsis and keeps its start, which names the site. */}
                    <text style={{ ...style, minWidth: 0, textDecoration: 'underline', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{p.text}</text>
                  </div>
                  {/* Outside the link, so that the line under it ends with the address. */}
                  {p.space && <text style={{ ...style, flexShrink: 0 }}> </text>}
                </div>
              )
            })}
          </div>
        ),
      )}
    </div>
  )
}

/** Why a message could not be read, in words for what another device answers. `away` is one that can be read later. */
function whyNot(e: unknown, device: string | undefined): { text: string; away?: true } {
  const error = e instanceof Error ? e.message : String(e)
  if (device && /not connected|timed out/.test(error)) return { text: msg('message.failed.away', { device }), away: true }
  if (device && /no such (file|message)|no message with id/.test(error)) return { text: msg('message.failed.gone', { device }) }
  return { text: msg('panel.failed.openMessage', { error }) }
}

/**
 * A message, read in place of the results: who it is from and to, its text and what came with it. `hit` is the message,
 * or a file that came with it, of an account here or on another device. Its text has the keys as it opens and the
 * arrows scroll it wherever the keys are; Tab goes through the links in it, what shows the text it quotes, the files
 * and the footer.
 */
export function MessageView({ t, hit, engine, footer, icons, onAction, onOpenLink, onBack, onOpenSettings }: {
  t: Theme
  hit: SearchHit
  engine: Engine | null
  footer: FooterInfo
  icons: Icons | undefined
  onAction: (kind: HitAction, hit: SearchHit) => void
  onOpenLink: (address: string) => void
  onBack: () => void
  onOpenSettings: () => void
}) {
  const renderer = useGpuixRequired()
  const viewRef = useRef<PublicInstance>(null)
  const textRef = useRef<PublicInstance>(null)
  const fileRefs = useRef<Array<PublicInstance | null>>([])
  const quotedRef = useRef<PublicInstance>(null)
  /** The links, those of the text before those of what it quotes. */
  const linkRefs = useRef<Array<PublicInstance | null>>([])
  /** How tall the text is, and the room it is shown in. */
  const height = useRef({ text: 0, room: 0 })
  const [message, setMessage] = useState<Read | null>(null)
  const [error, setError] = useState<ReturnType<typeof whyNot> | null>(null)
  const [quoted, setQuoted] = useState<Awaited<ReturnType<typeof readQuoted>>>(null)
  const [quotedShown, setQuotedShown] = useState(false)
  const [menu, setMenu] = useState<number | null>(null)

  useEffect(() => {
    if (!engine) return
    let live = true
    setError(null)
    read(engine, hit).then((m) => {
      if (!live) return
      setMessage(m)
      // The message does not wait for what it quotes, and is whole without it.
      readQuoted(engine, hit).then((q) => live && setQuoted(q), () => {})
    }, (e) => live && setError(whyNot(e, hit.provenance.device?.name)))
    return () => {
      live = false
    }
  }, [engine, hit])

  const focus = (el: PublicInstance | null | undefined) => el && renderer.focusElement?.(el.id)
  useEffect(() => void focus(textRef.current), []) // eslint-disable-line react-hooks/exhaustive-deps
  // The menu takes its keys from the text, wherever they were as it was opened.
  const menuOpen = menu !== null
  useEffect(() => void (menuOpen && focus(textRef.current)), [menuOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  /** The message as a result, for the actions: until it is read, what is known of it from the result that was opened. */
  const shown = message?.shown ?? hit
  const files = message?.files ?? []
  const blocks = useMemo(() => blocksOf(message?.text ?? ''), [message])
  const quotedBlocks = useMemo(() => blocksOf(quoted?.text ?? ''), [quoted])
  const toggleQuoted = () => {
    // A link that is about to go may have the keys: the text takes them, or nothing would hear the next one.
    const held = linkRefs.current.findIndex((el) => el && el.id === renderer.getFocusedElementId?.())
    if (quotedShown && held >= linksIn(blocks)) focus(textRef.current)
    if (quotedShown) linkRefs.current.length = linksIn(blocks)
    setQuotedShown(!quotedShown)
  }
  // Shown or hidden by its key, the control that says which is brought into view.
  const quotedSeen = useRef(quotedShown)
  useEffect(() => {
    if (quotedSeen.current !== quotedShown) show(quotedRef.current)
    quotedSeen.current = quotedShown
  }, [quotedShown])

  const actions: MenuItem[] = [
    ...(shown.link ? [{ id: 'action-mail-app', icon: 'letter-opened' as const, label: msg('message.action.mailApp'), keys: keys('O'), run: () => onAction('mailApp', shown) }] : []),
    ...(shown.webLink ? [{ id: 'action-browser', icon: 'global' as const, label: msg('message.action.browser'), keys: keys('⇧', 'O'), run: () => onAction('browser', shown) }] : []),
    ...(shown.link || shown.webLink ? [{ id: 'action-copy', icon: 'link-minimalistic-2' as const, label: msg('search.action.copyLink'), keys: keys('⇧', 'C'), run: () => onAction('copy', shown) }] : []),
    ...(quoted ? [{ id: 'action-quoted', icon: 'chat-square-quote' as const, label: msg(quotedShown ? 'message.action.hideQuoted' : 'message.action.showQuoted'), keys: keys("'"), run: toggleQuoted }] : []),
    { id: 'action-back', icon: 'arrow-left', label: msg('message.action.back'), keys: msg('key.esc'), separated: true, run: onBack },
    { id: 'action-sources', icon: 'tuning-2', label: msg('search.action.settings'), keys: keys(','), run: onOpenSettings },
  ]

  /** Scrolls the text; false where there is no more of it that way. */
  const scroll = (by: number): boolean => {
    const el = textRef.current
    if (!el) return false
    const at = -(renderer.getScrollOffset?.(el.id)?.[1] ?? 0)
    const to = Math.max(0, Math.min(height.current.text - height.current.room, at + by))
    if (Math.abs(to - at) < 1) return false
    renderer.scrollTo?.(el.id, 0, -to)
    return true
  }
  /** Scrolls the text until a part of it shows whole: Tab moves the keys to a link or a button and scrolls nothing. */
  const show = (el: PublicInstance | null | undefined) => {
    const room = textRef.current && renderer.getElementBounds?.(textRef.current.id)
    const at = el && renderer.getElementBounds?.(el.id)
    if (!room || !at) return
    const above = at.y - room.y - SPACE.medium
    const below = at.y + at.height - room.y - room.height + SPACE.medium
    if (above < 0) scroll(above)
    else if (below > 0) scroll(below)
  }
  /** The arrows: through the text to its end, then from file to file. */
  const step = (down: boolean) => {
    const at = fileRefs.current.findIndex((el) => el && el.id === renderer.getFocusedElementId?.())
    if (at < 0 && (scroll(down ? STEP : -STEP) || !down)) return
    const next = at + (down ? 1 : -1)
    if (next < files.length) focus(next < 0 ? textRef.current : fileRefs.current[next])
  }

  const onKeyDown = (event: KeyEvent): void => {
    if (cancelTwin(event)) return event.preventDefault()
    const cmd = mod(event)
    const shift = event.modifiers?.shift ?? false
    const key = event.key ?? ''
    const page = height.current.room - LINE
    if (menu !== null && (key === 'down' || key === 'up' || key === 'tab')) setMenu(nextEnabled(actions, menu, key === 'up' || (key === 'tab' && shift) ? -1 : 1))
    else if (menu !== null && key === 'escape') setMenu(null)
    else if (menu !== null && key === 'enter') {
      // The Enter that opened the menu may still be held.
      if (event.isHeld) return
      setMenu(null)
      actions[menu]?.run()
    } else if (key === 'k' && cmd) setMenu(menu === null ? firstEnabled(actions) : null)
    else if (key === 'escape') onBack()
    else if (key === 'o' && cmd) onAction(shift ? 'browser' : 'mailApp', shown)
    else if (key === 'c' && cmd && shift) onAction('copy', shown)
    else if (key === ',' && cmd) onOpenSettings()
    else if (key === "'" && cmd) quoted && toggleQuoted()
    else if (key === 'tab' && viewRef.current) shift ? renderer.focusPreviousWithin?.(viewRef.current.id) : renderer.focusNextWithin?.(viewRef.current.id)
    else if (key === 'down' || key === 'up') step(key === 'down')
    else if (key === 'pagedown') scroll(page)
    else if (key === 'pageup') scroll(-page)
    else if (key === 'home') scroll(-height.current.text)
    else if (key === 'end') scroll(height.current.text)
    else return
    event.preventDefault()
  }

  const from = shown.author
  const to = message ? recipients(message.recipients) : ''
  const note = (testId: string, text: string, color = t.tertiary) => <text testId={testId} style={{ color, fontSize: TYPE.small, lineHeight: 18 }}>{text}</text>
  const field = (id: string, label: string, value: string, beside?: string) => (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: SPACE.medium }}>
      <text style={{ color: t.tertiary, fontSize: TYPE.small, lineHeight: 17, width: 36, flexShrink: 0 }}>{label}</text>
      <text testId={`message-${id}`} style={{ color: t.text, fontSize: TYPE.small, lineHeight: 17, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{value}</text>
      {beside && <text testId={`message-${id}-address`} style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 17, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{beside}</text>}
    </div>
  )
  return (
    <div ref={viewRef} testId="message" onKeyDown={onKeyDown} style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <TabStops.Provider value>
        <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.hair, paddingTop: SPACE.medium, paddingBottom: SPACE.medium, paddingLeft: SPACE.large, paddingRight: SPACE.large, borderBottomWidth: 1, borderColor: t.separator, flexShrink: 0 }}>
          {/* The result of a file is not called what its message is: that is known once the message is read. */}
          <text testId="message-subject" style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600, lineHeight: 20, lineClamp: 2, minHeight: 20, marginBottom: SPACE.tight }}>{shown.kind === 'message' ? shown.title : ''}</text>
          {from && field('from', msg('message.from'), whom(from), from.name ? from.address : undefined)}
          {(message ? to : !error) && field('to', msg('message.to'), to)}
          {field('date', msg('message.date'), formatDateTime(shown.mtime))}
          {message && message.mailboxes.length > 0 && field('mailboxes', msg('message.mailboxes'), formatList(message.mailboxes))}
        </div>
        <div
          ref={textRef}
          testId="message-body"
          tabIndex={0}
          onLayout={(e) => void (height.current.room = e.height ?? 0)}
          style={{ flexGrow: 1, flexBasis: 0, minHeight: 0, overflow: 'scroll', scrollbarColor: t.scrollbar, scrollbarWidth: 5, keyboardFocusDim: false, selectionColor: t.selection }}
        >
          <div onLayout={(e) => void (height.current.text = e.height ?? 0)} style={{ display: 'flex', flexDirection: 'column', gap: SPACE.medium, flexShrink: 0, paddingTop: SPACE.medium, paddingBottom: SPACE.medium, paddingLeft: SPACE.large, paddingRight: SPACE.large }}>
            {error && !message && note('message-error', error.text, error.away ? t.warn : t.danger)}
            {error?.away && !message && shown.link && (
              <>
                {note('message-away-mail-app', msg('message.failed.awayMailApp'), t.secondary)}
                <div style={{ display: 'flex', flexDirection: 'row', gap: SPACE.small }}>
                  <Button t={t} testId="message-mail-app" label={msg('message.action.mailApp')} onClick={() => onAction('mailApp', shown)} />
                  <Button t={t} testId="message-copy-link" label={msg('search.action.copyLink')} onClick={() => onAction('copy', shown)} />
                </div>
              </>
            )}
            {message && (message.text.trim() ? <Body t={t} testId="message-text" text={message.text} blocks={blocks} color={t.text} first={0} links={linkRefs} onOpenLink={onOpenLink} onShow={show} /> : note('message-empty', msg('message.noText')))}
            {message?.truncated && note('message-truncated', msg('message.truncated'))}
            {message && quoted && (
              <div ref={quotedRef} style={{ display: 'flex', flexDirection: 'row' }}>
                <Button t={t} testId="message-quoted-toggle" label={msg(quotedShown ? 'message.action.hideQuoted' : 'message.action.showQuoted')} onClick={toggleQuoted} onFocus={() => show(quotedRef.current)} />
              </div>
            )}
            {message && quoted && quotedShown && <Body t={t} testId="message-quoted" text={quoted.text} blocks={quotedBlocks} color={t.secondary} first={linksIn(blocks)} links={linkRefs} onOpenLink={onOpenLink} onShow={show} />}
            {quoted?.truncated && quotedShown && note('message-quoted-truncated', msg('message.truncated'))}
          </div>
        </div>
        {files.length > 0 && (
          <div testId="message-files" style={{ display: 'flex', flexDirection: 'column', ...(files.length > FILES_SHOWN ? { height: (FILES_SHOWN + 0.5) * FILE_ROW, overflowX: 'hidden', overflowY: 'scroll', scrollbarColor: t.scrollbar, scrollbarWidth: 5 } : {}), flexShrink: 0, padding: SPACE.tight, borderTopWidth: 1, borderColor: t.separator }}>
            {files.map((file, i) => (
              <div
                key={file.itemId}
                testId={`attachment-${i}`}
                role="button"
                aria-label={msg('message.openFile', { name: file.title })}
                {...press(true, () => onAction('attachment', file))}
                ref={(el: PublicInstance | null) => void (fileRefs.current[i] = el)}
                onFocus={() => fileRefs.current[i] && renderer.scrollIntoView?.(fileRefs.current[i]!.id)}
                style={{ ...ring(true, t), display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, height: FILE_ROW, flexShrink: 0, paddingLeft: SPACE.medium, paddingRight: SPACE.medium, borderRadius: RADIUS.control, cursor: 'pointer', hover: { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
              >
                <FileIcon t={t} hit={file} icons={icons} size={20} />
                <text testId={`attachment-name-${i}`} style={{ color: t.text, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{file.title}</text>
                {file.size > 0 && <text testId={`attachment-size-${i}`} style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', flexShrink: 0 }}>{formatSize(file.size)}</text>}
              </div>
            ))}
          </div>
        )}
        <Footer t={t} {...footer}>
          {/* The Enter that presses Actions must not also run the first item of the menu it opens. */}
          <div testId="hints" onKeyDown={(e) => void (e.key === 'enter' && e.stopPropagation())} style={{ keyboardFocusDim: false, display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, flexShrink: 0 }}>
            <Hint t={t} testId="message-back" keys={msg('key.esc')} label={msg('message.action.back')} onClick={onBack} />
            <ActionsMenu t={t} items={actions} active={menu} onActive={setMenu} />
          </div>
        </Footer>
      </TabStops.Provider>
    </div>
  )
}
