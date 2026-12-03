// A daemon process serving the fake engine, for ensureDaemon and CLI tests.
// Exits after a `shutdown` request or SIGTERM.

import { trovePaths } from '../paths.ts'
import { serveEngine } from '../rpc/server.ts'
import { createFakeEngine } from './fake-engine.ts'

const server = await serveEngine(createFakeEngine(), trovePaths().socketFile, {
  onShutdown: () => void server.close().then(() => process.exit(0)),
})
process.on('SIGTERM', () => void server.close().then(() => process.exit(0)))
console.log('fake daemon ready')
