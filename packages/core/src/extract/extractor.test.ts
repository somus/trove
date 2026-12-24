// Integration: the real Xberg child process and (when native/bin/ocr-helper is built) Apple Vision OCR.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { chunkText } from './chunk.ts'
import { classify } from './classify.ts'
import { createExtractor, looksLikeData, sandboxCommand, Unreadable } from './extractor.ts'
import { sandboxState, sandboxed, seccompFilter, strictCommand } from './sandbox.ts'
import { defaultOcr } from './ocr.ts'
import { FfmpegPictures, jpegTaken, takenDay, VisionPictures } from './picture.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const ocr = defaultOcr()
const extractor = createExtractor({ ocr })
const tmp = mkdtempSync(join(tmpdir(), 'trove-extract-'))
afterAll(async () => {
  await extractor.close()
  rmSync(tmp, { recursive: true, force: true })
})

const run = (name: string, dir = fixtures) => extractor.extract(join(dir, name), classify(name, 1000, { includeCode: false }))

const helper = join(import.meta.dir, '..', '..', '..', '..', 'native', 'bin', 'ocr-helper')
const ffmpeg = Bun.which('ffmpeg')
/** The fixture with an Exif part saying when it was taken, as a camera writes it. */
function takenAt(written: string, little = true, orientation = 1): Uint8Array {
  const tiff = new Uint8Array(8 + 30 + 18 + 20)
  const v = new DataView(tiff.buffer)
  tiff.set(new TextEncoder().encode(little ? 'II' : 'MM'), 0)
  v.setUint16(2, 42, little)
  v.setUint32(4, 8, little)
  const entry = (at: number, tag: number, type: number, count: number) => {
    v.setUint16(at, tag, little)
    v.setUint16(at + 2, type, little)
    v.setUint32(at + 4, count, little)
  }
  // The first directory: which way up the picture is, and where the Exif directory starts.
  v.setUint16(8, 2, little)
  entry(10, 0x0112, 3, 1)
  v.setUint16(18, orientation, little)
  entry(22, 0x8769, 4, 1)
  v.setUint32(30, 38, little)
  // The Exif directory: when it was taken, as text after it.
  v.setUint16(38, 1, little)
  entry(40, 0x9003, 2, 20)
  v.setUint32(48, 56, little)
  tiff.set(new TextEncoder().encode(written), 56)
  const head = new Uint8Array(10)
  head.set([0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0])
  new DataView(head.buffer).setUint16(2, 8 + tiff.length)
  const jpeg = readFileSync(join(fixtures, 'sample-picture.jpg'))
  return Buffer.concat([jpeg.subarray(0, 2), head, tiff, jpeg.subarray(2)])
}
const JUNE_14 = Date.UTC(2024, 5, 14, 12) / 1000

describe('when a picture was taken', () => {
  test('is read from a JPEG, whichever way its numbers are written', () => {
    expect(jpegTaken(takenAt('2024:06:14 10:22:01'))).toBe(JUNE_14)
    expect(jpegTaken(takenAt('2024:06:14 23:59:59', false))).toBe(JUNE_14)
  })

  test('is absent for a picture that does not say, a clock never set, and a header that ends early', () => {
    expect(jpegTaken(readFileSync(join(fixtures, 'sample-picture.jpg')))).toBeUndefined()
    expect(jpegTaken(takenAt('0000:00:00 00:00:00'))).toBeUndefined()
    expect(takenDay('          ')).toBeUndefined()
    expect(jpegTaken(takenAt('2024:06:14 10:22:01').subarray(0, 40))).toBeUndefined()
    expect(jpegTaken(new Uint8Array([1, 2, 3]))).toBeUndefined()
  })

  test.skipIf(!ffmpeg)('comes with the picture where ffmpeg makes it ready', async () => {
    const file = join(tmp, 'taken.jpg')
    writeFileSync(file, takenAt('2024:06:14 10:22:01'))
    expect((await new FfmpegPictures(ffmpeg!, null, false).read(file, { text: false })).taken).toBe(JUNE_14)
  })

  test.skipIf(!existsSync(helper))('comes with the picture on macOS', async () => {
    const file = join(tmp, 'taken-mac.jpg')
    writeFileSync(file, takenAt('2024:06:14 10:22:01'))
    const r = await createExtractor({ pictures: new VisionPictures(helper), ocrOn: () => false }).extract(file, { kind: 'image', ext: 'jpg', mode: 'picture' })
    expect(r!.taken).toBe(JUNE_14)
  })
})

