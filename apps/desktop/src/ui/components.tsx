import { Children, createContext, Fragment, useContext, useEffect, useState, type ReactNode } from 'react'
import { motion, type KeyEvent } from '@gpuix/react'
import { buttonProps } from '@gpuix/react/button'
import { FloatingLayer } from '@gpuix/react/floating'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@gpuix/react/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@gpuix/react/tooltip'
import type { ItemKind, SearchHit, SourceStatus } from '@trove/core/types'
import { msg } from '../i18n'
import { caps, keys as shortcut, mod } from '../platform'
import { ICON, MOTION, RADIUS, SPACE, TYPE, type Theme } from '../theme'
import { ICONS, type IconName } from './icons'

/** What a control with no words on it does, said after the pointer has rested on it. */
export function Tip({ t, label, children }: { t: Theme; label: string; children: ReactNode }) {
  return (
    <Tooltip delayDuration={600} disableHoverableContent style={{ flexShrink: 0 }}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} style={{ display: 'flex', alignItems: 'center', height: 22, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: t.tooltip, boxShadow: { offsetX: 0, offsetY: 4, blurRadius: 12, spreadRadius: 0, color: t.shadow } }}>
        <text style={{ color: '#FFFFFF', fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap' }}>{label}</text>
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * Whether the controls are stops for Tab, as in the settings window, which is an ordinary one: Tab goes from one to
 * the next, Enter or Space presses it, and the one that has the keys wears a ring. In the panel the field keeps the
 * keys, and a click on a control must not take them from it.
 */
export const TabStops = createContext(false)

/** What makes an element a control that is pressed: by the pointer, and by the keys where controls are stops for Tab. */
export function press(stops: boolean, onClick: () => void, disabled = false) {
  if (!stops) return { onClick: disabled ? undefined : onClick }
  const { onClick: click, onKeyDown, onKeyUp } = buttonProps({ disabled, onClick })
  return { tabIndex: disabled ? -1 : 0, onClick: click, onKeyDown, onKeyUp }
}

/** The ring of the control that has the keys. Nothing else dims for it. */
export const ring = (stops: boolean, t: Theme) => (stops ? ({ keyboardFocusDim: false, focusVisible: { outlineWidth: 2, outlineColor: t.accent, outlineOffset: 1 } } as const) : {})

/** Text button. `tone` picks the fill; every variant keeps the same height so rows line up. */
export function Button({ t, label, onClick, tone = 'plain', disabled = false, testId }: {
  t: Theme
  label: string
  onClick: () => void
  tone?: 'plain' | 'primary' | 'danger'
  disabled?: boolean
  testId?: string
}) {
  const bg = tone === 'primary' ? t.accent : tone === 'danger' ? t.danger : t.button
  const hover = tone === 'primary' ? t.accentHover : tone === 'danger' ? t.danger : t.buttonHover
  const pressed = tone === 'primary' ? t.accentActive : tone === 'danger' ? t.danger : t.buttonActive
  const color = tone === 'plain' ? t.text : t.onAccent
  const stops = useContext(TabStops)
  return (
    <div
      testId={testId}
      role="button"
      aria-label={label}
      {...press(stops, onClick, disabled)}
      style={{
        ...ring(stops, t),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        height: 26,
        paddingLeft: SPACE.medium,
        paddingRight: SPACE.medium,
        borderRadius: RADIUS.control,
        flexShrink: 0,
        backgroundColor: bg,
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? 'default' : 'pointer',
        hover: disabled ? undefined : { backgroundColor: hover },
        active: disabled ? undefined : { backgroundColor: pressed, opacity: tone === 'danger' ? 0.8 : 1 },
      }}
    >
      <text style={{ color, fontSize: TYPE.small, fontWeight: 500, whiteSpace: 'nowrap' }}>{caps(label)}</text>
    </div>
  )
}

/** A parsed filter, shown as a token before the text of the query. Click removes it. */
export function ChipView({ t, label, onRemove, testId }: { t: Theme; label: string; onRemove: () => void; testId: string }) {
  return (
    <div
      testId={testId}
      role="button"
      aria-label={msg('ui.chip.remove', { label })}
      onClick={onRemove}
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: SPACE.tight,
        height: 24,
        paddingLeft: SPACE.small,
        paddingRight: SPACE.small,
        borderRadius: RADIUS.control,
        backgroundColor: t.accentWash,
        flexShrink: 0,
        cursor: 'pointer',
        hover: { backgroundColor: t.chipHover },
        active: { backgroundColor: t.buttonActive },
      }}
    >
      <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap' }}>{label}</text>
      <svg source={CLOSE_SVG} style={{ width: 9, height: 9, color: t.secondary, flexShrink: 0 }} />
    </div>
  )
}

/** The keys of a shortcut, as a key cap. */
export function Keys({ t, keys }: { t: Theme; keys: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 18, minWidth: 18, paddingLeft: SPACE.tight, paddingRight: SPACE.tight, borderRadius: RADIUS.badge, backgroundColor: t.chip, flexShrink: 0 }}>
      <text style={{ color: t.secondary, fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap' }}>{keys}</text>
    </div>
  )
}

/** Whether a step of a list is behind the user: a filled circle with a tick, or an empty one. */
export function Tick({ t, done }: { t: Theme; done: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, borderRadius: 8, flexShrink: 0, ...(done ? { backgroundColor: t.ok } : { borderWidth: 1.5, borderColor: t.tertiary }) }}>
      {done && <svg source={CHECK_SVG} style={{ width: 10, height: 10, color: t.onAccent }} />}
    </div>
  )
}

