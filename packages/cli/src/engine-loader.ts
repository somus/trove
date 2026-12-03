import type { createEngine } from '@trove/core/engine'

/**
 * Loads the real engine factory on demand, so client commands (search, status, ...) do not load the
 * indexer, the store or the model code. The literal specifier keeps it in `bun build --compile` output.
 */
export async function loadCreateEngine(): Promise<typeof createEngine> {
  return (await import('@trove/core/engine')).createEngine
}
