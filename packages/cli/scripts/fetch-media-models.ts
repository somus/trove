// For CI: fetches what the media paths need into TROVE_DATA_DIR's models folder the way a user's machine fetches it
// (pinned, verified, unpacked with the system's tar): the model and llama.cpp, the picture and sound encoders, the
// speech model and ffmpeg. The fetched ffmpeg is also copied into <bin> under its plain name, where the unit tests
// look for it on the PATH.
//   bun fetch-media-models.ts <bin>             everything
//   bun fetch-media-models.ts <bin> ffmpeg      ffmpeg only
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ensureEncoders, ensureFfmpeg, ensureModel, ensureSpeech } from '@trove/core/embed/model'
import { trovePaths } from '@trove/core/paths'

const bin = process.argv[2]
if (!bin || !process.env.TROVE_DATA_DIR) throw new Error('usage: TROVE_DATA_DIR=<dir> bun fetch-media-models.ts <bin> [ffmpeg]')
if (process.argv[3] !== 'ffmpeg') {
  await ensureModel({ useVendor: false })
  await ensureEncoders({ useVendor: false })
  await ensureSpeech({ useVendor: false })
}
const ffmpeg = await ensureFfmpeg()
mkdirSync(bin, { recursive: true })
copyFileSync(ffmpeg, join(bin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))
console.log(readdirSync(trovePaths().modelsDir).join('\n'))
