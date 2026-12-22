// Stands in for the host of the apt repository in a test: serves the folder build-apt-repo.sh made, and sends
// each path its _redirects names to this server's own /release/<file>, where the package is, as the real host
// sends it to the GitHub release.
//   bun serve-apt-repo.ts <repo> <folder of the packages> [port]
import { readFileSync } from 'node:fs'
import { basename, join, normalize } from 'node:path'

const [repo, debs, port] = process.argv.slice(2)
if (!repo || !debs) throw new Error('usage: serve-apt-repo.ts <repo> <folder of the packages> [port]')
const redirects = new Map(
  readFileSync(join(repo, '_redirects'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' ') as [string, string, string]),
)
const server = Bun.serve({
  port: Number(port ?? 0),
  hostname: '127.0.0.1',
  async fetch(req) {
    const path = normalize(new URL(req.url).pathname)
    const to = redirects.get(path)
    if (to) return Response.redirect(`http://127.0.0.1:${server.port}/release/${basename(to)}`, 302)
    const file = Bun.file(path.startsWith('/release/') ? join(debs, basename(path)) : join(repo, path))
    return (await file.exists()) ? new Response(file) : new Response('not found', { status: 404 })
  },
})
console.log(server.port)