/** Key hint for the footer: "↵ Open". A hint with `onClick` is also a button, and a stop for Tab where controls are. */
export function Hint({ t, keys, label, onClick, testId }: { t: Theme; keys: string; label: string; onClick?: () => void; testId?: string }) {
  const stops = useContext(TabStops)
  return (
    <div
      testId={testId}
      role={onClick ? 'button' : undefined}
      aria-label={onClick ? label : undefined}
      {...(onClick ? press(stops, onClick) : {})}
      style={{ ...(onClick && stops ? { ...ring(stops, t), borderRadius: RADIUS.badge } : {}), display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0, cursor: onClick ? 'pointer' : 'default', active: onClick ? { opacity: 0.6 } : undefined }}
    >
      <text style={{ color: t.secondary, fontSize: TYPE.caption, whiteSpace: 'nowrap' }}>{caps(label)}</text>
      <Keys t={t} keys={keys} />
    </div>
  )
}

/** `over` is for a badge that lies on a picture, which no colour of the theme is sure to show against. */
export function Badge({ t, label, tone = 'neutral', testId }: { t: Theme; label: string; tone?: 'neutral' | 'warn' | 'over'; testId?: string }) {
  return (
    <div
      testId={testId}
      style={{
        display: 'flex',
        alignItems: 'center',
        height: 17,
        paddingLeft: SPACE.tight,
        paddingRight: SPACE.tight,
        borderRadius: RADIUS.badge,
        flexShrink: 0,
        backgroundColor: tone === 'warn' ? t.warnWash : tone === 'over' ? 'rgba(0, 0, 0, 0.6)' : t.chip,
      }}
    >
      <text style={{ color: tone === 'warn' ? t.warn : tone === 'over' ? '#ffffff' : t.secondary, fontSize: TYPE.caption, fontWeight: 500, whiteSpace: 'nowrap' }}>
        {label}
      </text>
    </div>
  )
}

const icon = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
const PAGE = '<path d="M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"/><path d="M13.5 3v5.5H19"/>'

/** One glyph a kind, in the colour of the text beside it: the kinds differ by shape, not by hue. */
const KIND_SVG: Record<ItemKind, string> = {
  pdf: icon(`${PAGE}<path d="M8.5 13h7M8.5 16.5h7"/>`),
  document: icon(`${PAGE}<path d="M8.5 13h7M8.5 16.5h4.5"/>`),
  text: icon(`${PAGE}<path d="M8.5 13h7M8.5 16.5h4.5"/>`),
  spreadsheet: icon('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 14.5h16M10 4v16"/>'),
  presentation: icon('<rect x="3.5" y="4" width="17" height="11.5" rx="1.5"/><path d="M12 15.5V20M8.5 20h7"/>'),
  code: icon('<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.3 5.5l-2.6 13"/>'),
  image: icon('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 17.5 5-4.5 3.5 3 2.5-2 4.5 4"/>'),
  audio: icon('<path d="M5 10v4M8.5 7v10M12 4.5v15M15.5 8v8M19 10.5v3"/>'),
  video: icon('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="m10.5 9.3 4.5 2.7-4.5 2.7z"/>'),
  archive: icon('<rect x="4" y="4" width="16" height="5" rx="1"/><path d="M5.5 9v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9M10 13h4"/>'),
  message: icon('<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4.5 7.5 7.5 6 7.5-6"/>'),
  other: icon(PAGE),
}

/** The tile a file shows where it has no picture of its own. */
export function KindIcon({ t, kind, dim = false, size = 32 }: { t: Theme; kind: ItemKind; dim?: boolean; size?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: size > 36 ? RADIUS.card : RADIUS.row,
        backgroundColor: t.chip,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        opacity: dim ? 0.55 : 1,
      }}
    >
      <svg source={KIND_SVG[kind]} style={{ width: Math.round(size * 0.56), height: Math.round(size * 0.56), color: t.icon }} />
    </div>
  )
}