/** Width and height of a JPEG, from its frame header. */
function jpegSize(file: Uint8Array): [number, number] {
  const v = new DataView(file.buffer, file.byteOffset, file.length)
  for (let at = 2; ; at += 2 + v.getUint16(at + 2)) {
    const marker = v.getUint8(at + 1)
    if (marker >= 0xc0 && marker <= 0xc2) return [v.getUint16(at + 7), v.getUint16(at + 5)]
  }
}

describe.skipIf(!ffmpeg)('pictures through ffmpeg', () => {
  const pictures = new FfmpegPictures(ffmpeg!, null, false)

  test('a picture comes back as a JPEG no larger than the model is given', async () => {
    const p = await pictures.read(join(fixtures, 'sample-picture.jpg'), { text: false })
    expect(jpegSize(p.image)).toEqual([452, 640])
    expect(jpegSize(await pictures.thumbnail(join(fixtures, 'sample-picture.jpg'), 96))).toEqual([68, 96])
  })

  test('a photo saved on its side comes back upright', async () => {
    // The same picture, marked as turned a quarter (orientation 6): ffmpeg 9 turns it, older ones did not.
    const file = join(tmp, 'sideways.jpg')
    writeFileSync(file, takenAt('2024:06:14 10:22:01', true, 6))
    expect(jpegSize((await pictures.read(file, { text: false })).image)).toEqual([640, 452])
  })

  test('a file that is not a picture under its name is not tried again', async () => {
    const bad = join(tmp, 'not-a-photo.png')
    writeFileSync(bad, 'not a picture at all')
    await expect(pictures.read(bad, { text: false })).rejects.toBeInstanceOf(Unreadable)
  })
})

describe.skipIf(!existsSync(helper))('pictures on macOS', () => {
  const pictures = new VisionPictures(helper)
  const picture = (ocrOn: boolean) => createExtractor({ pictures, ocrOn: () => ocrOn }).extract(join(fixtures, 'sample-picture.jpg'), { kind: 'image', ext: 'jpg', mode: 'picture' })

  test('a picture comes back as a JPEG for the model, with the text in it', async () => {
    const r = (await picture(true))!
    expect([...r.picture!.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff])
    expect(r.text).toContain('Mary had neither genius nor taste')
    expect(r.ocrHeld).toBeUndefined()
  })

  test('with OCR off the picture is still made ready, and its text is noted as unread', async () => {
    const r = (await picture(false))!
    expect(r.picture!.length).toBeGreaterThan(1000)
    expect(r).toMatchObject({ text: '', ocrHeld: 1 })
  })

  test('a file that is not a picture under its name is not tried again', async () => {
    const bad = join(tmp, 'broken.jpg')
    writeFileSync(bad, 'not a picture at all')
    await expect(pictures.read(bad, { text: true })).rejects.toBeInstanceOf(Unreadable)
  })
})

