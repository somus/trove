// A recording and a video that came with a message, read by the real models: the fake Gmail server, the mail plugin,
// the indexer and llama-server. Skipped unless TROVE_REAL_EMBEDDER=1, as the tests of the models in core are.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '@trove/core/db/store'
import { createEmbedder } from '@trove/core/embed/embedder'
import { ensureModel, ffmpegPath, findEncoders, findSpeech } from '@trove/core/embed/model'
import { createTranscriber } from '@trove/core/embed/transcriber'
import { needsFfmpeg } from '@trove/core/extract/audio'
import { createIndexer } from '@trove/core/index/indexer'
import { createSearcher } from '@trove/core/search/searcher'
import { indexingInForce } from '@trove/core/settings'
import { imap } from './plugin.ts'
import { FakeGmail } from './testing/fake-gmail.ts'

const enabled = process.env.TROVE_REAL_EMBEDDER === '1'
const decodes = !needsFfmpeg() || existsSync(ffmpegPath())
const fixtures = join(import.meta.dir, '..', '..', 'core', 'test-fixtures')

describe.skipIf(!enabled || !findEncoders() || !findSpeech() || !decodes)('mail with a recording and a video attached, read by the real models', async () => {
  const files = enabled ? await ensureModel() : null
  const dir = enabled ? mkdtempSync(join(tmpdir(), 'trove-mail-media-')) : ''
  const closing: Array<() => Promise<void> | void> = [() => rmSync(dir, { recursive: true, force: true })]
  afterAll(async () => {
    for (const close of closing.reverse()) await close()
  })

  test('the recording is found by what is said in it, the video is read too, and their files are removed', async () => {
    const gmail = new FakeGmail()
    closing.push(() => gmail.stop())
    gmail.add('Reading for Thursday', ['\\Inbox'], 'The recording is attached.', { name: 'chapter.m4a', mime: 'audio/mp4', bytes: await Bun.file(join(fixtures, 'sample-speech.m4a')).bytes() })
    gmail.add('The film of it', ['\\Inbox'], 'The film is attached.', { name: 'chapter.mp4', mime: 'video/mp4', bytes: await Bun.file(join(fixtures, 'sample-film.mp4')).bytes() })

    const embedder = createEmbedder({ ...files!, socketPath: join(dir, 'llama.sock') })
    closing.push(() => embedder.stop())
    await embedder.setEncoders(findEncoders())
    const transcriber = createTranscriber({ serverPath: files!.serverPath, ...findSpeech()!, socketPath: join(dir, 'llama-s.sock') })
    closing.push(() => transcriber.stop())
    const store = openStore(join(dir, 'index.db'))
    closing.push(() => store.close())
    const source = store.addSource({ kind: 'account', plugin: 'imap', name: 'me@gmail.com', enabled: true, config: { settings: { host: '127.0.0.1', port: gmail.port, user: 'me@gmail.com' }, collections: {} } })
    const fetched = join(dir, 'fetched')
    const indexer = createIndexer({
      store, embedder, transcriber, volumes: null, watch: false, power: null, heat: null,
      policy: () => ({ ...indexingInForce(), audio: true, video: true, transcripts: true }),
      accounts: { store, plugins: [imap], secrets: async () => ({ password: 'made up' }), dir: fetched },
    })
    closing.push(() => indexer.stop())

    const began = Date.now()
    await indexer.start()
    await indexer.idle()
    console.log(`two messages, a recording and a video indexed in ${((Date.now() - began) / 1000).toFixed(1)} s`)
    expect(store.sourceStats(source.id)).toMatchObject({ items: 4, indexed: 4, errors: 0 })
    expect(readdirSync(fetched)).toEqual([])

    const { hits } = await createSearcher({ store, embedder }).search({ text: 'caught in the rain on her way', filters: {}, limit: 10, mode: 'keyword' })
    const recording = hits.find((h) => h.title === 'chapter.m4a')!
    // The moment it is said at comes with the passage.
    expect(recording).toMatchObject({ kind: 'audio', loc: { second: 0 } })
    expect(recording.snippet.toLowerCase()).toContain('rain')
    // How it sounds, and what a video shows, are stored as for a file.
    const film = (store.db.query("select id from items where title = 'chapter.mp4'").get() as { id: number }).id
    expect([...new Set(store.mediaVectors(recording.itemId).map((m) => m.media))]).toEqual(['audio'])
    expect([...new Set(store.mediaVectors(film).map((m) => m.media))].sort()).toEqual(['audio', 'picture'])
  }, 300_000)
})
