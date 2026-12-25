// What core knows of the plugin for folders, which is a package of its own (packages/source-folder): its id, the
// settings its session is opened with, and whether a folder is there.
import { accessSync, constants, statSync } from 'node:fs'
import type { MediaFormats } from '../extract/classify.ts'
import type { indexingInForce } from '../settings.ts'
import { type FolderSource, folderRules } from '../types.ts'
import type { Config } from './plugin.ts'

export const FOLDER_PLUGIN = 'folder'

/** The folder, when it exists and can be read: only then is a missing file really gone. */
export function folderPresent(root: string): boolean {
  try {
    if (!statSync(root).isDirectory()) return false
    // Windows has no search permission on a folder to ask about.
    accessSync(root, process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * The settings a folder's session is opened with: the folder where it is now, its own rules, and the settings in
 * force that every folder shares, as plain data. The plugin reads no settings of its own, so a change to any of
 * these opens its session again.
 */
export function folderConfig(source: FolderSource, folder: string, policy: ReturnType<typeof indexingInForce>, media: MediaFormats): Config {
  const g = policy.exclude
  const own = folderRules(source)
  const formats = (exts: ReadonlySet<string> | undefined) => (exts ? { exts: [...exts] } : null)
  const [pictures, audio, video] = [formats(media.pictures), formats(media.audio), formats(media.video)]
  return {
    folder,
    exclude: [...g.patterns, ...own.exclude],
    includeCode: own.includeCode,
    readAnyway: own.readAnyway,
    hidden: g.hidden,
    folders: g.folders,
    projectFolders: g.projectFolders,
    projectMarkers: g.projectMarkers,
    packages: g.packages,
    // The formats that are read now. One that is not read is not given, and makes no folder a dataset.
    ...(pictures ? { pictures: pictures.exts } : {}),
    ...(audio ? { audio: audio.exts } : {}),
    ...(video ? { video: video.exts } : {}),
  }
}