describe('extractor', () => {
  test.each([
    ['sample.docx', 'truth universally acknowledged'],
    ['sample.rtf', 'Netherfield Park is let'],
    ['sample-text.pdf', 'single man in possession'],
    ['sample.xlsx', 'Carriage to Netherfield'],
    ['sample.pptx', 'Mr. Darcy declines to dance'],
    ['sample.html', 'muddy fields'],
    ['sample.md', 'waited on Mr. Bingley'],
    ['sample.txt', 'This was invitation enough'],
  ])('%s', async (name, needle) => {
    const r = await run(name)
    expect(r).not.toBeNull()
    expect(r!.text.replace(/\s+/g, ' ')).toContain(needle)
  })

  test('PDF and slides keep page spans', async () => {
    const pdf = (await run('sample-text.pdf'))!
    expect(pdf.pages?.map((p) => p.page)).toEqual([1])
    const pptx = (await run('sample.pptx'))!
    expect(pptx.pages?.length).toBe(2)
    const chunks = chunkText(pptx.text, { pages: pptx.pages })
    expect(chunks[0]!.page).toBe(1)
  })

  test('HTML becomes Markdown with headings and a title', async () => {
    const r = (await run('sample.html'))!
    expect(r.title).toBe('Longbourn Letters')
    expect(r.text).toContain('## Elizabeth walks')
    // What the head says is not written at the top of the text, where it would open every snippet.
    expect(r.text).toStartWith('# Longbourn Letters')
  })

  test('a rule at the top of an HTML page with no head is kept', async () => {
    writeFileSync(join(tmp, 'rule.html'), '<html><body><hr><p>key: value</p><hr><p>After the rules.</p></body></html>')
    expect((await run('rule.html', tmp))!.text).toBe('---\n\nkey: value\n\n---\n\nAfter the rules.\n')
  })

  test('a link of an HTML page keeps its address, so the link of a message that is only HTML can be opened', async () => {
    writeFileSync(join(tmp, 'link.html'), '<html><body><p>Fill in <a href="https://example.org/form?id=7&amp;lang=en">the form</a> by Friday.</p></body></html>')
    expect((await run('link.html', tmp))!.text).toBe('Fill in [the form](https://example.org/form?id=7&lang=en) by Friday.\n')
  })

  test.skipIf(!ocr)('scanned PDF pages are OCRed', async () => {
    const r = (await run('sample-scan.pdf'))!
    expect(r.ocrPages).toBe(1)
    expect(r.text).toContain('Mary had neither genius nor taste')
  }, 120_000)

  test('binary content in a text file gives null', async () => {
    writeFileSync(join(tmp, 'bin.txt'), new Uint8Array([104, 105, 0, 1, 2]))
    expect(await run('bin.txt', tmp)).toBeNull()
  })

  test('a corrupt document is an ordinary error and the child keeps working', async () => {
    writeFileSync(join(tmp, 'broken.pdf'), '%PDF-1.7\nthis is not really a pdf')
    await expect(run('broken.pdf', tmp)).rejects.toThrow()
    expect((await run('sample.docx'))!.text).toContain('truth universally')
  })

  test('a timeout kills the child and the next call starts a fresh one', async () => {
    const quick = createExtractor({ timeoutMs: 1 })
    try {
      await expect(quick.extract(join(fixtures, 'sample-text.pdf'), classify('x.pdf', 1, { includeCode: false }))).rejects.toThrow(/timed out/)
      // Such a file is not one to try again.
      await expect(quick.extract(join(fixtures, 'sample-text.pdf'), classify('x.pdf', 1, { includeCode: false }))).rejects.toBeInstanceOf(Unreadable)
    } finally {
      await quick.close()
    }
    expect((await run('sample.xlsx'))!.text).toContain('Household')
  })
})

describe('data dumps', () => {
  test('lists, tables and logs are told apart from writing', () => {
    const repeat = (line: (i: number) => string) => Array.from({ length: 400 }, (_, i) => line(i)).join('\n')
    expect(looksLikeData(repeat((i) => `##token${i}`))).toBe(true)
    expect(looksLikeData(repeat((i) => `${i.toString(16)};LATIN CAPITAL LETTER A WITH GRAVE;Lu;0;L;;;;;N`))).toBe(true)
    expect(looksLikeData(repeat((i) => `src/crates/project_panel/file_${i}.rs`))).toBe(true)
    expect(looksLikeData(repeat((i) => `Jan 13 01:22:${i % 60} (none) kern.warn kernel: acc_id=0 expires=-1 status=408`))).toBe(true)
    expect(looksLikeData(repeat((i) => `On day ${i} the tomato plants in the garden needed water again, so we carried it up from the well.`))).toBe(false)
    expect(looksLikeData(repeat((i) => `[12/03/24, 10:${i % 60}] Asha: are we still meeting at the library after lunch today?`))).toBe(false)
    // Too short to judge.
    expect(looksLikeData('milk\neggs\nbread')).toBe(false)
  })
})