/** The system's icon for files of an extension, as a picture file, and those it gave so far. */
export type Icons = { of: (ext: string) => Promise<string | null>; known: Map<string, string | null> }

/** A file's icon where it has no picture of its own: the system's for its type, and the glyph of its kind until that comes or where there is none, as for a message. */
export function FileIcon({ t, hit, icons: given, dim = false, size = 32, testId }: { t: Theme; hit: Pick<SearchHit, 'ext' | 'kind'>; icons: Icons | undefined; dim?: boolean; size?: number; testId?: string }) {
  const [, loaded] = useState(0)
  const icons = hit.kind === 'message' ? undefined : given
  const ext = hit.ext
  useEffect(() => {
    if (!icons || icons.known.has(ext)) return
    let live = true
    void icons.of(ext).then((path) => {
      icons.known.set(ext, path)
      if (live) loaded((n) => n + 1)
    })
    return () => {
      live = false
    }
  }, [icons, ext])
  const icon = icons?.known.get(ext)
  if (!icon) return <KindIcon t={t} kind={hit.kind} dim={dim} size={size} />
  return <img testId={testId} src={icon} style={{ width: size, height: size, flexShrink: 0, opacity: dim ? 0.55 : 1 }} />
}

const SEARCH_SVG = icon('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.3-4.3"/>')
const CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>'
const CHECK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="#000" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2l2.4 2.4 4.6-5"/></svg>'
const CHOICES_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" fill="none" stroke="#000" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 4.5 6 2l2.5 2.5M3.5 7.5 6 10l2.5-2.5"/></svg>'
const MORE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#000"><circle cx="5.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18.5" cy="12" r="1.7"/></svg>'
const FOLDER_SVG = icon('<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>')

export function SearchGlyph({ color }: { color: string }) {
  return <svg source={SEARCH_SVG} style={{ width: 20, height: 20, color, flexShrink: 0 }} />
}

export function FolderGlyph({ color }: { color: string }) {
  return <svg source={FOLDER_SVG} style={{ width: 18, height: 18, color, flexShrink: 0 }} />
}

export function Checkbox({ t, checked, onToggle, testId, label }: {
  t: Theme
  checked: boolean
  onToggle: () => void
  testId: string
  label: string
}) {
  const stops = useContext(TabStops)
  return (
    <div
      testId={testId}
      role="checkbox"
      aria-label={label}
      aria-selected={checked}
      {...press(stops, onToggle)}
      style={{
        ...ring(stops, t),
        width: 16,
        height: 16,
        borderRadius: RADIUS.badge,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: checked ? 0 : 1,
        borderColor: t.border,
        backgroundColor: checked ? t.accent : t.raised,
        cursor: 'pointer',
        hover: checked ? { backgroundColor: t.accentHover } : { borderColor: t.tertiary },
        active: { backgroundColor: checked ? t.accentActive : t.buttonActive },
      }}
    >
      {checked && <svg source={CHECK_SVG} style={{ width: 10, height: 10, color: t.onAccent }} />}
    </div>
  )
}

/** On or off, for a setting that takes effect at once. */
export function Switch({ t, checked, onToggle, testId, label }: { t: Theme; checked: boolean; onToggle: () => void; testId: string; label: string }) {
  const stops = useContext(TabStops)
  return (
    <div
      testId={testId}
      role="checkbox"
      aria-label={label}
      aria-selected={checked}
      {...press(stops, onToggle)}
      style={{ ...ring(stops, t), position: 'relative', width: 32, height: 20, borderRadius: 10, flexShrink: 0, backgroundColor: checked ? t.accent : t.track, cursor: 'pointer', hover: { backgroundColor: checked ? t.accentHover : t.buttonActive }, active: { backgroundColor: checked ? t.accentActive : t.buttonActive } }}
    >
      {/* The knob slides: where it stops is the state, and the slide says that the click was taken. */}
      <motion.div initial={false} animate={{ left: checked ? 14 : 2 }} transition={{ duration: MOTION.quick, ease: 'easeOut' }} style={{ position: 'absolute', top: 2, left: checked ? 14 : 2, width: 16, height: 16, borderRadius: 8, backgroundColor: t.knob, pointerEvents: 'none', boxShadow: { offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: '#00000033' } }} />
    </div>
  )
}

