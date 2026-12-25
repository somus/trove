// What the panel and the settings window both do around their views: the message in the footer, telling the daemon
// that Trove is on screen, pausing, and adding a folder.
import { useCallback, useEffect, useState } from 'react'
import type { Engine } from '@trove/core/types'
import { newerThan } from '@trove/core/update'
import { VERSION } from '@trove/core/version'

import { statusLine } from '../format'
import { msg } from '../i18n'
import { NOTICE_MS } from '../theme'
import type { FooterInfo, Notice } from './App'
import type { Connection } from './use-engine'

/** How often the daemon is told that Trove is on screen. */
const SHOWN_EVERY_MS = 60_000

/** The message in the footer. It is read and then it goes, unless it says that something is under way. */
export function useNotice(shownMs: { info: number; problem: number } = NOTICE_MS): [Notice | null, (notice: Notice | null) => void] {
  const [notice, setNotice] = useState<Notice | null>(null)
  useEffect(() => {
    if (!notice || notice.working) return
    const timer = setTimeout(() => setNotice((now) => (now === notice ? null : now)), notice.tone === 'info' ? shownMs.info : shownMs.problem)
    return () => clearTimeout(timer)
  }, [notice, shownMs.info, shownMs.problem])
  return [notice, setNotice]
}

/** The left of the footer: that the daemon cannot be reached, or the message there is, or what the engine is doing. */
export function footerOf(conn: Connection, notice: Notice | null): FooterInfo {
  const shown: Notice | null = conn.engine || !conn.error ? notice : { text: msg('panel.unreachable', { count: conn.retryInSec ?? 1 }), tone: 'warn' }
  if (shown) return { text: shown.text, tone: shown.tone, busy: shown.working ?? false }
  // A window left open across an update talks to a Trove newer than itself, and asks it things the old way.
  if (conn.status && newerThan(conn.status.version, VERSION)) return { text: msg('panel.behind', { version: conn.status.version }), tone: 'warn', busy: false }
  return { text: conn.status ? statusLine(conn.status) : conn.engine ? '' : msg('panel.connecting'), tone: 'status', busy: conn.status?.indexing.active ?? false }
}

/**
 * The daemon installs a new release only while Trove is off the screen: it is told when a window is on, and told
 * again every minute, so one that died is not waited for.
 */
export function useSaysShown(engine: Engine | null, shown: boolean) {
  useEffect(() => {
    if (!engine) return
    const say = () => void engine.updates({ panel: shown }).catch(() => {})
    say()
    if (!shown) return
    const timer = setInterval(say, SHOWN_EVERY_MS)
    return () => clearInterval(timer)
  }, [engine, shown])
}

export function useSetPaused(conn: Connection) {
  return useCallback(
    async (next: boolean) => {
      if (!conn.engine) return
      await conn.engine.setPaused({ paused: next })
      await conn.refreshStatus()
    },
    [conn.engine, conn.refreshStatus],
  )
}

/** Asks for a folder and adds it as a source, saying how that went. */
export function useAddFolder(conn: Connection, chooseFolder: () => Promise<string | null>, setNotice: (notice: Notice | null) => void) {
  return useCallback(async () => {
    if (!conn.engine) return
    const path = await chooseFolder()
    if (!path) return
    try {
      const source = await conn.engine.addSource({ plugin: 'folder', fields: { folder: path } })
      setNotice({ text: msg('panel.added', { name: source.name }), tone: 'info' })
      await conn.refreshStatus()
    } catch (e) {
      setNotice({ text: msg('panel.failed.addFolder', { error: e instanceof Error ? e.message : String(e) }), tone: 'error' })
    }
  }, [conn.engine, conn.refreshStatus, chooseFolder, setNotice])
}
