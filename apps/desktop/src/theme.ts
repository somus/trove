export type Appearance = 'dark' | 'light'

export const FONT = '.SystemUIFont'

/** Every size the panel sets: five steps, in three weights (400, 500, 600). */
export const TYPE = { caption: 11, small: 12, body: 13, title: 15, query: 19 } as const

/** Every gap and inset the panel sets comes from these steps, so its parts line up on one rhythm. */
export const SPACE = { hair: 2, tight: 4, small: 8, medium: 12, large: 16, wide: 24 } as const

/** Seconds. Nothing the keys do waits on these: they soften what appears, they do not delay it. */
/** How many tiles stand on a line of the grid: the fewest and the most the user can choose, and what it is until they do. */
export const TILES = { fewest: 3, usual: 4, most: 5 }

export const MOTION = { quick: 0.12, settle: 0.18 } as const

/** How long a message stays in the footer, in milliseconds: one that reports, and one that warns or failed. */
export const NOTICE_MS = { info: 4000, problem: 8000 } as const

/** The side of an icon: in a badge or a line of captions, beside one line of text, at the start of a row of two lines, and over an empty state.
 * Trove's own icon is larger at each place, since its picture is a whole tile: beside a title, and over an empty state. */
export const ICON = { badge: 12, small: 16, row: 20, empty: 40, appTitle: 28, appEmpty: 64 } as const

/** Corner radii, from the smallest part to the largest. */
export const RADIUS = { badge: 4, control: 6, row: 8, card: 10 } as const

// Every <text> sets its colour explicitly: GPUI does not inherit `color`.
// Neutral greys and one accent (system blue). Green, amber and red only say a state: up to date, offline, destructive.
const THEMES = {
  dark: {
    surface: '#1C1C1E',
    /** The surface over the blurred window, where the window is blurred. */
    glass: '#1C1C1EEB',
    raised: '#FFFFFF0B',
    menu: '#2C2C2F',
    text: '#F2F2F4',
    secondary: '#A8A8AE',
    tertiary: '#7C7C84',
    separator: '#FFFFFF14',
    accent: '#0A84FF',
    accentHover: '#3395FF',
    accentActive: '#0071E0',
    onAccent: '#FFFFFF',
    accentWash: '#0A84FF24',
    selection: '#0A84FF59',
    matchWash: '#FFD60A2B',
    selectedRow: '#FFFFFF1C',
    hoverRow: '#FFFFFF0A',
    chip: '#FFFFFF12',
    chipHover: '#FFFFFF1F',
    button: '#FFFFFF14',
    buttonHover: '#FFFFFF1F',
    buttonActive: '#FFFFFF2E',
    tooltip: '#3A3A3D',
    border: '#FFFFFF1F',
    track: '#FFFFFF29',
    knob: '#FFFFFF',
    ok: '#30D158',
    warn: '#FFB340',
    warnWash: '#FF9F0A1F',
    danger: '#FF453A',
    dangerWash: '#FF453A26',
    scrollbar: '#FFFFFF33',
    icon: '#A8A8AE',
    shadow: '#00000066',
  },
  light: {
    surface: '#F5F5F7',
    glass: '#F5F5F7EE',
    raised: '#FFFFFFB8',
    menu: '#FFFFFF',
    text: '#1D1D1F',
    secondary: '#5C5C63',
    tertiary: '#85858C',
    separator: '#00000014',
    accent: '#007AFF',
    accentHover: '#1A88FF',
    accentActive: '#0066D6',
    onAccent: '#FFFFFF',
    accentWash: '#007AFF1A',
    selection: '#007AFF40',
    matchWash: '#FFCC004D',
    selectedRow: '#00000014',
    hoverRow: '#00000007',
    chip: '#0000000D',
    chipHover: '#00000017',
    button: '#0000000D',
    buttonHover: '#00000017',
    buttonActive: '#00000024',
    tooltip: '#2C2C2F',
    border: '#0000001F',
    track: '#00000026',
    knob: '#FFFFFF',
    ok: '#248A3D',
    warn: '#A65200',
    warnWash: '#FF9F0A26',
    danger: '#D70015',
    dangerWash: '#D7001514',
    scrollbar: '#00000033',
    icon: '#6E6E73',
    shadow: '#00000029',
  },
}

export type Theme = Omit<(typeof THEMES)['dark'], 'glass'>

/** `glass` lets the blurred window show through the surface: only where the window is blurred, or it is the desktop that shows. */
export function themeOf(appearance: Appearance, glass = false): Theme {
  const { glass: tinted, ...t } = THEMES[appearance]
  return glass ? { ...t, surface: tinted } : t
}
