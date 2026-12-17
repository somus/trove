// Extractor child process: runs Xberg so a native crash cannot take the indexer down. Spawned by extractor.ts over
// Bun IPC (on macOS inside a sandbox profile that denies all network access); exits when the parent goes away.
import { ExtractInputKind, extract } from '@xberg-io/xberg'

export interface XbergRequest {
  id: number
  path: string
  format: 'plain' | 'markdown'
  timeoutSecs: number
  /** Text beyond this many characters is dropped (see MAX_TEXT_CHARS in extractor.ts). */
  maxChars: number
}

export interface XbergDoc {
  content: string
  pages: { page: number; text: string }[]
  title: string | null
  /** True when text was cut at maxChars. */
  truncated: boolean
}

export type XbergResponse = { id: number; ok: true; doc: XbergDoc } | { id: number; ok: false; error: string }

const send = (m: XbergResponse) => process.send!(m)

process.on('message', async (req: XbergRequest) => {
  try {
    const r = await extract(
      { kind: ExtractInputKind.Uri, uri: req.path },
      {
        outputFormat: req.format,
        pages: { extractPages: true },
        disableOcr: true,
        useCache: false,
        enableQualityProcessing: false,
        extractionTimeoutSecs: req.timeoutSecs,
      },
    )
    const d = r.results?.[0]
    if (!d) throw new Error(r.errors?.[0] ? JSON.stringify(r.errors[0]) : 'no result')
    // Cut before sending, so a huge document never crosses the IPC channel whole.
    // Markdown made from HTML starts with what its head says, between two lines of dashes. The title is kept apart,
    // and left in the text the block would open every snippet. A rule at the top of a page has an empty line after it.
    const whole = d.content ?? ''
    const content = req.format === 'markdown' ? whole.replace(/^---\n(?:[^\n]+\n)+?---\n+/, '') : whole
    let truncated = false
    const pages: XbergDoc['pages'] = []
    let budget = req.maxChars
    for (const p of d.pages ?? []) {
      if (budget <= 0) {
        truncated = true
        break
      }
      const text = p.content.length > budget ? p.content.slice(0, budget) : p.content
      if (text.length < p.content.length) truncated = true
      pages.push({ page: p.pageNumber, text })
      budget -= text.length
    }
    send({
      id: req.id,
      ok: true,
      doc: {
        content: content.slice(0, req.maxChars),
        pages,
        title: d.metadata?.title?.trim() || null,
        // The extractor uses pages when there are any, else content.
        truncated: pages.length ? truncated : content.length > req.maxChars,
      },
    })
  } catch (e) {
    send({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) })
  }
})

process.on('disconnect', () => process.exit(0))