/** The box of a field that is typed into. */
const fieldBox = (t: Theme, width?: number) =>
  ({ ...(width ? { width, flexShrink: 0 } : { flexGrow: 1, minWidth: 0 }), height: 26, borderRadius: RADIUS.control, backgroundColor: t.raised, borderWidth: 1, borderColor: t.border, display: 'flex', flexDirection: 'row', alignItems: 'center', paddingLeft: SPACE.small, paddingRight: SPACE.small, overflow: 'hidden' }) as const

/** A line of text to type. Without a `width` it takes the room its row has. */
export function TextField({ t, value, onChange, onSubmit, testId, label, placeholder, width, autoFocus }: {
  t: Theme
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  testId: string
  label: string
  placeholder?: string
  width?: number
  autoFocus?: boolean
}) {
  return (
    <div style={fieldBox(t, width)}>
      <input testId={testId} aria-label={label} autoFocus={autoFocus} value={value} placeholder={placeholder} onChange={(e) => onChange(e.value ?? '')} onSubmit={onSubmit} theme={{ caret: t.accent }} style={{ flexGrow: 1, minWidth: 0, fontSize: TYPE.small, height: 18, lineHeight: 18, color: t.text, keyboardFocusDim: false }} />
    </div>
  )
}

/** The most bullets that fit a secret's field from its start. Past it, the end shows, where typing happens. */
const BULLETS_SHOWN = 32

/**
 * A secret to type, shown as one bullet a character. The toolkit's own input paints what is typed, so this takes the
 * keys itself: characters, Backspace and paste, at the end only. Nothing copies the secret out of it, and nothing it
 * draws or names holds it.
 */
export function SecretField({ t, value, onChange, onSubmit, paste, onPasteError, testId, label, width, autoFocus }: {
  t: Theme
  value: string
  /** Given the change and not the value: keys can come faster than the view is drawn. */
  onChange: (change: (value: string) => string) => void
  onSubmit: () => void
  /** The text on the clipboard. */
  paste: () => Promise<string>
  onPasteError: (error: unknown) => void
  testId: string
  label: string
  width: number
  autoFocus?: boolean
}) {
  const [focused, setFocused] = useState(false)
  const length = [...value].length
  const onKeyDown = (event: KeyEvent) => {
    const { cmd, ctrl, alt } = event.modifiers ?? {}
    const typed = event.key === 'space' ? ' ' : (event.keyChar ?? '')
    if (event.key === 'enter') onSubmit()
    else if (event.key === 'backspace') onChange((v) => (mod(event) ? '' : [...v].slice(0, -1).join('')))
    else if (mod(event) && !alt && event.key === 'v') paste().then((text) => onChange((v) => v + text.replace(/[\r\n]/g, '')), onPasteError)
    // Control with Alt is AltGr, which types characters on Windows and Linux.
    else if (typed && !cmd && (!ctrl || alt) && !/\p{C}/u.test(typed)) onChange((v) => v + typed)
    else return
    event.preventDefault()
  }
  return (
    <div testId={testId} role="textbox" aria-label={label} tabIndex={0} autoFocus={autoFocus} onKeyDown={onKeyDown} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} style={{ ...fieldBox(t, width), justifyContent: length > BULLETS_SHOWN ? 'flex-end' : 'flex-start', cursor: 'text', keyboardFocusDim: false }}>
      {length > 0 && <text style={{ color: t.text, fontSize: TYPE.small, lineHeight: 18, whiteSpace: 'nowrap', flexShrink: 0 }}>{'•'.repeat(length)}</text>}
      {focused && <div style={{ width: 1, height: 14, backgroundColor: t.accent, flexShrink: 0 }} />}
    </div>
  )
}

/** One of a few choices, all in view. */
export function Segmented<V extends string>({ t, value, options, onChange, testId }: {
  t: Theme
  value: V
  options: ReadonlyArray<{ value: V; label: string }>
  onChange: (value: V) => void
  /** Each choice is `${testId}-${value}`. */
  testId: string
}) {
  const stops = useContext(TabStops)
  return (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.hair, height: 26, padding: SPACE.hair, borderRadius: RADIUS.control + 1, backgroundColor: t.chip, flexShrink: 0 }}>
      {options.map((o) => (
        <div
          key={o.value}
          testId={`${testId}-${o.value}`}
          role="button"
          aria-label={o.label}
          aria-selected={o.value === value}
          {...press(stops, () => o.value !== value && onChange(o.value))}
          style={{ ...ring(stops, t), display: 'flex', alignItems: 'center', height: 22, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control - 1, cursor: 'pointer', backgroundColor: o.value === value ? t.buttonHover : undefined, hover: o.value === value ? undefined : { backgroundColor: t.hoverRow }, active: { backgroundColor: t.buttonActive } }}
        >
          <text style={{ color: o.value === value ? t.text : t.secondary, fontSize: TYPE.small, fontWeight: 500, whiteSpace: 'nowrap' }}>{caps(o.label)}</text>
        </div>
      ))}
    </div>
  )
}

