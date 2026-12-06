import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeDir } from '../paths.ts'
import { type AudioReader, decoded, decoderSaid, FfmpegAudio, soundWindows, SystemAudio } from './audio.ts'
import { Unreadable } from './extractor.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const BYTES_PER_SECOND = 32_000

/** A decoder that writes `seconds` of a tone, or of silence, and leaves with `exit`. */
function tone(seconds: number, opts: { silent?: boolean; exit?: number } = {}): AudioReader {
  const script = `
    const n = ${Math.round(seconds * 16_000)}
    const b = new Int16Array(n)
    for (let i = 0; i < n; i++) b[i] = ${opts.silent ? 0 : 'Math.round(8000 * Math.sin(i / 8))'}
    await Bun.write(Bun.stdout, new Uint8Array(b.buffer))
    process.stderr.write('moov atom not found\\n')
    process.exit(${opts.exit ?? 0})`
  return { exts: new Set(['wav']), command: () => [process.execPath, '-e', script] }
}

async function windows(reader: AudioReader, from = 0, path = 'x.wav') {
  const out: Array<{ start: number; seconds: number }> = []
  for await (const w of soundWindows(reader, path, from)) out.push({ start: w.start, seconds: (w.data.length - 44) / BYTES_PER_SECOND })
  return out
}

