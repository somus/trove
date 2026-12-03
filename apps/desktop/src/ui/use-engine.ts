import { useCallback, useEffect, useRef, useState } from 'react'
import type { Context, Engine, EngineStatus } from '@trove/core/types'

export type Connection = {
  engine: Engine | null
  status: EngineStatus | null
  contexts: Context[]
  /** Last connection error while the engine is unreachable. */
  error: string | null
  /** Seconds until the next attempt, for the notice. */
  retryInSec: number | null
  /** Drop the current engine and reconnect (after a failed call). */
  reconnect: () => void
  refreshContexts: () => Promise<void>
  refreshStatus: () => Promise<void>
}

export type RetryPolicy = { initialMs: number; maxMs: number }
export const DEFAULT_RETRY: RetryPolicy = { initialMs: 500, maxMs: 10_000 }

/** Connects with exponential backoff, then follows status and volume events. */
export function useEngineConnection(
  connect: () => Promise<Engine>,
  retry: RetryPolicy = DEFAULT_RETRY,
  onVolumeChange?: () => void,
): Connection {
  const [engine, setEngine] = useState<Engine | null>(null)
  const [status, setStatus] = useState<EngineStatus | null>(null)
  const [contexts, setContexts] = useState<Context[]>([])
  const [error, setError] = useState<string | null>(null)
  const [retryInSec, setRetryInSec] = useState<number | null>(null)
  const [session, setSession] = useState(0)
  const volumeChange = useRef(onVolumeChange)
  volumeChange.current = onVolumeChange

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let unsubscribe: (() => void) | null = null
    let delay = retry.initialMs

    const attempt = async () => {
      try {
        const e = await connect()
        if (cancelled) return
        const [s, c] = await Promise.all([e.status(), e.listContexts()])
        if (cancelled) return
        unsubscribe = e.subscribe((event) => {
          if (event.type === 'status') setStatus(event.status)
          else {
            e.status().then((next) => !cancelled && setStatus(next), () => {})
            volumeChange.current?.()
          }
        })
        setStatus(s)
        setContexts(c)
        setError(null)
        setRetryInSec(null)
        setEngine(e)
      } catch (err) {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setRetryInSec(Math.ceil(delay / 1000))
        timer = setTimeout(attempt, delay)
        delay = Math.min(retry.maxMs, delay * 2)
      }
    }
    attempt()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
      unsubscribe?.()
    }
  }, [connect, retry.initialMs, retry.maxMs, session])

  const reconnect = useCallback(() => {
    setEngine(null)
    setSession((n) => n + 1)
  }, [])

  const refreshContexts = useCallback(async () => {
    if (engine) setContexts(await engine.listContexts())
  }, [engine])

  const refreshStatus = useCallback(async () => {
    if (engine) setStatus(await engine.status())
  }, [engine])

  return { engine, status, contexts, error, retryInSec, reconnect, refreshContexts, refreshStatus }
}