/** A state as a dot and a word: green up to date, blue working, amber away, red failed, grey waiting. */
export function StatusDot({ t, tone, label, testId }: { t: Theme; tone: 'ok' | 'busy' | 'warn' | 'error' | 'idle'; label: string; testId?: string }) {
  const color = { ok: t.ok, busy: t.accent, warn: t.warn, error: t.danger, idle: t.tertiary }[tone]
  return (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
      <div style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color, flexShrink: 0 }} />
      <text testId={testId} style={{ color: tone === 'warn' ? t.warn : tone === 'error' ? t.danger : t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap' }}>{label}</text>
    </div>
  )
}

/** How far something has got, from 0 to 1. */
export function ProgressBar({ t, value, width = 72, testId }: { t: Theme; value: number; width?: number; testId?: string }) {
  const done = Math.round(width * Math.max(0, Math.min(1, value)))
  return (
    <div testId={testId} style={{ width, height: 4, borderRadius: 2, backgroundColor: t.track, flexShrink: 0, overflow: 'hidden' }}>
      <motion.div initial={false} animate={{ width: done }} transition={{ duration: MOTION.settle, ease: 'easeOut' }} style={{ width: done, height: 4, borderRadius: 2, backgroundColor: t.accent }} />
    </div>
  )
}

/** A group of settings: its rows on the pane itself, a hairline between them and no box around them. A row of the list it is in. */
export function Card({ t, children, testId }: { t: Theme; children: ReactNode; testId?: string }) {
  const rows = Children.toArray(children)
  if (!rows.length) return null
  return (
    <div style={{ width: '100%', paddingLeft: SPACE.small, paddingRight: SPACE.small }}>
      <div testId={testId} style={{ display: 'flex', flexDirection: 'column' }}>
        {rows.flatMap((row, i) => (i ? [<div key={`line-${i}`} style={{ height: 1, marginLeft: SPACE.medium, backgroundColor: t.separator, flexShrink: 0 }} />, row] : [row]))}
      </div>
    </div>
  )
}

/** What a pane or a row is, as a picture beside its name. It takes a colour of the text, and says no state. */
export function Icon({ name, color, size = 'row' }: { name: IconName; color: string; size?: keyof typeof ICON }) {
  return <svg source={ICONS[name]} style={{ width: ICON[size], height: ICON[size], color, flexShrink: 0 }} />
}

/** Where the words of a row with an icon start: what is listed under the row starts there too. */
export const PAST_ICON = SPACE.medium + ICON.row + SPACE.medium

/** The icon of a folder, a folder on a drive that can be taken away, or an account. */
export const sourceIcon = (s: SourceStatus): IconName => (!s.volume ? 'letter' : s.volume.isExternal || s.volume.isRemovable ? 'ssd-round' : 'folder')

/** One setting in a card: what it is, what it does in a sentence, and the control that changes it. */
export function SettingRow({ t, icon, title, detail, detailTestId, titleTestId, testId, dim = false, indent = false, children }: {
  t: Theme
  icon?: IconName
  title: string
  detail?: string
  detailTestId?: string
  titleTestId?: string
  testId?: string
  /** A setting that does nothing as things are. */
  dim?: boolean
  /** A setting that belongs to the one above it, which may have an icon. */
  indent?: boolean | 'icon'
  children?: ReactNode
}) {
  return (
    <div testId={testId} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, minHeight: 44, paddingTop: SPACE.small, paddingBottom: SPACE.small, paddingLeft: indent === 'icon' ? PAST_ICON : indent ? SPACE.wide + SPACE.medium : SPACE.medium, paddingRight: SPACE.medium }}>
      {icon && <Icon name={icon} color={t.secondary} />}
      <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.hair, flexGrow: 1, minWidth: 0 }}>
        <text testId={titleTestId} style={{ color: dim ? t.secondary : t.text, fontSize: TYPE.body, fontWeight: 500 }}>{title}</text>
        {detail && <text testId={detailTestId} style={{ color: dim ? t.tertiary : t.secondary, fontSize: TYPE.small, lineHeight: 17 }}>{detail}</text>}
      </div>
      {children}
    </div>
  )
}

const STATE_TONE = { idle: 'ok', scanning: 'busy', indexing: 'busy', offline: 'warn', paused: 'idle', error: 'error' } as const