describe('limits and cancellation', () => {
  test('text past maxChars is cut and flagged, for pages and for plain content', async () => {
    const small = createExtractor({ maxChars: 100 })
    try {
      for (const name of ['sample-text.pdf', 'sample.docx', 'sample.txt']) {
        const r = (await small.extract(join(fixtures, name), classify(name, 1000, { includeCode: false })))!
        expect({ name, truncated: r.truncated }).toEqual({ name, truncated: true })
        expect(r.text.length).toBeLessThanOrEqual(100)
        for (const p of r.pages ?? []) expect(p.charEnd).toBeLessThanOrEqual(r.text.length)
      }
    } finally {
      await small.close()
    }
    expect((await run('sample.docx'))!.truncated).toBe(false)
  })

  test('an abort kills the extractor child and the next call starts a fresh one', async () => {
    const ac = new AbortController()
    // Shares the child, so it fails with the abort too; it is retried by the queue in real use.
    const pending = run('sample-text.pdf').catch(() => null)
    const aborted = extractor.extract(join(fixtures, 'sample.docx'), classify('sample.docx', 1, { includeCode: false }), { signal: ac.signal })
    ac.abort()
    await expect(aborted).rejects.toThrow(/abort/)
    await pending
    expect((await run('sample.pptx'))!.text).toContain('Mr. Darcy declines')
  })

  test('with OCR turned off a scanned page is left unread and counted', async () => {
    const off = createExtractor({ ocr: { name: 'never', ocrPdf: () => Promise.reject(new Error('OCR ran')) }, ocrOn: () => false })
    try {
      const r = await off.extract(join(fixtures, 'sample-scan.pdf'), classify('sample-scan.pdf', 1000, { includeCode: false }))
      expect(r).toMatchObject({ ocrPages: 0, ocrHeld: 1 })
      expect((await off.extract(join(fixtures, 'sample-text.pdf'), classify('sample-text.pdf', 1000, { includeCode: false })))!.ocrHeld).toBeUndefined()
    } finally {
      await off.close()
    }
  })

  test.skipIf(!ocr)('OCR waits in beforePage between pages and an abort kills the helper', async () => {
    let gates = 0
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const job = ocr!.ocrPdf(join(fixtures, 'sample-scan.pdf'), [1], {
      beforePage: async () => {
        gates++
        await held
      },
    })
    await Bun.sleep(300)
    expect(gates).toBe(1) // paused before the page; nothing recognised yet
    release()
    expect((await job)[0]!.text).toContain('Mary had neither genius')

    const ac = new AbortController()
    const t0 = performance.now()
    const aborted = ocr!.ocrPdf(join(fixtures, 'sample-scan.pdf'), [1], { signal: ac.signal })
    setTimeout(() => ac.abort(), 20)
    await expect(aborted).rejects.toThrow(/abort/i)
    expect(performance.now() - t0).toBeLessThan(2000)
  }, 120_000)
})

