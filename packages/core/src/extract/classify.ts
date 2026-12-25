// File classification: extension -> ItemKind, and how the content is read.
import { INDEXING_DEFAULTS, type UnreadSettings } from '../settings.ts'
import type { ItemKind, SourceConfig } from '../types.ts'
import { MAX_PICTURE_BYTES, MIN_PICTURE_BYTES } from './picture.ts'

/**
 * text: read directly (plain text, Markdown, CSV, source code).
 * document: extracted by Xberg in the extractor child process.
 * picture: embedded as a picture, with the text read in it.
 * audio: embedded as sound, a window of some seconds at a time.
 * video: embedded as a frame every few seconds, and its soundtrack as sound.
 * meta_only: catalogued by name and metadata only.
 */
export type ExtractMode = 'text' | 'document' | 'picture' | 'audio' | 'video' | 'meta_only'

export interface Classification {
  kind: ItemKind
  /** Lowercase extension without the dot, '' if none. */
  ext: string
  mode: ExtractMode
}

/** Larger files are catalogued as meta_only. */
export const SIZE_CAPS = {
  text: 10 * 1024 * 1024,
  /** CSV and TSV: a small table is a document, a large one is a data export that floods the index. */
  table: 256 * 1024,
  code: 2 * 1024 * 1024,
  document: 200 * 1024 * 1024,
} as const

const DOCUMENT: Record<string, ItemKind> = {
  pdf: 'pdf',
  docx: 'document', doc: 'document', odt: 'document', rtf: 'document', epub: 'document',
  xlsx: 'spreadsheet', xls: 'spreadsheet',
  pptx: 'presentation', ppt: 'presentation',
  html: 'text', htm: 'text',
}

const TEXT: Record<string, ItemKind> = {
  txt: 'text', text: 'text', md: 'text', markdown: 'text', mdx: 'text', rst: 'text', org: 'text',
  csv: 'spreadsheet', tsv: 'spreadsheet',
}

const CODE = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp',
  'hpp', 'm', 'mm', 'cs', 'php', 'sh', 'bash', 'zsh', 'fish', 'sql', 'lua', 'r', 'scala', 'dart', 'ex', 'exs', 'hs',
  'zig', 'vue', 'svelte', 'css', 'scss', 'json', 'yaml', 'yml', 'toml', 'ini', 'xml', 'gradle',
])

/** Known kinds that are only catalogued (iWork and OpenDocument formats Xberg was not tested on). */
const META_ONLY: Record<string, ItemKind> = {
  // Logs are machine output: slow to embed and rarely what a search is for.
  log: 'text',
  pages: 'document', numbers: 'spreadsheet', key: 'presentation', ods: 'spreadsheet', odp: 'presentation',
}

const MEDIA: Partial<Record<ItemKind, string[]>> = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'heic', 'heif', 'webp', 'tif', 'tiff', 'bmp', 'svg', 'ico', 'psd', 'raw', 'dng', 'cr2', 'cr3', 'nef', 'arw', 'avif'],
  audio: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'wma', 'alac'],
  video: ['mp4', 'mov', 'm4v', 'mkv', 'avi', 'webm', 'wmv', 'mpg', 'mpeg', '3gp'],
  archive: ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'dmg', 'iso'],
}
const MEDIA_KIND = new Map<string, ItemKind>()
for (const [kind, exts] of Object.entries(MEDIA)) for (const e of exts) MEDIA_KIND.set(e, kind as ItemKind)

/** Whether a file with this extension is code, unless its name makes it a secret. */
export const isCodeExt = (ext: string) => CODE.has(ext)

export function extOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** The picture, sound and film formats to read, for whichever of them is indexed. */
export interface MediaFormats {
  pictures?: ReadonlySet<string> | undefined
  audio?: ReadonlySet<string> | undefined
  video?: ReadonlySet<string> | undefined
}

/**
 * How files are filed and read under one set of settings: made once for many files, as a listing has. `media`: the
 * formats of pictures, recordings and videos to read; a file of any other is listed by name. Keys, certificates,
 * password and credential files are judged by name and never read: the rules are the `unread` lists of the
 * indexing settings.
 */
export function classifier(config: Pick<SourceConfig, 'includeCode'>, unread: Required<UnreadSettings> = INDEXING_DEFAULTS.unread, media: MediaFormats = {}): (path: string, size: number) => Classification {
  const secret = new Set(unread.extensions)
  const starts = unread.nameStarts.map((p) => p.toLowerCase())
  const has = unread.nameHas.map((w) => w.toLowerCase())
  return (path, size) => {
    const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 ? name.slice(dot + 1) : ''
    if (secret.has(ext) || starts.some((p) => name.startsWith(p)) || has.some((w) => name.includes(w))) return { kind: 'other', ext, mode: 'meta_only' }
    const doc = DOCUMENT[ext]
    if (doc) return { kind: doc, ext, mode: size <= SIZE_CAPS.document ? 'document' : 'meta_only' }
    const text = TEXT[ext]
    if (text) return { kind: text, ext, mode: size <= (text === 'spreadsheet' ? SIZE_CAPS.table : SIZE_CAPS.text) ? 'text' : 'meta_only' }
    if (CODE.has(ext)) return { kind: 'code', ext, mode: config.includeCode && size <= SIZE_CAPS.code ? 'text' : 'meta_only' }
    if (media.pictures?.has(ext) && size >= MIN_PICTURE_BYTES && size <= MAX_PICTURE_BYTES) return { kind: 'image', ext, mode: 'picture' }
    if (media.audio?.has(ext) && size > 0) return { kind: 'audio', ext, mode: 'audio' }
    if (media.video?.has(ext) && size > 0) return { kind: 'video', ext, mode: 'video' }
    return { kind: META_ONLY[ext] ?? MEDIA_KIND.get(ext) ?? 'other', ext, mode: 'meta_only' }
  }
}

export function classify(path: string, size: number, config: Pick<SourceConfig, 'includeCode'>, unread?: Required<UnreadSettings>, media: MediaFormats = {}): Classification {
  return classifier(config, unread, media)(path, size)
}
