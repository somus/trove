// Stands in for GitHub's latest release in test-update.sh: answers /latest as its API does, for the archives in a
// folder, with their SHA256SUMS.
//   bun serve-release.ts <folder> <version>        prints the address of /latest, then serves until it is stopped
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const [dir, version] = process.argv.slice(2)
if (!dir || !version) throw new Error('usage: serve-release.ts <folder> <version>')
const names = readdirSync(dir)
const sums = (
  await Promise.all(
    names.map(async (name) => {
      const hasher = new Bun.CryptoHasher('sha256')
      for await (const chunk of Bun.file(join(dir, name)).stream()) hasher.update(chunk)
      return `${hasher.digest('hex')}  ${name}\n`
    }),
  )
).join('')
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname).slice(1)
    const at = (name: string) => `http://127.0.0.1:${server.port}/${encodeURIComponent(name)}`
    if (path === 'latest') {
      const assets = [...names.map((name) => ({ name, browser_download_url: at(name), size: statSync(join(dir, name)).size })), { name: 'SHA256SUMS', browser_download_url: at('SHA256SUMS'), size: sums.length }]
      return Response.json({ tag_name: `v${version}`, html_url: at('latest'), assets })
    }
    if (path === 'SHA256SUMS') return new Response(sums)
    if (names.includes(path)) return new Response(Bun.file(join(dir, path)))
    return new Response('not found', { status: 404 })
  },
})
console.log(`http://127.0.0.1:${server.port}/latest`)