test('a file that makes the parser hold too much memory is stopped and not offered again', async () => {
  // A PDF of many pages keeps the parser busy for long enough to be measured; any process holds more than a megabyte.
  // The time grows with the square of the pages: 4,000 took 15 s.
  const pages = 1000
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${4 + 2 * i} 0 R`).join(' ')}] /Count ${pages} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for (let i = 0; i < pages; i++) {
    const stream = `BT /F1 12 Tf 72 720 Td (Page ${i + 1} of the minutes of a long meeting about the kitchen roof.) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + 2 * i} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => {
    const at = pdf.length
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`
    return at
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  const big = join(tmp, 'long.pdf')
  writeFileSync(big, pdf)
  const tight = createExtractor({ ocr: null, maxMemoryBytes: 1024 * 1024, memoryPollMs: 10 })
  try {
    const failed = await tight.extract(big, classify(big, 1, { includeCode: false })).then(() => null, (e: Error) => e)
    expect(failed).toBeInstanceOf(Unreadable)
    expect(failed!.message).toMatch(/more than 1 MB of memory/)
    // The next file gets a new child, and the limit it is given.
    const roomy = createExtractor({ ocr: null })
    expect((await roomy.extract(big, classify(big, 1, { includeCode: false })))!.text).toContain(`Page ${pages} of the minutes`)
    await roomy.close()
  } finally {
    await tight.close()
  }
}, 60_000)

describe.skipIf(process.platform !== 'darwin')('extractor sandbox', () => {
  test('the no-network profile blocks connections, even to localhost', async () => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') })
    const script = join(tmp, 'net.ts')
    writeFileSync(
      script,
      `try { const r = await fetch('http://127.0.0.1:${server.port}/'); console.log('connected', r.status) } catch (e) { console.log('blocked', e.code ?? e.message) }`,
    )
    try {
      // Async spawns: the server in this process must keep answering.
      const output = (cmd: string[]) => new Response(Bun.spawn(cmd, { stdout: 'pipe' }).stdout).text()
      expect(await output([process.execPath, script])).toContain('connected 200')
      expect(await output([...sandboxCommand(), process.execPath, script])).toContain('blocked')
      expect(await output([...strictCommand(), process.execPath, script])).toContain('blocked')
    } finally {
      server.stop(true)
    }
  })

  test('it writes only in temporary folders and the folders it is given', async () => {
    const script = join(tmp, 'write.ts')
    writeFileSync(script, `import { writeFileSync, rmSync } from 'node:fs'
for (const p of process.argv.slice(2)) { try { writeFileSync(p, 'x'); rmSync(p); console.log('wrote') } catch (e) { console.log('refused', e.code) } }`)
    // The home folder, a folder every user shares, and one given to it by name.
    const inHome = join(homedir(), `.trove-sandbox-test-${process.pid}`)
    const shared = `/Users/Shared/.trove-sandbox-test-${process.pid}`
    const given = join(homedir(), 'Library', 'Caches', `trove-sandbox-test-${process.pid}`)
    mkdirSync(given, { recursive: true })
    try {
      const out = Bun.spawnSync([...sandboxCommand([given]), process.execPath, script, inHome, shared, join(tmp, 'allowed.txt'), join(given, 'kept')]).stdout.toString()
      expect(out).toBe('refused EPERM\nrefused EPERM\nwrote\nwrote\n')
      expect(existsSync(inHome) || existsSync(shared)).toBe(false)
      // Not given the folder, it cannot write there either.
      expect(Bun.spawnSync([...sandboxCommand(), process.execPath, script, join(given, 'kept')]).stdout.toString()).toBe('refused EPERM\n')
      // The parser's and ffmpeg's profile, which is the one `sandboxed` gives here, holds to the same.
      expect(Bun.spawnSync([...strictCommand([given]), process.execPath, script, inHome, shared, join(tmp, 'allowed.txt'), join(given, 'kept')]).stdout.toString()).toBe('refused EPERM\nrefused EPERM\nwrote\nwrote\n')
      expect(sandboxed()).toEqual(strictCommand())
    } finally {
      rmSync(given, { recursive: true, force: true })
    }
  })

  test('the parser and ffmpeg can signal no other process and ask no service of the system', () => {
    const script = join(tmp, 'reach.ts')
    writeFileSync(script, `try { process.kill(Number(process.argv[2]), 0); console.log('signalled') } catch (e) { console.log('refused', e.code) }
console.log(Bun.spawnSync(['/usr/bin/open', '-g', '-a', 'Finder']).exitCode === 0 ? 'opened' : 'not opened')`)
    expect(Bun.spawnSync([process.execPath, script, String(process.pid)]).stdout.toString()).toBe('signalled\nopened\n')
    expect(Bun.spawnSync([...strictCommand(), process.execPath, script, String(process.pid)]).stdout.toString()).toBe('refused EPERM\nnot opened\n')
    // The system's helper, in the other profile, is held from both as well.
    expect(Bun.spawnSync([...sandboxCommand(), process.execPath, script, String(process.pid)]).stdout.toString()).toBe('refused EPERM\nnot opened\n')
  })

  test('the extractor child runs inside it with the model hub offline', async () => {
    // Every extraction above ran in this child. sandbox-exec execs it, so the sandboxed process is the child itself.
    await run('sample.docx')
    const ps = Bun.spawnSync(['ps', '-axww', '-o', 'pid=,ppid=,command=']).stdout.toString()
    const child = ps.split('\n').find((l) => l.includes('xberg-child.ts') && Number(l.trim().split(/\s+/)[1]) === process.pid)
    expect(child).toBeTruthy()
    const pid = child!.trim().split(/\s+/)[0]!
    expect(Bun.spawnSync(['lsof', '-a', '-p', pid, '-i']).stdout.toString()).toBe('') // no network sockets
    expect(Bun.spawnSync(['ps', 'eww', '-o', 'command=', '-p', pid]).stdout.toString()).toContain('HF_HUB_OFFLINE=1')
  })
})

test('the filter for Linux refuses a new socket and io_uring, and is made for the two processors Trove is built for', () => {
  const x64 = seccompFilter('x64')!
  expect(x64.length).toBe(9 * 8)
  // The call numbers it names: socket and io_uring_setup.
  expect([5, 6].map((i) => x64.readUInt32LE(i * 8 + 4))).toEqual([41, 425])
  expect(seccompFilter('arm64')!.readUInt32LE(5 * 8 + 4)).toBe(198)
  expect(seccompFilter('ia32')).toBeNull()
})

// Where bubblewrap is installed and may be used. Every extraction in this file then ran in it.
describe.skipIf(process.platform !== 'linux' || sandboxState() !== 'on')('extractor sandbox on Linux', () => {
  const script = (name: string, body: string) => {
    writeFileSync(join(tmp, name), body)
    return join(tmp, name)
  }
  const output = (cmd: string[]) => new Response(Bun.spawn(cmd, { stdout: 'pipe' }).stdout).text()

  test('there is no network in it, and no socket in a file either', async () => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') })
    const socket = join(tmp, 'listening.sock')
    const listener = Bun.listen({ unix: socket, socket: { data() {} } })
    const net = script('net.ts', `try { const r = await fetch('http://127.0.0.1:${server.port}/'); console.log('connected', r.status) } catch (e) { console.log('blocked', e.code ?? e.message) }`)
    const unix = script('unix.ts', `import { connect } from 'node:net'
const s = connect(process.argv[2]); s.on('connect', () => { console.log('connected'); s.end() }); s.on('error', (e) => console.log('blocked', e.code))`)
    try {
      expect(await output([process.execPath, net])).toContain('connected 200')
      expect(await output([...sandboxed(), process.execPath, net])).toContain('blocked')
      expect(await output([process.execPath, unix, socket])).toContain('connected')
      expect(await output([...sandboxed(), process.execPath, unix, socket])).toContain('blocked')
    } finally {
      server.stop(true)
      listener.stop(true)
    }
  })

  test('it writes only in temporary folders and the folders it is given, and sees no other process', async () => {
    const write = script('write.ts', `import { writeFileSync, rmSync, readdirSync } from 'node:fs'
for (const p of process.argv.slice(2)) { try { writeFileSync(p, 'x'); rmSync(p); console.log('wrote') } catch (e) { console.log('refused', e.code) } }
console.log(readdirSync('/proc').filter((n) => /^\\d+$/.test(n)).length < 5 ? 'alone' : 'among others')`)
    const inHome = join(homedir(), `.trove-sandbox-test-${process.pid}`)
    const given = join(homedir(), `.trove-sandbox-given-${process.pid}`)
    mkdirSync(given, { recursive: true })
    try {
      expect(await output([...sandboxed([given]), process.execPath, write, inHome, join(tmp, 'allowed.txt'), join(given, 'kept')])).toBe('refused EROFS\nwrote\nwrote\nalone\n')
      expect(existsSync(inHome)).toBe(false)
      expect(await output([...sandboxed(), process.execPath, write, join(given, 'kept')])).toBe('refused EROFS\nalone\n')
    } finally {
      rmSync(given, { recursive: true, force: true })
    }
  })
})
