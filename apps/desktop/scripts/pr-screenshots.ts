// Puts the screenshots a pull request changes into its description, before and after side by side, in a section of
// its own that a later run replaces. The pictures are the ones in screenshots/, as the two sides of the pull
// request have them, served by GitHub at those commits: push first, and nothing is uploaded.
//   bun scripts/pr-screenshots.ts <pr number>
// Run it after `boat-kit verify --pr <n>`, which keeps what it did not write. scripts/shot.tsx makes the pictures.
import { writeFileSync } from 'node:fs'

const pr = Number(process.argv[2])
if (!pr) throw new Error('usage: pr-screenshots.ts <pr number>')

const START = '<!-- screenshots:start -->'
const END = '<!-- screenshots:end -->'
const FOLDER = 'apps/desktop/screenshots/'
/** A picture is 1520 or 1720 points wide at twice the size: two to a row of a description read at 900 or so. */
const WIDTH = 420

const gh = (...args: string[]) => {
  const run = Bun.spawnSync(['gh', ...args])
  if (run.exitCode !== 0) throw new Error(`gh ${args.join(' ')}: ${run.stderr.toString().trim()}`)
  return run.stdout.toString()
}
const repo = JSON.parse(gh('repo', 'view', '--json', 'nameWithOwner')).nameWithOwner as string
const { body, baseRefOid, headRefOid } = JSON.parse(gh('pr', 'view', String(pr), '--json', 'body,baseRefOid,headRefOid')) as { body: string; baseRefOid: string; headRefOid: string }
// What the pull request changes is told from where its branch left the base, not from where the base is now.
const compared = JSON.parse(gh('api', `repos/${repo}/compare/${baseRefOid}...${headRefOid}`)) as { merge_base_commit: { sha: string }; files?: Array<{ filename: string; status: string; previous_filename?: string }> }
const from = compared.merge_base_commit.sha
const shots = (compared.files ?? []).filter((f) => f.filename.startsWith(FOLDER) && f.filename.endsWith('.png')).sort((a, b) => a.filename.localeCompare(b.filename))

const picture = (sha: string, file: string) => `<img width="${WIDTH}" src="https://raw.githubusercontent.com/${repo}/${sha}/${file}">`
const rows = shots.map((f) => {
  const name = f.filename.slice(FOLDER.length, -'.png'.length)
  const before = f.status === 'added' ? 'new' : picture(from, f.previous_filename ?? f.filename)
  const after = f.status === 'removed' ? 'removed' : picture(headRefOid, f.filename)
  return `| \`${name}\` | ${before} | ${after} |`
})
const section = shots.length
  ? [START, `## Screenshots`, '', `The ${shots.length === 1 ? 'picture' : `${shots.length} pictures`} in \`${FOLDER}\` that this changes, from the fake engine on macOS.`, '', '| | Before | After |', '| --- | --- | --- |', ...rows, END].join('\n')
  : ''

const start = body.indexOf(START)
const end = body.indexOf(END)
const evidence = body.indexOf('<!-- evidence:start -->')
let next: string
if (start >= 0 && end > start) next = (body.slice(0, start) + section + body.slice(end + END.length)).replace(/\n{3,}/g, '\n\n')
else if (!section) next = body
// Above the test results, which are long.
else if (evidence >= 0) next = `${body.slice(0, evidence)}${section}\n\n${body.slice(evidence)}`
else next = `${body.trimEnd()}\n\n${section}\n`
if (next !== body) {
  const file = `${process.env.TMPDIR ?? '/tmp'}/pr-screenshots-${pr}.md`
  writeFileSync(file, next)
  gh('pr', 'edit', String(pr), '--body-file', file)
}
console.log(shots.length ? `${shots.length} screenshots ${next === body ? 'already' : 'put'} in the description of PR #${pr}.` : `PR #${pr} changes no screenshots.`)
