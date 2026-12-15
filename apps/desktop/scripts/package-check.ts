// Drives the packaged dist/Trove.app against a real daemon in a temporary data directory:
// the UI starts `trove daemon` from its bundle, a folder is added over the socket, and a query typed into
// the panel shows results. First run downloads the model and llama-server into the data directory.
//   TROVE_DATA_DIR=$(mktemp -d) bun scripts/package-check.ts <folder> <query> <expected title>
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launch } from '@gpuix/react/automation'

const dataDir = process.env.TROVE_DATA_DIR
if (!dataDir) throw new Error('set TROVE_DATA_DIR to a temporary directory; this check never uses the real data dir')
const [folder, query, expected] = process.argv.slice(2)
if (!folder || !query || !expected) throw new Error('usage: package-check.ts <folder> <query> <expected title>')

const macos = resolve(import.meta.dir, '../dist/Trove.app/Contents/MacOS')
const cli = join(macos, 'trove')
const sh = (cmd: string[]) => Bun.spawnSync(cmd, { env: { ...process.env, TROVE_DATA_DIR: dataDir } }).stdout.toString().trim()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// The checked-out repo must not be visible to the packaged binaries.
const env = { TROVE_DATA_DIR: dataDir, GPUIX_BACKGROUND: '1', TROVE_VENDOR_DIR: '' }

mkdirSync(dataDir, { recursive: true, mode: 0o700 })
// Past first-run setup, which an install with no folders opens on: this check adds its folder over the socket.
writeFileSync(join(dataDir, 'desktop.json'), JSON.stringify({ setupDone: true }))
const t0 = performance.now()
const app = await launch({ command: join(macos, 'trove-app'), args: [], cwd: dataDir, env })
await app.getByTestId('query').waitFor({ timeoutMs: 30_000 })
for (let i = 0; i < 200 && !existsSync(join(dataDir, 'core.sock')); i++) await sleep(100)
console.log(`daemon socket after ${Math.round(performance.now() - t0)} ms`)
console.log('daemon process:', sh(['pgrep', '-fl', `${cli} daemon`]))

console.log(sh([cli, 'add', folder]))
const tDl = performance.now()
for (;;) {
  const status = sh([cli, 'status'])
  if (/\(ready\)/.test(status) && /indexing: idle/.test(status) && /pending 0 /.test(status)) {
    console.log(`ready and indexed after ${((performance.now() - tDl) / 1000).toFixed(0)} s\n${status}`)
    break
  }
  if (performance.now() - tDl > 15 * 60_000) throw new Error(`timed out:\n${status}`)
  await sleep(2000)
}

await app.getByTestId('query').fill(query)
let row = ''
for (let i = 0; i < 100; i++) {
  row = await app.getByTestId('row-0').textContent().catch(() => '')
  if (row.includes(expected)) break
  await sleep(100)
}
console.log('meta:', await app.getByTestId('meta').textContent())
console.log('first row:', row.replace(/\s+/g, ' ').slice(0, 200))
await app.screenshot({ path: join(dataDir, 'package-check.png') })
const ok = row.includes(expected)
console.log(ok ? 'PASS: results from the real daemon appear in the packaged UI' : 'FAIL: expected result not shown')

await app.close().catch(() => {})
sh([cli, 'stop'])
process.exit(ok ? 0 : 1)
