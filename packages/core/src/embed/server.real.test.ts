// The real llama-server where a user's machine differs from a developer's: a folder named outside ASCII, and a trove
// that is killed. Skipped unless TROVE_REAL_EMBEDDER=1, as embedder.real.test.ts is.
import { defaultAudio, needsFfmpeg, soundWindows } from '../extract/audio.ts'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createEmbedder } from './embedder.ts'
import { ensureModel, ffmpegPath, MODEL_ID } from './model.ts'

const enabled = process.env.TROVE_REAL_EMBEDDER === '1'
const decodes = !needsFfmpeg() || existsSync(ffmpegPath())

describe.skipIf(!enabled)('real server', async () => {
  const files = enabled ? await ensureModel() : null
  const dir = enabled ? mkdtempSync(join(tmpdir(), 'trove-srv-')) : ''
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  // A user's name, and so the data folder, can have a space and letters outside ASCII in it. Each test puts one thing
  // there, so a failure says which one the server or the decoder cannot reach.
  describe('a folder named with a space and accents', () => {
    const odd = join(dir, 'Données à lire')
    beforeAll(() => {
      mkdirSync(join(odd, 'bin'), { recursive: true })
      // Links, not copies: the model is hundreds of megabytes. Across volumes, as on Windows runners, it is copied.
      const put = (from: string, to: string) => {
        try {
          linkSync(from, to)
        } catch {
          copyFileSync(from, to)
        }
      }
      const bin = dirname(files!.serverPath)
      for (const f of readdirSync(bin)) if (statSync(join(bin, f)).isFile()) put(join(bin, f), join(odd, 'bin', f))
      put(files!.modelPath, join(odd, 'modèle.gguf'))
    })

    test('holds the server and its model', async () => {
      const moved = createEmbedder({ serverPath: join(odd, 'bin', basename(files!.serverPath)), modelPath: join(odd, 'modèle.gguf'), modelId: MODEL_ID, socketPath: join(dir, 'moved.sock') })
      try {
        expect((await moved.embedQuery('restart')).length).toBe(768)
      } finally {
        await moved.stop()
      }
    }, 120_000)

    test('holds the socket', async () => {
      const e = createEmbedder({ ...files!, socketPath: join(odd, 'llama é.sock') })
      try {
        expect((await e.embedQuery('restart')).length).toBe(768)
      } finally {
        await e.stop()
      }
    }, 120_000)

    test.skipIf(!decodes)('holds a recording that is read', async () => {
      const speech = join(odd, 'enregistrement à écouter.m4a')
      copyFileSync(join(import.meta.dir, '..', '..', 'test-fixtures', 'sample-speech.m4a'), speech)
      expect((await Array.fromAsync(soundWindows(defaultAudio(), speech, 0))).length).toBe(1)
    }, 60_000)
  })

  // The server must not outlive the process that started it, however that process ends.
  test('a server dies with the process that started it, even when that is killed', async () => {
    const script = join(dir, 'parent.ts')
    writeFileSync(
      script,
      `import { createEmbedder } from ${JSON.stringify(join(import.meta.dir, 'embedder.ts'))}
const e = createEmbedder({ ...${JSON.stringify(files)}, socketPath: ${JSON.stringify(join(dir, 'orphan.sock'))}, onLog: (l) => console.log(l) })
await e.start()
console.log('ready')
setInterval(() => {}, 1000)
`,
    )
    const parent = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'inherit' })
    let out = ''
    for await (const chunk of parent.stdout) {
      out += new TextDecoder().decode(chunk)
      if (out.includes('ready')) break
    }
    const pid = Number(/trove-server-pid (\d+)/.exec(out)?.[1])
    expect(pid).toBeGreaterThan(0)
    parent.kill('SIGKILL')
    await parent.exited
    const alive = () => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    try {
      for (let i = 0; i < 50 && alive(); i++) await Bun.sleep(100)
      expect(alive()).toBe(false)
    } finally {
      // A server left over would hold the socket and keep the folder from being removed.
      if (alive()) process.kill(pid, 'SIGKILL')
    }
  }, 120_000)
})
