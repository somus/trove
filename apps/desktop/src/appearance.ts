import type { Appearance } from './theme'

/**
 * Whether the system is set to light or dark as a window opens: the Mac's own setting, GNOME's, which KDE and others
 * mirror, or the app theme of Windows. Dark when nothing says. TROVE_THEME forces one.
 */
export function systemAppearance(): Appearance {
  const forced = process.env.TROVE_THEME
  if (forced === 'light' || forced === 'dark') return forced
  try {
    if (process.platform === 'darwin') {
      // The key is there only while the system is dark.
      return /dark/i.test(Bun.spawnSync(['defaults', 'read', '-g', 'AppleInterfaceStyle'], { timeout: 500 }).stdout.toString()) ? 'dark' : 'light'
    }
    if (process.platform === 'win32') {
      const theme = Bun.spawnSync(['reg', 'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'], { timeout: 500, windowsHide: true }).stdout.toString()
      return /0x1/.test(theme) ? 'light' : 'dark'
    }
    const scheme = Bun.spawnSync(['gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme'], { timeout: 500 }).stdout.toString()
    return /default|light/.test(scheme) ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}
