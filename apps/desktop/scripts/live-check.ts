// Drives the real app (fake engine, real helper and window) through GPUIX automation:
// summon, type, Escape clears then hides, re-summon via SIGUSR1, Sources view,
// helper exits with its parent. Writes screenshots/live-*.png.
//   bun scripts/live-check.ts
import path from 'node:path'
import { launch } from '@gpuix/react/automation'

const sh = (cmd: string[]) => Bun.spawnSync(cmd).stdout.toString().trim()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const shots = path.resolve(import.meta.dir, '../screenshots')

const app = await launch({
  command: 'bun',
  args: ['src/main.tsx'],
  cwd: path.resolve(import.meta.dir, '..'),
  env: {
    TROVE_FAKE: '1',
    GPUIX_BACKGROUND: '1',
    TROVE_DATA_DIR: process.env.TROVE_DATA_DIR ?? path.resolve(import.meta.dir, '../dist/live-data'),
  },
})
await app.getByTestId('query').waitFor({ timeoutMs: 30_000 })
await sleep(800)
const uiPid = Number(sh(['pgrep', '-f', '^bun src/main.tsx']).split('\n')[0])
const helperPid = Number(sh(['pgrep', '-P', String(uiPid), '-f', 'trove-hotkey-helper']).split('\n')[0])
console.log('pids', { uiPid, helperPid })
console.log('lsappinfo:', sh(['lsappinfo', 'info', '-only', 'ApplicationType', String(uiPid)]))

const meta = () => app.getByTestId('meta').textContent()
await app.getByTestId('query').fill('budget last week ')
for (let i = 0; i < 50 && !/semantic/.test(await meta()); i++) await sleep(50)
await sleep(300)
console.log('meta:', await meta(), '| chip:', await app.getByTestId('chip-0').textContent().catch(() => 'none'))
await app.getByTestId('query').press('down')
await sleep(100)
await app.screenshot({ path: path.join(shots, 'live-search.png') })

await app.getByTestId('query').press('escape')
await sleep(200)
console.log('after 1st escape, idle state shown:', (await app.getByTestId('idle').count()) === 1)
await app.getByTestId('query').press('escape')
await sleep(300)

process.kill(uiPid, 'SIGUSR1') // re-summon through the helper
await sleep(500)
await app.getByTestId('query').press('cmd-,')
await sleep(300)
console.log('sources view shown:', (await app.getByTestId('sources-view').count()) === 1)
await app.screenshot({ path: path.join(shots, 'live-sources.png') })

process.kill(uiPid, 'SIGKILL')
await sleep(1000)
console.log('helper alive after parent SIGKILL:', sh(['ps', '-o', 'pid=', '-p', String(helperPid)]) || 'no')
await app.close().catch(() => {})
process.exit(0)
