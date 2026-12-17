/** The folders first-run setup offers: where most people keep their files, those of them that are here. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { NativeRenderer } from '@gpuix/react'

import { msg } from './i18n'

/**
 * Asks for a folder with the desktop's own dialog: GNOME's zenity or KDE's kdialog on Linux, whichever is installed.
 * The toolkit's picker goes through the desktop portal there, which a bare window manager does not run, so it is the
 * last one tried; on a Mac and on Windows it is the system's own. Null when none was chosen.
 */
export async function pickFolder(renderer: Pick<NativeRenderer, 'promptForPaths'> | null): Promise<string | null> {
  for (const cmd of process.platform === 'linux' ? [['zenity', '--file-selection', '--directory', `--title=${msg('action.chooseFolder')}`], ['kdialog', '--getexistingdirectory', process.env.HOME ?? '/']] : []) {
    if (!Bun.which(cmd[0]!)) continue
    const proc = Bun.spawn(cmd, { stdin: 'ignore', stderr: 'ignore' })
    const path = (await new Response(proc.stdout).text()).trim()
    // A cancelled dialog exits non-zero with nothing printed.
    return (await proc.exited) === 0 && path ? path : null
  }
  return (await renderer?.promptForPaths?.({ directories: true, prompt: msg('action.chooseFolder') }))?.[0] ?? null
}

export type UsualFolder = { name: string; path: string }

export const usualFolders = (home = homedir()): UsualFolder[] =>
  ['Documents', 'Desktop', 'Downloads'].map((name) => ({ name, path: join(home, name) })).filter((f) => existsSync(f.path))
