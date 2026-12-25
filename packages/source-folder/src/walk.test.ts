import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileFlags } from './flags.ts'
import { hashFile, sameHash } from '@trove/core/fs/hash'
import { folderFiles, isIgnoredPath, makeIgnore, walk } from './walk.ts'

const root = mkdtempSync(join(tmpdir(), 'trove-walk-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function touch(rel: string, body = 'x') {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), body)
}

touch('a.txt')
touch('docs/b.md')
touch('docs/deep/c.pdf')
touch('.hidden.txt')
touch('.config/d.txt')
touch('node_modules/pkg/index.js')
touch('proj/.git/HEAD')
touch('Thing.app/Contents/Info.plist')
touch('Book.Pages/index.xml')
touch('build/out.txt')
touch('docs/skip.tmp')
symlinkSync(join(root, 'docs'), join(root, 'link'))

describe('walk', () => {
  test('hears the names of each folder\'s files before they are yielded, as folderFiles lists them', () => {
    const ignore = makeIgnore(root, { excludeGlobs: ['**/*.tmp'] })
    const heard = new Map<string, string[]>()
    const yielded: string[] = []
    for (const f of walk(root, ignore, { onFolder: (rel, names) => void heard.set(rel, [...names].sort()) })) {
      expect(heard.has(dirname(f.rel) === '.' ? '' : dirname(f.rel))).toBe(true)
      yielded.push(f.rel)
    }
    expect(heard.get('docs')).toEqual(['b.md'])
    expect(heard.get('')).toEqual(['a.txt'])
    for (const [rel, names] of heard) expect(folderFiles(root, rel, ignore).sort()).toEqual(names)
    expect(yielded.length).toBe([...heard.values()].flat().length)
  })

  test('default ignore rules: hidden, node_modules, VCS, packages, symlinks', () => {
    const files = [...walk(root, makeIgnore(root))].map((f) => f.rel).sort()
    expect(files).toEqual(['a.txt', 'build/out.txt', 'docs/b.md', 'docs/deep/c.pdf', 'docs/skip.tmp'])
  })

  test('user globs prune directories and files', () => {
    const ignore = makeIgnore(root, { excludeGlobs: ['build', '**/*.tmp'] })
    const files = [...walk(root, ignore)].map((f) => f.rel).sort()
    expect(files).toEqual(['a.txt', 'docs/b.md', 'docs/deep/c.pdf'])
    // A pattern for what is inside a folder leaves the folder out in one step, not entry by entry.
    const inside = makeIgnore(root, { excludeGlobs: ['docs/**'] })
    expect(inside('docs', true)).toBe('pattern')
    expect(inside('docs', false)).toBe(false)
    expect(inside('a.txt', false)).toBe(false)
  })

  test('includeHidden', () => {
    const files = [...walk(root, makeIgnore(root, { includeHidden: true }))].map((f) => f.rel)
    expect(files).toContain('.hidden.txt')
    expect(files).toContain('.config/d.txt')
    expect(files).not.toContain('proj/.git/HEAD')
  })

  test('entries carry stat fields', () => {
    const a = [...walk(root, makeIgnore(root))].find((f) => f.rel === 'a.txt')!
    expect(a.size).toBe(1)
    expect(a.inode).toBeGreaterThan(0)
    expect(a.mtimeMs).toBeGreaterThan(0)
  })

  // chmod takes nothing away on Windows.
  test.skipIf(process.platform === 'win32')('unreadable folders are reported, not silently skipped; from starts below the root', () => {
    touch('locked/x.txt')
    chmodSync(join(root, 'locked'), 0o000)
    try {
      const errors: [string, string | undefined, boolean][] = []
      const files = [...walk(root, makeIgnore(root), { onError: (rel, err, isDir) => errors.push([rel, err.code, isDir]) })].map((f) => f.rel)
      expect(files).not.toContain('locked/x.txt')
      expect(errors).toEqual([['locked', 'EACCES', true]])
      const gone: string[] = []
      expect([...walk(root, makeIgnore(root), { from: 'missing', onError: (rel) => gone.push(rel) })]).toEqual([])
      expect(gone).toEqual(['missing'])
      expect([...walk(root, makeIgnore(root), { from: 'docs' })].map((f) => f.rel).sort()).toEqual(['docs/b.md', 'docs/deep/c.pdf', 'docs/skip.tmp'])
    } finally {
      chmodSync(join(root, 'locked'), 0o755)
      rmSync(join(root, 'locked'), { recursive: true })
    }
  })

  test.skipIf(process.platform !== 'darwin')('entries carry BSD file flags', () => {
    touch('flagged.txt')
    const p = join(root, 'flagged.txt')
    expect(Bun.spawnSync(['chflags', 'hidden', p]).exitCode).toBe(0)
    try {
      // UF_HIDDEN; SF_DATALESS (iCloud placeholders) sits in the same field.
      expect(fileFlags(p) & 0x8000).toBe(0x8000)
      const f = [...walk(root, makeIgnore(root))].find((e) => e.rel === 'flagged.txt')!
      expect(f.flags & 0x8000).toBe(0x8000)
      expect([...walk(root, makeIgnore(root))].find((e) => e.rel === 'a.txt')!.flags).toBe(0)
    } finally {
      rmSync(p)
    }
  })

  test('isIgnoredPath checks every ancestor', () => {
    const ignore = makeIgnore(root, { excludeGlobs: ['build'] })
    expect(isIgnoredPath(ignore, 'node_modules/x/y.js', false)).toBe(true)
    expect(isIgnoredPath(ignore, 'build/out.txt', false)).toBe(true)
    expect(isIgnoredPath(ignore, 'Thing.app/Contents/Info.plist', false)).toBe(true)
    expect(isIgnoredPath(ignore, 'docs/.DS_Store', false)).toBe(true)
    expect(isIgnoredPath(ignore, 'docs/deep/c.pdf', false)).toBe(false)
  })
})

describe('code projects', () => {
  const proj = mkdtempSync(join(tmpdir(), 'trove-proj-'))
  afterAll(() => rmSync(proj, { recursive: true, force: true }))
  for (const f of [
    'notes/build/plan.md', 'notes/dist/list.md', 'app/package.json', 'app/README.md', 'app/dist/bundle.md',
    'app/docs/build/index.md', 'app/venv/lib.md', 'app/src/guide.md', 'Pods/pod.md', 'samples/.metadata_never_index',
    'samples/fake.md', 'cache.noindex/x.md',
  ]) {
    mkdirSync(dirname(join(proj, f)), { recursive: true })
    writeFileSync(join(proj, f), 'x')
  }

  test('build output is skipped inside a project and kept outside one', () => {
    const ignore = makeIgnore(proj)
    expect([...walk(proj, ignore)].map((e) => e.rel).sort()).toEqual([
      'app/README.md', 'app/package.json', 'app/src/guide.md', 'notes/build/plan.md', 'notes/dist/list.md',
    ])
    expect(isIgnoredPath(ignore, 'app/dist/bundle.md', false)).toBe(true)
    expect(isIgnoredPath(ignore, 'notes/dist/list.md', false)).toBe(false)
  })
})

describe('hash', () => {
  test('sha-256 of file content', async () => {
    const h = await hashFile(join(root, 'a.txt'))
    expect(h.length).toBe(32)
    expect(Buffer.from(h).toString('hex')).toBe(new Bun.CryptoHasher('sha256').update('x').digest('hex'))
    expect(sameHash(h, await hashFile(join(root, 'docs/b.md')))).toBe(true)
    expect(sameHash(null, h)).toBe(false)
  })
})
