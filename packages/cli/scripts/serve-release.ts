// Stands in for GitHub's latest release in test-update.sh: answers /latest as its API does, for the archives in a
// folder, with their SHA256SUMS and the signature of those, made with the private key in a file.
//   bun serve-release.ts <folder> <version> <key>  prints the address of /latest, then serves until it is stopped
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { signedBytes } from '@trove/core/update'

const [dir, version, key] = process.argv.slice(2)
if (!dir || !version || !key) throw new Error('usage: serve-release.ts <folder> <version> <key>')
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
const signature = `${sign(null, signedBytes(version, sums), createPrivateKey(readFileSync(key))).toString('base64')}\n`
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req) {
    const path = decodeURIComponent(new URL(req.url).pathname).slice(1)
    const at = (name: string) => `http://127.0.0.1:${server.port}/${encodeURIComponent(name)}`
    if (path === 'latest') {
      const assets = [...names.map((name) => ({ name, browser_download_url: at(name), size: statSync(join(dir, name)).size })), { name: 'SHA256SUMS', browser_download_url: at('SHA256SUMS'), size: sums.length }, { name: 'SHA256SUMS.sig', browser_download_url: at('SHA256SUMS.sig'), size: signature.length }]
      return Response.json({ tag_name: `v${version}`, html_url: at('latest'), assets })
    }
    if (path === 'SHA256SUMS') return new Response(sums)
    if (path === 'SHA256SUMS.sig') return new Response(signature)
    if (names.includes(path)) return new Response(Bun.file(join(dir, path)))
    return new Response('not found', { status: 404 })
  },
})
console.log(`http://127.0.0.1:${server.port}/latest`)
