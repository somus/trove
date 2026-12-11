// Resolves the embedding model and the llama-server binary: vendored copies in development, otherwise pinned
// downloads into trovePaths().modelsDir, verified by size and SHA-256 and resumable after an interruption.
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { trovePaths, vendorDir } from '../paths.ts'

export interface PinnedFile {
  name: string
  url: string
  size: number
  sha256: string
}

/** ggml-org/embeddinggemma-2-GGUF at revision bfcd298 (byte-identical at HEAD 6ea3e3a). Never the F16 file. */
const MODEL_FILE: PinnedFile = {
  name: 'embeddinggemma-2-Q8_0.gguf',
  url: 'https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/bfcd298762cc34d0357ece5ebdd31791a3a374d8/embeddinggemma-2-Q8_0.gguf',
  size: 309_855_456,
  sha256: '2188ac1deca4b77dffefd603c2776a9d76d9d74ec01841392982ebb840b09135',
}

/** The model's picture and sound encoders, from the same revision. Fetched only when pictures or recordings are to be indexed. */
export const ENCODERS_FILE: PinnedFile = {
  name: 'mmproj-embeddinggemma-2-Q8_0.gguf',
  url: 'https://huggingface.co/ggml-org/embeddinggemma-2-GGUF/resolve/bfcd298762cc34d0357ece5ebdd31791a3a374d8/mmproj-embeddinggemma-2-Q8_0.gguf',
  size: 554_821_024,
  sha256: 'c4a8a52691ecef40618438928bdf9e68379b854e24166f292592353db0aab64f',
}

/**
 * Qwen3-ASR 0.6B, which writes down what is said: ggml-org/Qwen3-ASR-0.6B-GGUF at revision b98bf43, the model and its
 * sound encoder. Fetched only when transcripts are turned on. It runs on the same llama-server as the embedding model.
 */
const SPEECH_REVISION = 'b98bf4381df3b400b929dcaff0dc83b6dafe221b'
export const SPEECH_FILES: [model: PinnedFile, encoder: PinnedFile] = [
  {
    name: 'Qwen3-ASR-0.6B-Q8_0.gguf',
    url: `https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/${SPEECH_REVISION}/Qwen3-ASR-0.6B-Q8_0.gguf`,
    size: 804_749_536,
    sha256: '05c9e10cecb37f6fc0cac0e786195dba82f12c15021f0b8a09473dbf3b6f090d',
  },
  {
    name: 'mmproj-Qwen3-ASR-0.6B-Q8_0.gguf',
    url: `https://huggingface.co/ggml-org/Qwen3-ASR-0.6B-GGUF/resolve/${SPEECH_REVISION}/mmproj-Qwen3-ASR-0.6B-Q8_0.gguf`,
    size: 214_392_544,
    sha256: '3b5e371a03e7d14bc1b5a66f38ff3c5eec3a99b3f96deb72b3814da9adafb16d',
  },
]

/**
 * ffmpeg 9.1 for each platform: the LGPL builds of BtbN/FFmpeg-Builds, from a release that is kept (the last of a
 * month). They read HEIC, WebP and TIFF pictures and turn a picture upright by its orientation, which 6.1.1 did
 * not. Fetched only when pictures, recordings or videos are to be indexed. The archive also holds ffprobe and
 * ffplay; only ffmpeg is unpacked.
 */
const FFMPEG_TAG = 'n9.1-7-gb19b76de55'
const FFMPEG_RELEASE = 'autobuild-2026-11-30-12-45'
const FFMPEG_BUILDS: Record<string, { build: string; ext: string; size: number; sha256: string }> = {
  'linux-x64': { build: 'linux64', ext: 'tar.xz', size: 58_722_972, sha256: 'bf268ec74d429d326b1aabcce78012d463f383ada0a2d1c438f9343a753cb1d6' },
  'linux-arm64': { build: 'linuxarm64', ext: 'tar.xz', size: 50_407_252, sha256: '73e935cda863b75a3b6d7ff9e4ce69c6a07620de345f6bca4d4a1052ae011f34' },
  'win32-x64': { build: 'win64', ext: 'zip', size: 178_485_182, sha256: 'b6542fbb6d391bab3c52f77210e2403b3804b90241c3099f8497d8f4ca772536' },
}
/**
 * Those builds need glibc, and there is none for macOS. Linux with musl (Alpine) and macOS keep ffmpeg 6.1.1 as one
 * static file, gzipped: release b6.1.1 of eugeneware/ffmpeg-static, which republishes under the GPL the builds of
 * John Van Sickle for Linux and of osxexperts.net for macOS. A Mac decodes with the system what the system reads,
 * and only the other kinds of recording and video with this.
 */
