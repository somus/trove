import { describe, expect, test } from 'bun:test'
import { datasetFiles, isMachineName, mediaKindOf } from './dataset.ts'

describe('machine-made names', () => {
  test.each([
    '000000486112.jpg', // COCO
    'clip_000123.wav',
    'frame-0042.png',
    'frame.0042.png',
    'sample 0001.flac',
    '3f9a1c0e.jpg',
    '3f9a1c0e-7b2d-4c1e-9a0f-1b2c3d4e5f60.png',
    'n01440764_10026.JPEG', // ImageNet
    '2008_000008.jpg', // PASCAL VOC: a year, but no month after it
    'abcdefghijklmnop_123.jpg',
    '12345678',
    '84-121123-0000.flac', // LibriSpeech
    'common_voice_en_17260932.mp3',
  ])('%s is machine-made', (name) => expect(isMachineName(name)).toBe(true))

  test.each([
    'IMG_1234.JPG',
    'IMG_E1234.HEIC',
    'DSC_0042.NEF',
    'DSCF0042.JPG',
    'PXL_20261021_143022123.jpg',
    'MVIMG_20190101_120000.jpg',
    'VID_20261021_143022.mp4',
    'GOPR0042.MP4',
    'GH010123.MP4',
    'GX010123.MP4',
    'DJI_0042.JPG',
    'Photo 1234.jpg',
    'WhatsApp Image 2026-10-21 at 14.30.22.jpeg',
    'Screenshot 2026-10-21 at 14.30.22.png',
    'MVI_1234.MOV',
    'PICT0001.JPG',
    'P1000123.JPG',
    'scan0001.jpg',
    'Scan 042.tif',
    'REC001.WAV',
    'Voice 042.m4a',
    'ZOOM0001.WAV',
    'TASCAM_0042.wav',
    '20261021_143022.jpg',
    '2026-10-21 14.30.22.jpg',
    '20261021.jpg',
    'beach at sunset.jpg',
    'mum-birthday.jpg',
    'abcdefghijklmnopq_123.jpg', // 17 letters
    'clip_12.wav', // two digits
    'summer_trip_0042.jpg', // renamed by a person in one go
    '2026-10-21-0001.jpg',
    '3f9a1c0.jpg', // seven hex characters
  ])('%s is not', (name) => expect(isMachineName(name)).toBe(false))
})

describe('a folder that looks like a dataset', () => {
  const kindOf = mediaKindOf({ pictures: new Set(['jpg']), audio: new Set(['wav']) })
  const numbered = (n: number, ext = 'jpg', from = 0) => Array.from({ length: n }, (_, i) => `${String(from + i).padStart(12, '0')}.${ext}`)

  test('needs 300 files of one kind, 70% of them machine-named, and lists all its pictures and recordings', () => {
    expect(datasetFiles(numbered(299), kindOf, false)).toBe(0)
    expect(datasetFiles(numbered(300), kindOf, false)).toBe(300)
    const mixed = [...numbered(210), ...Array.from({ length: 90 }, (_, i) => `IMG_${i}.jpg`), 'notes.txt', 'a.wav']
    expect(datasetFiles(mixed, kindOf, false)).toBe(301)
    expect(datasetFiles([...mixed, 'IMG_x.jpg'], kindOf, false)).toBe(0)
    // Kinds are counted apart: 150 pictures and 150 recordings are not 300 of one kind.
    expect(datasetFiles([...numbered(150), ...numbered(150, 'wav')], kindOf, false)).toBe(0)
    // A kind that is not read does not count.
    expect(datasetFiles(numbered(400, 'mp4'), kindOf, false)).toBe(0)
  })

  test('stays one until it has fewer than 200, or under half machine-named', () => {
    expect(datasetFiles(numbered(200), kindOf, true)).toBe(200)
    expect(datasetFiles(numbered(199), kindOf, true)).toBe(0)
    const half = [...numbered(150), ...Array.from({ length: 150 }, (_, i) => `IMG_${i}.jpg`)]
    expect(datasetFiles(half, kindOf, true)).toBe(300)
    expect(datasetFiles([...half, 'IMG_x.jpg'], kindOf, true)).toBe(0)
  })
})