describe('the windows of a recording', () => {
  test('are ten seconds long and start every five, and the last takes what is left', async () => {
    expect(await windows(tone(23))).toEqual([
      { start: 0, seconds: 10 },
      { start: 5, seconds: 10 },
      { start: 10, seconds: 10 },
      { start: 15, seconds: 8 },
    ])
    // Half a second after the last whole window is not worth one of its own.
    expect((await windows(tone(20.5))).map((w) => w.start)).toEqual([0, 5, 10])
  })

  test('a short recording is one window, and under a second none', async () => {
    expect(await windows(tone(3))).toEqual([{ start: 0, seconds: 3 }])
    expect(await windows(tone(0.5))).toEqual([])
  })

  test('are counted from the second the reading goes on from', async () => {
    expect((await windows(tone(12), 600)).map((w) => w.start)).toEqual([600, 605])
  })

  test('silence is passed over', async () => {
    expect(await windows(tone(30, { silent: true }))).toEqual([])
  })

  test('each is a WAV file the model reads', async () => {
    for await (const w of soundWindows(tone(3), 'x.wav', 0)) {
      expect(new TextDecoder().decode(w.data.subarray(0, 4))).toBe('RIFF')
      const v = new DataView(w.data.buffer)
      expect([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([1, 16_000, 16, 3 * BYTES_PER_SECOND])
    }
  })

  test('a file the decoder gives up on is not tried again', async () => {
    const err = await windows(tone(3, { exit: 1 })).catch((e) => e)
    expect(err).toBeInstanceOf(Unreadable)
    expect(err.message).toBe('moov atom not found')
  })

  test('leaving early ends the decoder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trove-audio-'))
    try {
      // A decoder that says who it is, writes sound for as long as it is read, and does not leave by itself after.
      const pidFile = join(dir, 'pid')
      const script = `
        await Bun.write(${JSON.stringify(pidFile)}, String(process.pid))
        const second = new Uint8Array(new Int16Array(16_000).fill(8000).buffer)
        try {
          for (let i = 0; i < 3600; i++) await Bun.write(Bun.stdout, second)
        } catch {}
        setInterval(() => {}, 1000)`
      const reader: AudioReader = { exts: new Set(['wav']), command: () => [process.execPath, '-e', script] }
      let n = 0
      for await (const _ of soundWindows(reader, 'x.wav', 0)) if (++n === 2) break
      const pid = Number(readFileSync(pidFile, 'utf8'))
      const running = () => {
        try {
          process.kill(pid, 0)
          return true
        } catch {
          return false
        }
      }
      for (let i = 0; i < 50 && running(); i++) await Bun.sleep(20)
      expect(running()).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(process.platform === 'win32')('a decoder that hangs', () => {
  const text = (chunks: Uint8Array[]) => Buffer.concat(chunks).toString()

  test('is stopped when it gives nothing while it is waited on, and the file is not said to be unreadable', async () => {
    const got: Uint8Array[] = []
    const err = await (async () => {
      for await (const chunk of decoded(['sh', '-c', 'printf a; exec sleep 30'], undefined, {}, 200)) got.push(chunk)
    })().catch((e: unknown) => e)
    expect(text(got)).toBe('a')
    expect(err).toMatchObject({ message: 'the decoder gave nothing for 200 ms and was stopped' })
    expect(err).not.toBeInstanceOf(Unreadable)
  })

  test('is not one that waits while the caller works', async () => {
    const got: Uint8Array[] = []
    for await (const chunk of decoded(['sh', '-c', 'printf a; sleep 0.1; printf b'], undefined, {}, 300)) {
      got.push(chunk)
      await Bun.sleep(500)
    }
    expect(text(got)).toBe('ab')
  })
})

describe('what a decoder says on stderr', () => {
  test('ocr-helper says how long the file is before it decodes, and why it cannot read one', () => {
    expect(decoderSaid('duration 1849.8298125\n')).toEqual({ duration: 1849.8298125 })
    expect(decoderSaid('the file has no sound in it\n')).toEqual({ error: 'the file has no sound in it' })
    expect(decoderSaid('duration 12.0\nthe pictures could not be read\n')).toEqual({ duration: 12, error: 'the pictures could not be read' })
  })

  test("ffmpeg's Duration line gives the length, and its last error the reason, whatever else it says", () => {
    // Recorded from ffmpeg 9.1 reading a lecture from its 60th second.
    const read = [
      "[info] Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/Users/sam/lecture.m4a':",
      '[info]   Metadata:',
      '[info]     major_brand     : M4A ',
      '[info]   Duration: 00:30:49.90, start: 0.000000, bitrate: 40 kb/s',
      '[info]   Stream #0:0[0x1](und): Audio: aac (LC) (mp4a / 0x6134706D), 16000 Hz, mono, fltp, 39 kb/s (default)',
      '[vf#0:0 @ 0x7b67027c00] [warning] No filtered frames for output stream, trying to initialize anyway.',
      '[info] Stream mapping:',
    ].join('\n')
    expect(decoderSaid(read)).toEqual({ duration: 1849.9 })
    // A file that is not what its name says, and one with nothing to read under a known length.
    const corrupt = [
      '[in#0 @ 0x768cc08000] [error] moov atom not found',
      '[in#0 @ 0x768d01c000] [error] Error opening input: Invalid data found when processing input',
      '[error] Error opening input file /Users/sam/odd/corrupt.m4a.',
      '[fatal] Error opening input files: Invalid data found when processing input',
    ].join('\n')
    expect(decoderSaid(corrupt)).toEqual({ error: 'Error opening input files: Invalid data found when processing input' })
    const noSound = ['[info]   Duration: N/A, bitrate: N/A', "[fatal] Stream map '' matches no streams.", "To ignore this, add a trailing '?' to the map.", '[fatal] Error opening output files: Invalid argument'].join('\n')
    expect(decoderSaid(noSound)).toEqual({ error: 'Error opening output files: Invalid argument' })
    expect(decoderSaid('[info]   Duration: 01:02:05.00, start: 0.000000, bitrate: 86 kb/s')).toEqual({ duration: 3725 })
  })

  test('a decoder that says the length gives it with the windows', async () => {
    const script = `process.stderr.write('duration 3\\n'); await Bun.sleep(50); await Bun.write(Bun.stdout, new Uint8Array(new Int16Array(48_000).map((_, i) => Math.round(8000 * Math.sin(i / 8))).buffer))`
    const pieces = await Array.fromAsync(soundWindows({ exts: new Set(['wav']), command: () => [process.execPath, '-e', script] }, 'x.wav', 0))
    expect(pieces.map((p) => p.duration)).toEqual([3])
  })
})

const helper = join(nativeDir(), 'ocr-helper')
const ffmpeg = Bun.which('ffmpeg')
const speech = join(fixtures, 'sample-speech.m4a')

describe.skipIf(!existsSync(helper))('sound on macOS', () => {
  test('a recording is decoded from its start, or from a later second', async () => {
    const all = await windows(new SystemAudio(helper), 0, speech)
    expect(all).toHaveLength(1)
    expect(all[0]!.seconds).toBeGreaterThan(2.5)
    const late = await windows(new SystemAudio(helper), 1, speech)
    expect(late[0]!.start).toBe(1)
    expect(late[0]!.seconds).toBeCloseTo(all[0]!.seconds - 1, 1)
  })

  test('a file that is not sound under its name is not tried again', async () => {
    await expect(windows(new SystemAudio(helper), 0, join(fixtures, 'sample.md'))).rejects.toBeInstanceOf(Unreadable)
  })
})

describe.skipIf(!ffmpeg)('sound through ffmpeg', () => {
  test('a recording is decoded from its start, or from a later second', async () => {
    const all = await windows(new FfmpegAudio(ffmpeg!), 0, speech)
    expect(all).toHaveLength(1)
    expect(all[0]!.seconds).toBeGreaterThan(2.5)
    expect((await windows(new FfmpegAudio(ffmpeg!), 1, speech))[0]!.seconds).toBeCloseTo(all[0]!.seconds - 1, 1)
  })

  test('a file that is not sound under its name is not tried again', async () => {
    await expect(windows(new FfmpegAudio(ffmpeg!), 0, join(fixtures, 'sample.md'))).rejects.toBeInstanceOf(Unreadable)
  })
})
