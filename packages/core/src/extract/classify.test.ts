import { describe, expect, test } from 'bun:test'
import { classify, extOf, SIZE_CAPS } from './classify.ts'

const off = { includeCode: false }
const on = { includeCode: true }

describe('classify', () => {
  test('documents go to the extractor', () => {
    expect(classify('a/Report.PDF', 1000, off)).toEqual({ kind: 'pdf', ext: 'pdf', mode: 'document' })
    expect(classify('letter.docx', 1000, off)).toEqual({ kind: 'document', ext: 'docx', mode: 'document' })
    expect(classify('budget.xlsx', 1000, off)).toEqual({ kind: 'spreadsheet', ext: 'xlsx', mode: 'document' })
    expect(classify('deck.pptx', 1000, off)).toEqual({ kind: 'presentation', ext: 'pptx', mode: 'document' })
    expect(classify('page.html', 1000, off)).toEqual({ kind: 'text', ext: 'html', mode: 'document' })
  })

  test('text-like files are read directly', () => {
    expect(classify('notes.md', 10, off)).toEqual({ kind: 'text', ext: 'md', mode: 'text' })
    expect(classify('todo.txt', 10, off)).toEqual({ kind: 'text', ext: 'txt', mode: 'text' })
    expect(classify('data.csv', 10, off)).toEqual({ kind: 'spreadsheet', ext: 'csv', mode: 'text' })
  })

  test('source code is text only with includeCode', () => {
    expect(classify('src/main.ts', 10, off)).toEqual({ kind: 'code', ext: 'ts', mode: 'meta_only' })
    expect(classify('src/main.ts', 10, on)).toEqual({ kind: 'code', ext: 'ts', mode: 'text' })
    expect(classify('big.ts', SIZE_CAPS.code + 1, on).mode).toBe('meta_only')
  })

  test('media, archives, iWork and unknown types are meta_only', () => {
    expect(classify('IMG_0001.HEIC', 10, on)).toEqual({ kind: 'image', ext: 'heic', mode: 'meta_only' })
    expect(classify('song.mp3', 10, on)).toEqual({ kind: 'audio', ext: 'mp3', mode: 'meta_only' })
    expect(classify('clip.mov', 10, on)).toEqual({ kind: 'video', ext: 'mov', mode: 'meta_only' })
    expect(classify('backup.zip', 10, on)).toEqual({ kind: 'archive', ext: 'zip', mode: 'meta_only' })
    expect(classify('plan.pages', 10, on)).toEqual({ kind: 'document', ext: 'pages', mode: 'meta_only' })
    expect(classify('Makefile', 10, on)).toEqual({ kind: 'other', ext: '', mode: 'meta_only' })
    expect(classify('thing.xyz', 10, on)).toEqual({ kind: 'other', ext: 'xyz', mode: 'meta_only' })
  })

  test('size caps', () => {
    expect(classify('huge.txt', SIZE_CAPS.text + 1, off)).toEqual({ kind: 'text', ext: 'txt', mode: 'meta_only' })
    expect(classify('huge.pdf', SIZE_CAPS.document + 1, off)).toEqual({ kind: 'pdf', ext: 'pdf', mode: 'meta_only' })
  })

  test('extOf', () => {
    expect(extOf('a.b/c')).toBe('')
    expect(extOf('.bashrc')).toBe('')
    expect(extOf('dir/archive.tar.GZ')).toBe('gz')
  })
})

test('logs and large tables are catalogued by name only', () => {
  const mode = (path: string, size: number) => classify(path, size, { includeCode: false }).mode
  expect(mode('run/server.log', 1000)).toBe('meta_only')
  expect(mode('contacts.csv', 20_000)).toBe('text')
  expect(mode('export/posts.csv', 2_000_000)).toBe('meta_only')
  expect(mode('notes.md', 2_000_000)).toBe('text')
})

test('files that look like keys or credentials are never read, whatever their type', () => {
  const on = { includeCode: true }
  for (const path of ['keys/server.pem', 'Secrets.md', 'credentials.json', 'passwords.txt', 'ssh/id_ed25519', 'backup.kdbx', 'Chrome Passwords.csv', 'bitwarden_export_2026.csv', 'logins.csv', 'aside-recovery-key-2026-06-24.txt', 'home_assistant_backup_emergency_kit_10_26.txt', '2FA Backup Codes.pdf']) {
    expect(classify(path, 100, on).mode).toBe('meta_only')
  }
  expect(classify('keynote-notes.md', 100, on).mode).toBe('text')
})

test('pictures are read only when asked for, in the formats given, and not when tiny or huge', () => {
  const read = new Set(['jpg', 'png'])
  const mode = (path: string, size: number, pictures?: Set<string>) => classify(path, size, { includeCode: false }, undefined, { pictures })
  expect(mode('trip/IMG_0042.JPG', 2_000_000)).toEqual({ kind: 'image', ext: 'jpg', mode: 'meta_only' })
  expect(mode('trip/IMG_0042.JPG', 2_000_000, read)).toEqual({ kind: 'image', ext: 'jpg', mode: 'picture' })
  expect(mode('trip/IMG_0043.heic', 2_000_000, read).mode).toBe('meta_only')
  expect(mode('app/icon.png', 900, read).mode).toBe('meta_only')
  expect(mode('scans/poster.png', 300_000_000, read).mode).toBe('meta_only')
  expect(mode('password-photo.jpg', 2_000_000, read).mode).toBe('meta_only')
})

test('recordings are read only when asked for, in the formats given', () => {
  const audio = new Set(['m4a', 'mp3'])
  const mode = (path: string, size: number, on = true) => classify(path, size, { includeCode: false }, undefined, on ? { audio } : {})
  expect(mode('memos/call.M4A', 2_000_000, false)).toEqual({ kind: 'audio', ext: 'm4a', mode: 'meta_only' })
  expect(mode('memos/call.M4A', 2_000_000)).toEqual({ kind: 'audio', ext: 'm4a', mode: 'audio' })
  expect(mode('memos/voice.opus', 2_000_000).mode).toBe('meta_only')
  expect(mode('memos/empty.mp3', 0).mode).toBe('meta_only')
  expect(mode('recovery-key.mp3', 2_000_000).mode).toBe('meta_only')
})

test('videos are read only when asked for, in the formats given', () => {
  const video = new Set(['mp4', 'mov'])
  const mode = (path: string, on = true) => classify(path, 2_000_000, { includeCode: false }, undefined, on ? { video } : {})
  expect(mode('trips/beach.MOV', false)).toEqual({ kind: 'video', ext: 'mov', mode: 'meta_only' })
  expect(mode('trips/beach.MOV')).toEqual({ kind: 'video', ext: 'mov', mode: 'video' })
  expect(mode('trips/old.mkv').mode).toBe('meta_only')
})