const FFMPEG_STATIC_TAG = 'b6.1.1'
const FFMPEG_STATIC_BUILDS: Record<string, { size: number; sha256: string }> = {
  'linux-x64': { size: 29_354_986, sha256: 'bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa' },
  'linux-arm64': { size: 25_568_691, sha256: '754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0' },
  'darwin-arm64': { size: 19_246_198, sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa' },
}

let musl: boolean | undefined
/** Whether this is Linux with musl, where the fetched ffmpeg is the old static one, which reads fewer kinds of picture and turns none upright. */
export function ffmpegIsStatic(): boolean {
  return (musl ??= process.platform === 'linux' && !(process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime)
}
/** Whether the ffmpeg fetched here is the one static file. */
const oneFile = () => ffmpegIsStatic() || process.platform === 'darwin'

/** The ffmpeg build for this platform, with the path of ffmpeg inside its archive; null where none is pinned. */
export function ffmpegFile(): (PinnedFile & { member?: string }) | null {
  const key = `${process.platform}-${process.arch}`
  if (oneFile()) {
    const b = FFMPEG_STATIC_BUILDS[key]
    const name = `ffmpeg-${key}.gz`
    return b ? { name, url: `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_STATIC_TAG}/${name}`, ...b } : null
  }
  const b = FFMPEG_BUILDS[key]
  if (!b) return null
  const stem = `ffmpeg-${FFMPEG_TAG}-${b.build}-lgpl-9.1`
  return {
    name: `${stem}.${b.ext}`,
    url: `https://github.com/BtbN/FFmpeg-Builds/releases/download/${FFMPEG_RELEASE}/${stem}.${b.ext}`,
    size: b.size,
    sha256: b.sha256,
    member: `${stem}/bin/ffmpeg${process.platform === 'win32' ? '.exe' : ''}`,
  }
}

/** Where the fetched ffmpeg is, or will be. */
export function ffmpegPath(modelsDir = trovePaths().modelsDir): string {
  return join(modelsDir, `ffmpeg-${oneFile() ? FFMPEG_STATIC_TAG : FFMPEG_TAG}${process.platform === 'win32' ? '.exe' : ''}`)
}

/** Windows's own tar reads zips. It is named in full: a tar from elsewhere on the PATH (Git's) takes C: for a host. */
const tarPath = () => (process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar')

export async function ensureFfmpeg(opts: EnsureModelOptions = {}): Promise<string> {
  const dest = ffmpegPath(opts.modelsDir)
  if (existsSync(dest)) return dest
  const pinned = ffmpegFile()
  if (!pinned) throw new Error(`no ffmpeg build is pinned for ${process.platform} ${process.arch}`)
  const dir = dirname(dest)
  mkdirSync(dir, { recursive: true })
  const archive = join(dir, pinned.name)
  if (!existsSync(archive)) await downloadVerified(pinned, archive, opts)
  // Written beside the target and renamed, so a half-written file is never run.
  if (pinned.member) {
    const tmp = join(dir, '.unpack-ffmpeg')
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp)
    const tar = Bun.spawnSync([tarPath(), '-xf', archive, '-C', tmp, pinned.member], { windowsHide: true })
    if (tar.exitCode !== 0) throw new Error(`tar could not unpack ffmpeg${pinned.name.endsWith('.xz') ? ' (it needs xz installed)' : ''}: ${tar.stderr.toString().trim()}`)
    renameSync(join(tmp, pinned.member), dest)
    rmSync(tmp, { recursive: true, force: true })
  } else {
    await Bun.write(`${dest}.tmp`, Bun.gunzipSync(await Bun.file(archive).bytes()))
    renameSync(`${dest}.tmp`, dest)
  }
  chmodSync(dest, 0o755)
  rmSync(archive)
  // The build this one replaces is of no more use.
  for (const old of readdirSync(dir)) if (/^ffmpeg-b6\.1\.1(\.exe)?$/.test(old) && join(dir, old) !== dest) rmSync(join(dir, old), { force: true })
  return dest
}

/** Stock llama.cpp release; b11584+ avoids reserving logits for embedding batches (~2 GB less memory). */
export const LLAMA_TAG = 'b12681'
/** The stock build for each platform this runs on. The Linux ones run on the CPU and need the system's libgomp. */
/** llama.cpp's archives for Windows are zips with the files at the top, not in a folder named for the tag. */
const LLAMA_BUILDS: Record<string, { build: string; size: number; sha256: string; zip?: true }> = {
  'darwin-arm64': { build: 'macos-arm64', size: 16_820_137, sha256: '7d1e633ba29c9c2171149ef5b8e9d0e4c13d3599388d7883169369c18f2e9c23' },
  'linux-x64': { build: 'ubuntu-x64', size: 23_377_794, sha256: '61f04060b691efc99708ff9ca59564a24de3073543f35b1c084e1b8cb73e6da0' },
  'linux-arm64': { build: 'ubuntu-arm64', size: 18_929_963, sha256: '87a742a9684ca153ee31d2835023890b6981487416fadfd24fc8287df0f8a884' },
  'win32-x64': { build: 'win-cpu-x64', size: 25_216_175, sha256: '443e41b8216b71e7a8e443fba4bd9502c0b64e9ba226112f47cb074c7a0f29cf', zip: true },
}

function llamaArchive(): PinnedFile & { zip: boolean } {
  const b = LLAMA_BUILDS[`${process.platform}-${process.arch}`]
  if (!b) throw new Error(`no llama.cpp build is pinned for ${process.platform} ${process.arch}`)
  const name = `llama-${LLAMA_TAG}-bin-${b.build}.${b.zip ? 'zip' : 'tar.gz'}`
  return { zip: b.zip ?? false, name, url: `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_TAG}/${name}`, size: b.size, sha256: b.sha256 }
}

/**
 * Names the vectors, not the runtime, and changes only when the vectors do: another model file or revision, or a
 * llama.cpp build that embeds differently. A change makes every device embed every file again, so a new LLAMA_TAG
 * keeps this id for as long as the reference test passes (embedder.real.test.ts: fixed texts embedded with the
 * pinned build against reference-vectors.json, made under this id). It still names the build it was first made with.
 */
export const MODEL_ID = 'embeddinggemma-2-q8_0@bfcd298/llama.cpp-b12681'

const SERVER = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'

export interface ModelFiles {
  serverPath: string
  modelPath: string
  modelId: string
}

export interface DownloadProgress {
  file: string
  received: number
  total: number
}

/**
 * Progress over files fetched one after another, as one figure that only grows: the bytes received of all of them.
 * `onPercent` is told each time the whole percent changes.
 */
export function downloadProgress(files: PinnedFile[], onPercent: (percent: number) => void) {
  const got = new Map<string, number>()
  const total = files.reduce((n, f) => n + f.size, 0)
  const received = () => files.reduce((n, f) => n + (got.get(f.name) ?? 0), 0)
  let shown = -1
  return {
    total,
    received,
    onProgress(p: DownloadProgress) {
      got.set(p.file, p.received)
      const percent = Math.floor((100 * received()) / (total || 1))
      if (percent !== shown) onPercent((shown = percent))
    },
  }
}

export interface EnsureModelOptions {
  modelsDir?: string
  /** Use .vendor/ copies when present (development). Default true. */
  useVendor?: boolean
  onProgress?: (p: DownloadProgress) => void
  signal?: AbortSignal
}

export async function ensureModel(opts: EnsureModelOptions = {}): Promise<ModelFiles> {
  const vendor = vendorDir()
  if (vendor && (opts.useVendor ?? true)) {
    const modelPath = join(vendor, 'models', MODEL_FILE.name)
    const serverPath = join(vendor, 'llama.cpp', `llama-${LLAMA_TAG}`, SERVER)
    if (existsSync(modelPath) && existsSync(serverPath)) return { serverPath, modelPath, modelId: MODEL_ID }
  }

  const dir = opts.modelsDir ?? trovePaths().modelsDir
  mkdirSync(dir, { recursive: true })
  const modelPath = join(dir, MODEL_FILE.name)
  if (!existsSync(modelPath)) await downloadVerified(MODEL_FILE, modelPath, opts)

  const llamaDir = join(dir, `llama-${LLAMA_TAG}`)
  // A build for a platform llama.cpp publishes no server for (Linux with musl) ships its own beside the binary.
  const shipped = join(dirname(process.execPath), 'native', `llama-${LLAMA_TAG}`, SERVER)
  const serverPath = existsSync(shipped) ? shipped : join(llamaDir, SERVER)
  if (!existsSync(serverPath)) {
    const pinned = llamaArchive()
    const archive = join(dir, pinned.name)
    if (!existsSync(archive)) await downloadVerified(pinned, archive, opts)
    // Unpack beside the target and rename, so a half-extracted tree is never mistaken for a finished one.
    const tmp = join(dir, `.unpack-${LLAMA_TAG}`)
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp)
    const tar = Bun.spawnSync([tarPath(), pinned.zip ? '-xf' : '-xzf', archive, '-C', tmp], { windowsHide: true })
    if (tar.exitCode !== 0) throw new Error(`tar failed: ${tar.stderr.toString().trim()}`)
    rmSync(llamaDir, { recursive: true, force: true })
    renameSync(pinned.zip ? tmp : join(tmp, `llama-${LLAMA_TAG}`), llamaDir)
    rmSync(tmp, { recursive: true, force: true })
    rmSync(archive)
  }
  return { serverPath, modelPath, modelId: MODEL_ID }
}

/** Where the encoders are, if they are here: the vendored copy in development, or the models directory. */
export function findEncoders(opts: Pick<EnsureModelOptions, 'modelsDir' | 'useVendor'> = {}): string | null {
  const vendor = vendorDir()
  const paths = [...(vendor && (opts.useVendor ?? true) ? [join(vendor, 'models', ENCODERS_FILE.name)] : []), join(opts.modelsDir ?? trovePaths().modelsDir, ENCODERS_FILE.name)]
  return paths.find((p) => existsSync(p)) ?? null
}

export async function ensureEncoders(opts: EnsureModelOptions = {}): Promise<string> {
  const here = findEncoders(opts)
  if (here) return here
  const dir = opts.modelsDir ?? trovePaths().modelsDir
  mkdirSync(dir, { recursive: true })
  await downloadVerified(ENCODERS_FILE, join(dir, ENCODERS_FILE.name), opts)
  return join(dir, ENCODERS_FILE.name)
}

export interface SpeechFiles {
  modelPath: string
  mmprojPath: string
}

/** Where the speech model is, if both its files are here: the vendored copies in development, or the models directory. */
export function findSpeech(opts: Pick<EnsureModelOptions, 'modelsDir' | 'useVendor'> = {}): SpeechFiles | null {
  const vendor = vendorDir()
  const dirs = [...(vendor && (opts.useVendor ?? true) ? [join(vendor, 'models')] : []), opts.modelsDir ?? trovePaths().modelsDir]
  const dir = dirs.find((d) => SPEECH_FILES.every((f) => existsSync(join(d, f.name))))
  return dir ? { modelPath: join(dir, SPEECH_FILES[0].name), mmprojPath: join(dir, SPEECH_FILES[1].name) } : null
}

export async function ensureSpeech(opts: EnsureModelOptions = {}): Promise<SpeechFiles> {
  const here = findSpeech(opts)
  if (here) return here
  const dir = opts.modelsDir ?? trovePaths().modelsDir
  mkdirSync(dir, { recursive: true })
  for (const f of SPEECH_FILES) if (!existsSync(join(dir, f.name))) await downloadVerified(f, join(dir, f.name), opts)
  return { modelPath: join(dir, SPEECH_FILES[0].name), mmprojPath: join(dir, SPEECH_FILES[1].name) }
}

/**
 * Downloads `file` to `dest` through `dest.part`, resuming a previous partial download with an HTTP Range request.
 * The final file only appears after size and SHA-256 match; a mismatch deletes the partial file and throws.
 */
export async function downloadVerified(
  file: PinnedFile,
  dest: string,
  opts: { onProgress?: (p: DownloadProgress) => void; signal?: AbortSignal } = {},
): Promise<void> {
  const part = `${dest}.part`
  const hasher = new Bun.CryptoHasher('sha256')
  let received = existsSync(part) ? statSync(part).size : 0
  if (received > file.size) {
    rmSync(part)
    received = 0
  }
  if (received > 0) for await (const chunk of Bun.file(part).stream()) hasher.update(chunk)

  if (received < file.size) {
    const res = await fetch(file.url, {
      headers: received > 0 ? { range: `bytes=${received}-` } : {},
      signal: opts.signal,
    })
    if (res.status === 200 && received > 0) {
      // The server ignored the range: start over.
      await res.body?.cancel()
      rmSync(part)
      return downloadVerified(file, dest, opts)
    }
    if (!res.ok || !res.body) throw new Error(`download ${file.url} failed: HTTP ${res.status}`)
    const fh = await open(part, 'a')
    try {
      for await (const chunk of res.body) {
        await fh.write(chunk)
        hasher.update(chunk)
        received += chunk.byteLength
        opts.onProgress?.({ file: file.name, received, total: file.size })
      }
    } finally {
      await fh.close()
    }
  }

  const sha = hasher.digest('hex')
  if (received !== file.size || sha !== file.sha256) {
    rmSync(part, { force: true })
    throw new Error(`${file.name}: checksum mismatch (got ${received} bytes, sha256 ${sha})`)
  }
  renameSync(part, dest)
}
