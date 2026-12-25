import type { createEngine } from '@trove/core/engine'
import type { SourcePlugin } from '@trove/core/source/plugin'

/**
 * Loads the real engine factory on demand, so client commands (search, status, ...) do not load the
 * indexer, the store or the model code. The literal specifier keeps it in `bun build --compile` output.
 */
export async function loadCreateEngine(): Promise<typeof createEngine> {
  return (await import('@trove/core/engine')).createEngine
}

/** The source plugins that ship with trove, loaded with the engine: only the daemon reads folders and accounts. */
export async function loadPlugins(): Promise<SourcePlugin[]> {
  return [(await import('@trove/source-folder')).folder, (await import('@trove/source-imap')).imap]
}