/** A folder or an account in its list: what it is called, what is indexed of it, its state, and a menu. Removing it is confirmed in the row. */
export function SourceRow({ t, s, beside, detail, state, ask, confirming, onCancelRemove, onRemove, menu, menuOpen, onMenu, children }: {
  t: Theme
  s: SourceStatus
  /** Beside the name: where it is, or what kind it is. */
  beside: string
  detail: string
  /** The word of its state. */
  state: string
  /** What is asked before it is removed. */
  ask: string
  confirming: boolean
  onCancelRemove: () => void
  onRemove: () => void
  /** What the row does not show. */
  menu: MenuItem[]
  menuOpen: boolean
  onMenu: (open: boolean) => void
  /** What the row offers without its menu. */
  children?: ReactNode
}) {
  const id = s.source.id
  return (
    <div testId={`source-${id}`} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, height: 54, paddingLeft: SPACE.medium, paddingRight: SPACE.medium }}>
      <Icon name={sourceIcon(s)} color={t.secondary} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: SPACE.tight, flexGrow: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, minWidth: 0 }}>
          <text style={{ color: t.text, fontSize: TYPE.body, fontWeight: 500, whiteSpace: 'nowrap', flexShrink: 0 }}>{s.source.name}</text>
          <text style={{ color: t.tertiary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{beside}</text>
        </div>
        <text testId={`detail-${id}`} style={{ color: t.secondary, fontSize: TYPE.small, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {detail}
        </text>
      </div>
      {confirming ? (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexShrink: 0 }}>
          <text testId={`ask-remove-${id}`} style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 17, maxWidth: 270 }}>{ask}</text>
          <Button t={t} testId={`cancel-remove-${id}`} label={msg('common.cancel')} onClick={onCancelRemove} />
          <Button t={t} testId={`confirm-remove-${id}`} tone="danger" label={msg('common.remove')} onClick={onRemove} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.medium, flexShrink: 0 }}>
          {s.state === 'indexing' && s.items > 0 && <ProgressBar t={t} testId={`progress-${id}`} value={s.indexed / s.items} />}
          <StatusDot t={t} testId={`state-${id}`} tone={STATE_TONE[s.state]} label={state} />
          {children}
          <MoreMenu t={t} testId={`more-${id}`} label={msg('folders.row.actions', { name: s.source.name })} items={menu} open={menuOpen} onOpenChange={onMenu} />
        </div>
      )}
    </div>
  )
}

/** A line under the row of a folder or an account, about what is listed there. */
export function Muted({ t, text }: { t: Theme; text: string }) {
  return (
    <div style={{ minHeight: 26, paddingLeft: PAST_ICON, paddingRight: SPACE.medium, display: 'flex', alignItems: 'center' }}>
      <text style={{ color: t.tertiary, fontSize: TYPE.small }}>{text}</text>
    </div>
  )
}

/** What a card or a group of rows is, above it: a name, and a sentence where the name is not enough. */
export function SectionTitle({ t, title, detail }: { t: Theme; title: string; detail?: string }) {
  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'row', alignItems: 'flex-end', gap: SPACE.small, height: 40, paddingBottom: SPACE.small, paddingLeft: SPACE.small + SPACE.medium, paddingRight: SPACE.large }}>
      <text style={{ color: t.secondary, fontSize: TYPE.small, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>{title}</text>
      {detail && <text style={{ color: t.tertiary, fontSize: TYPE.small, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{detail}</text>}
    </div>
  )
}

/** `separated`: the first of a group, with a line above it. */
export type MenuItem = { id: string; label: string; keys?: string; tone?: 'danger'; disabled?: boolean; separated?: boolean; run: () => void }

/** The surface a menu floats on: the style of its floating layer. */
export const menuSurface = (t: Theme) =>
  ({ display: 'flex', flexDirection: 'column', minWidth: 170, padding: SPACE.tight, borderRadius: RADIUS.card, borderWidth: 1, borderColor: t.border, backgroundColor: t.menu, boxShadow: { offsetX: 0, offsetY: 8, blurRadius: 24, spreadRadius: 0, color: t.shadow } }) as const

/** A row of a menu. `active` is the one the arrow keys are on. */
const menuRow = (t: Theme, active: boolean) =>
  ({ display: 'flex', flexDirection: 'row', alignItems: 'center', height: 28, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: active ? t.selectedRow : undefined }) as const

/** The items of a menu, for a floating layer with `menuSurface`. `active` is the one the arrow keys are on, where the keys move it. */
export function MenuItems({ t, items, active, onDone }: { t: Theme; items: MenuItem[]; active?: number; onDone: () => void }) {
  const stops = useContext(TabStops)
  return (
    // The items fade in on the surface: a menu that is simply there reads as a jump of the page.
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: MOTION.quick, ease: 'easeOut' }} style={{ display: 'flex', flexDirection: 'column' }}>
      {items.map((item, i) => (
        <Fragment key={item.id}>
        {item.separated && i > 0 && <div style={{ height: 1, marginTop: SPACE.tight, marginBottom: SPACE.tight, marginLeft: SPACE.small, marginRight: SPACE.small, backgroundColor: t.separator, flexShrink: 0 }} />}
        <div
          testId={item.id}
          role="button"
          aria-label={item.label}
          aria-selected={i === active}
          {...press(stops, () => (onDone(), item.run()), item.disabled)}
          style={{ ...ring(stops, t), ...menuRow(t, i === active), gap: SPACE.large, opacity: item.disabled ? 0.45 : 1, cursor: item.disabled ? 'default' : 'pointer', hover: item.disabled ? undefined : { backgroundColor: t.selectedRow }, active: item.disabled ? undefined : { backgroundColor: t.buttonActive } }}
        >
          <text style={{ color: item.tone === 'danger' ? t.danger : t.text, fontSize: TYPE.small, flexGrow: 1, whiteSpace: 'nowrap' }}>{caps(item.label)}</text>
          {item.keys && <Keys t={t} keys={item.keys} />}
        </div>
        </Fragment>
      ))}
    </motion.div>
  )
}

