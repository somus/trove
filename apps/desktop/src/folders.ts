/** The folders first-run setup offers: where most people keep their files, those of them that are here. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type UsualFolder = { name: string; path: string }

export const usualFolders = (home = homedir()): UsualFolder[] =>
  ['Documents', 'Desktop', 'Downloads'].map((name) => ({ name, path: join(home, name) })).filter((f) => existsSync(f.path))
