export { serveEngine, DaemonRunningError, type ServeOptions } from './server.ts'
export { connectEngine, type ConnectOptions, type EngineClient } from './client.ts'
export { ensureDaemon, rotateLog, type EnsureDaemonOptions } from './daemon.ts'
export { RpcError, ErrorCode } from './protocol.ts'