/** The first item of a menu that can be run. */
export const firstEnabled = (items: MenuItem[]): number => Math.max(0, items.findIndex((i) => !i.disabled))

/** The item the arrow keys go to from the one at `at`: the next that can be run, and round again. */
export function nextEnabled(items: MenuItem[], at: number, delta: number): number {
  let next = at
  for (let i = 0; i < items.length; i++) {
    next = (next + delta + items.length) % items.length
    if (!items[next]!.disabled) break
  }
  return next
}

/** The actions of the panel, in its footer: the hint that opens them, and their menu over it. `active` is the one the arrow keys are on, null while it is closed. */
export function ActionsMenu({ t, items, active, onActive }: { t: Theme; items: MenuItem[]; active: number | null; onActive: (active: number | null) => void }) {
  return (
    <div style={{ flexShrink: 0 }}>
      <Hint t={t} testId="actions" keys={shortcut('K')} label={msg('search.action.menu')} onClick={() => onActive(active === null ? firstEnabled(items) : null)} />
      {active !== null && (
        <FloatingLayer side="top" align="end" sideOffset={10} onMouseDownOutside={() => onActive(null)} style={menuSurface(t)}>
          {/* The arrows go through these and the keys stay where they are. */}
          <TabStops.Provider value={false}>
            <MenuItems t={t} items={items} active={active} onDone={() => onActive(null)} />
          </TabStops.Provider>
        </FloatingLayer>
      )}
    </div>
  )
}

