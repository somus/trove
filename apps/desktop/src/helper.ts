/**
 * Client for native/hotkey-helper: spawns it and speaks newline-delimited JSON
 * (helper stdout = events, stdin = commands, stderr = logs). See the protocol
 * comment at the top of native/hotkey-helper/main.swift.
 */
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativePath } from '@trove/core/paths'
import { msg } from './i18n'
import type { ScreenFrame } from './macos-window'

export type HotkeySpec = { key: string; modifiers: string[] }

export type HelperEvent =
  | { type: 'ready'; pid: number; hotkeyRegistered: boolean; hotkey: HotkeySpec; dark: boolean; screen: ScreenFrame }
  | { type: 'hotkey' | 'showSearch' | 'showSources'; t: number; screen: ScreenFrame }
  | { type: 'togglePause' }
  /** The menu's Start at Login was chosen, or the menu was opened and may show an old state. */
  | { type: 'toggleLogin' | 'menu' }
  | { type: 'quit' }
  | { type: 'hotkeyRegistered'; ok: boolean; key: string; modifiers: string[] }
  | { type: 'folderChosen' | 'icon'; requestId: number; path: string | null }
  | { type: 'appActivated'; pid: number; bundleId: string }
  | { type: 'appearance'; dark: boolean }
  | { type: 'screen'; screen: ScreenFrame }

export type HelperCommand =
  | { cmd: 'setHotkey'; key: string; modifiers: string[] }
  | { cmd: 'setPaused'; paused: boolean }
  /** What the menu's Start at Login shows. Null takes the item away: this run cannot be started at login. */
  | { cmd: 'setLogin'; on: boolean | null }
  | { cmd: 'chooseFolder'; requestId: number }
  | { cmd: 'icon'; requestId: number; ext: string; dir: string }
  | { cmd: 'simulateHotkey' }
  | { cmd: 'simulateMenu'; index: number }
  | { cmd: 'screen' }

/** The words of the helper's menu and folder chooser: it has none of its own to translate. */
const HELPER_WORDS = {
  showSearch: msg('menu.showSearch'),
  settings: msg('menu.settings'),
  pause: msg('menu.pause'),
  resume: msg('menu.resume'),
  startAtLogin: msg('menu.startAtLogin'),
  quit: msg('menu.quit'),
  chooseFolder: msg('action.chooseFolder'),
  chooseFolderMessage: msg('action.chooseFolder.message'),
}

export function helperExecutable(): string {
  return process.env.TROVE_HOTKEY_HELPER ?? nativePath('trove-hotkey-helper')
}

export class HotkeyHelper {
  private readonly proc: ReturnType<typeof Bun.spawn<'pipe', 'pipe', 'inherit'>>
  /** What was asked of the helper and not yet answered: a folder, or an icon. */
  private readonly requests = new Map<number, (path: string | null) => void>()
  private nextRequest = 1
  pid = 0

  constructor(hotkey: HotkeySpec, private readonly onEvent: (e: HelperEvent) => void) {
    this.proc = Bun.spawn([helperExecutable()], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
      env: { ...process.env, TROVE_HOTKEY_KEY: hotkey.key, TROVE_HOTKEY_MODIFIERS: hotkey.modifiers.join('+'), TROVE_HELPER_WORDS: JSON.stringify(HELPER_WORDS) },
    })
    this.read()
  }

  private async read() {
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of this.proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true })
      let nl: number
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line) continue
        const event = JSON.parse(line) as HelperEvent
        if (event.type === 'ready') this.pid = event.pid
        if (event.type === 'folderChosen' || event.type === 'icon') {
          this.requests.get(event.requestId)?.(event.path)
          this.requests.delete(event.requestId)
        }
        this.onEvent(event)
      }
    }
    for (const resolve of this.requests.values()) resolve(null)
    this.requests.clear()
    console.error('[trove] hotkey helper exited')
  }

  send(cmd: HelperCommand) {
    this.proc.stdin.write(`${JSON.stringify(cmd)}\n`)
    this.proc.stdin.flush()
  }

  /** Shows an NSOpenPanel in the helper; resolves with the folder or null. */
  chooseFolder(): Promise<string | null> {
    const requestId = this.nextRequest++
    return new Promise((resolve) => {
      this.requests.set(requestId, resolve)
      this.send({ cmd: 'chooseFolder', requestId })
    })
  }

  /** The system's icon for files of that extension, as a PNG file; null when the helper cannot give one. */
  icon(ext: string): Promise<string | null> {
    const dir = join(tmpdir(), 'trove-icons')
    mkdirSync(dir, { recursive: true })
    const requestId = this.nextRequest++
    return new Promise((resolve) => {
      this.requests.set(requestId, resolve)
      // What is no plain extension has the icon of a file of no known type.
      this.send({ cmd: 'icon', requestId, ext: /^[a-z0-9]{1,12}$/.test(ext) ? ext : '', dir })
    })
  }

  kill() {
    this.proc.kill()
  }
}
