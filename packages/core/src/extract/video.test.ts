import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { nativeDir } from '../paths.ts'
import { createExtractor, Unreadable } from './extractor.ts'
import { EitherAudio, FfmpegAudio, SYSTEM_MEDIA, SystemAudio } from './audio.ts'
import { sandboxed } from './sandbox.ts'
import { EitherVideo, FfmpegVideo, SystemVideo, videoFrames, type VideoReader } from './video.ts'

const fixtures = join(import.meta.dir, '..', '..', 'test-fixtures')
const film = join(fixtures, 'sample-film.mp4')

/** A decoder that writes one 16 by 16 BMP for each entry: a plain grey of that brightness, or 'half' for one that is white on the left only. */
function stills(frames: Array<number | 'half'>, exit = 0): VideoReader {
  const script = `
    const frames = ${JSON.stringify(frames)}
    const out = []
    for (const f of frames) {
      const b = new Uint8Array(54 + 16 * 16 * 3)
      const v = new DataView(b.buffer)
      b[0] = 66; b[1] = 77
      v.setUint32(2, b.length, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true)
      v.setInt32(18, 16, true); v.setInt32(22, 16, true); v.setUint16(26, 1, true); v.setUint16(28, 24, true)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) b.fill(f === 'half' ? (x < 8 ? 255 : 0) : f, 54 + (y * 16 + x) * 3, 54 + (y * 16 + x) * 3 + 3)
      out.push(b)
    }
    // In pieces that do not end where a picture does.
    const all = Buffer.concat(out)
    for (let at = 0; at < all.length; at += 1000) { process.stdout.write(all.subarray(at, at + 1000)); await Bun.sleep(1) }
    process.stderr.write('moov atom not found\\n')
    process.exit(${exit})`
  return { exts: new Set(['mp4']), command: () => [process.execPath, '-e', script] }
}

const starts = async (reader: VideoReader, from = 0, path = 'x.mp4') => (await Array.fromAsync(videoFrames(reader, path, from))).map((f) => f.start)

describe('the frames of a video', () => {
  test('are five seconds apart, and one that shows what the last kept one shows is passed over', async () => {
    expect(await starts(stills([10, 'half', 'half', 'half', 200, 'half']))).toEqual([0, 5, 20, 25])
    expect(await starts(stills(['half', 10]), 600)).toEqual([600, 605])
  })

  test('each is the BMP file the decoder wrote', async () => {
    const [frame] = await Array.fromAsync(videoFrames(stills(['half']), 'x.mp4', 0))
    expect(frame!.data.length).toBe(54 + 16 * 16 * 3)
    expect(new TextDecoder().decode(frame!.data.subarray(0, 2))).toBe('BM')
  })

  test('a file the decoder gives up on is not tried again', async () => {
    await expect(starts(stills([], 1))).rejects.toBeInstanceOf(Unreadable)
  })
})

const helper = join(nativeDir(), 'ocr-helper')
const ffmpeg = Bun.which('ffmpeg')
// The film shows a page for six seconds and then plain blue, with a sentence said over its first three.
for (const [name, video, audio] of [
  ['on macOS', existsSync(helper) ? new SystemVideo(helper) : null, new SystemAudio(helper)],
  ['through ffmpeg', ffmpeg ? new FfmpegVideo(ffmpeg) : null, new FfmpegAudio(ffmpeg ?? '')],
] as const) {
  describe.skipIf(!video)(`video ${name}`, () => {
    test('a frame is read for every five seconds, from the start or from a later second', async () => {
      expect(await starts(video!, 0, film)).toEqual([0, 10])
      expect(await starts(video!, 10, film)).toEqual([10])
    })

    test('a video comes back as its frames and the windows of its sound', async () => {
      const r = (await createExtractor({ video, audio }).extract(film, { kind: 'video', ext: 'mp4', mode: 'video' }))!
      expect((await Array.fromAsync(r.frames!(0))).map((f) => f.start)).toEqual([0, 10])
      const sound = await Array.fromAsync(r.sound!(0))
      expect(sound.map((w) => w.start)).toEqual([0])
    })

    test('a file that is not a video under its name is not tried again', async () => {
      await expect(starts(video!, 0, join(fixtures, 'sample.md'))).rejects.toBeInstanceOf(Unreadable)
    })
  })
}

describe('a Mac with a fetched ffmpeg', () => {
  const video = new EitherVideo(new SystemVideo('helper'), new FfmpegVideo('ffmpeg'))
  const audio = new EitherAudio(new SystemAudio('helper'), new FfmpegAudio('ffmpeg'), SYSTEM_MEDIA)

  test('the system decodes the videos it reads, and ffmpeg the other kinds', () => {
    // The helper runs in the sandbox where there is one, so it is not the first word.
    expect(video.command('/films/a.MOV', 0)).toContain('helper')
    expect(video.command('/films/a.avi', 0)[0]).toBe('ffmpeg')
    expect(video.command('/films/a.mkv', 5, 256)[0]).toBe('ffmpeg')
    expect([...video.exts]).toEqual(expect.arrayContaining(['mp4', 'avi', 'mkv', 'webm', 'wmv']))
  })

  test('the sound of a video is decoded by what decodes the video', () => {
    expect(audio.command('/films/a.mp4', 0)).toContain('helper')
    expect(audio.command('/films/a.avi', 0)[0]).toBe('ffmpeg')
    expect(audio.command('/sound/a.m4a', 0)).toContain('helper')
    expect(audio.command('/sound/a.ogg', 0)[0]).toBe('ffmpeg')
    // A video is not a recording: only its sound is asked for here.
    expect(audio.exts.has('avi')).toBe(false)
  })

  // In the sandbox it runs in there: it reads the file and writes to its output, which is all it is let do.
  test.skipIf(!existsSync(helper) || !ffmpeg)('an AVI comes back as its frames and the windows of its sound', async () => {
    const through = sandboxed()
    const readers = { video: new EitherVideo(new SystemVideo(helper), new FfmpegVideo(ffmpeg!, through)), audio: new EitherAudio(new SystemAudio(helper), new FfmpegAudio(ffmpeg!, through), SYSTEM_MEDIA) }
    const r = (await createExtractor(readers).extract(join(fixtures, 'sample-film.avi'), { kind: 'video', ext: 'avi', mode: 'video' }))!
    expect((await Array.fromAsync(r.frames!(0))).map((f) => f.start)).toEqual([0, 10])
    expect((await Array.fromAsync(r.sound!(0))).map((w) => w.start)).toEqual([0])
    // And the film the system reads still goes to the system.
    expect(await starts(readers.video, 0, film)).toEqual([0, 10])
  })
})