/** The "…" of a row: a button that opens the actions the row does not show. */
export function MoreMenu({ t, testId, label, items, open, onOpenChange }: { t: Theme; testId: string; label: string; items: MenuItem[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const stops = useContext(TabStops)
  return (
    <div style={{ flexShrink: 0 }}>
      <Tip t={t} label={label}>
        <div
          testId={testId}
          role="button"
          aria-label={label}
          {...press(stops, () => onOpenChange(!open))}
          style={{ ...ring(stops, t), width: 26, height: 26, borderRadius: RADIUS.control, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', keyboardFocusDim: false, backgroundColor: open ? t.buttonHover : undefined, hover: { backgroundColor: t.buttonHover }, active: { backgroundColor: t.buttonActive } }}
        >
          <svg source={MORE_SVG} style={{ width: 16, height: 16, color: t.secondary }} />
        </div>
      </Tip>
      {open && (
        <FloatingLayer side="bottom" align="end" sideOffset={4} onMouseDownOutside={() => onOpenChange(false)} style={menuSurface(t)}>
          <MenuItems t={t} items={items} onDone={() => onOpenChange(false)} />
        </FloatingLayer>
      )}
    </div>
  )
}

/** One of many choices, for a window whose controls are stops for Tab: the chosen one, and a menu of them all with a tick at it. */
export function Picker({ t, value, options, onChange, testId, label, width }: {
  t: Theme
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (value: string) => void
  /** Each choice is `${testId}-${value}`. */
  testId: string
  label: string
  width: number
}) {
  return (
    <Select value={value} onValueChange={onChange} style={{ flexShrink: 0 }}>
      <SelectTrigger
        testId={testId}
        role="button"
        aria-label={label}
        style={({ open }) => ({ ...ring(true, t), display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, width, height: 26, paddingLeft: SPACE.small, paddingRight: SPACE.small, borderRadius: RADIUS.control, backgroundColor: open ? t.buttonHover : t.button, cursor: 'pointer', hover: { backgroundColor: t.buttonHover }, active: { backgroundColor: t.buttonActive } })}
      >
        <text style={{ color: t.text, fontSize: TYPE.small, flexGrow: 1, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{options.find((o) => o.value === value)?.label ?? ''}</text>
        <svg source={CHOICES_SVG} style={{ width: 12, height: 12, color: t.secondary, flexShrink: 0 }} />
      </SelectTrigger>
      <SelectContent
        side="bottom"
        align="end"
        sideOffset={4}
        // Escape is the menu's alone: what the control is in would close on it too.
        onKeyDown={(event) => event.key === 'escape' && event.stopPropagation()}
        style={{ ...menuSurface(t), width }}
      >
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} testId={`${testId}-${o.value}`} role="button" aria-label={o.label} aria-selected={o.value === value} style={({ highlighted }) => ({ ...menuRow(t, highlighted), gap: SPACE.small, cursor: 'pointer', active: { backgroundColor: t.buttonActive } })}>
            <div style={{ width: 10, height: 10, flexShrink: 0 }}>{o.value === value && <svg source={CHECK_SVG} style={{ width: 10, height: 10, color: t.text }} />}</div>
            <text style={{ color: t.text, fontSize: TYPE.small, flexGrow: 1, whiteSpace: 'nowrap' }}>{o.label}</text>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The strip at the foot of the panel: what the engine is doing or a message on the left, the keys of the view on the right. */
const DONE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="5.6"/><path d="M4.6 7.2l1.7 1.7 3.2-3.6"/></svg>'
const ALERT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 1.8 12.6 11.6H1.4z"/><path d="M7 5.6v2.6M7 10v.1"/></svg>'
const FAILED_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="7" r="5.6"/><path d="M5 5l4 4M9 5l-4 4"/></svg>'

/**
 * The strip at the foot of the panel: what the engine is doing or a message on the left, the keys of the view on the
 * right. A message carries a mark for what it is (done, a warning, a failure), so it is not told from the status by
 * its colour alone, and it fades in, so that it is seen to have arrived.
 */
export function Footer({ t, text, tone, busy, children }: { t: Theme; text: string; tone: 'status' | 'info' | 'warn' | 'error'; busy: boolean; children: ReactNode }) {
  const color = { status: t.tertiary, info: t.secondary, warn: t.warn, error: t.danger }[tone]
  const mark = busy ? null : tone === 'info' ? { svg: DONE_SVG, color: t.ok } : tone === 'warn' ? { svg: ALERT_SVG, color: t.warn } : tone === 'error' ? { svg: FAILED_SVG, color: t.danger } : null
  return (
    <div style={{ borderTopWidth: 1, borderColor: t.separator, display: 'flex', flexDirection: 'row', alignItems: 'center', height: 36, paddingLeft: SPACE.large, paddingRight: SPACE.medium, gap: SPACE.large, flexShrink: 0 }}>
      <motion.div key={tone === 'status' ? 'status' : text} initial={tone === 'status' ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: MOTION.settle, ease: 'easeOut' }} style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: SPACE.small, flexGrow: 1, minWidth: 0 }}>
        {busy && <div style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.accent, flexShrink: 0 }} />}
        {mark && <svg testId={`notice-${tone}`} source={mark.svg} style={{ width: 13, height: 13, color: mark.color, flexShrink: 0 }} />}
        <text testId="status" style={{ color, fontSize: TYPE.caption, minWidth: 0, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
          {text}
        </text>
      </motion.div>
      {children}
    </div>
  )
}

/** Centered message used by empty states. */
export function EmptyState({ t, title, body, action, testId, children }: {
  t: Theme
  title: string
  body?: string
  action?: { label: string; onClick: () => void }
  testId?: string
  children?: ReactNode
}) {
  return (
    <div testId={testId} style={{ flexGrow: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: SPACE.small, paddingLeft: SPACE.wide + SPACE.large, paddingRight: SPACE.wide + SPACE.large }}>
      <text style={{ color: t.text, fontSize: TYPE.title, fontWeight: 600 }}>{title}</text>
      {body && <text style={{ color: t.secondary, fontSize: TYPE.small, lineHeight: 18, textAlign: 'center' }}>{body}</text>}
      {action && (
        <div style={{ marginTop: SPACE.medium }}>
          <Button t={t} tone="primary" label={action.label} onClick={action.onClick} testId="empty-action" />
        </div>
      )}
      {children}
    </div>
  )
}
