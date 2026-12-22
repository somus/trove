// Puts the screenshots a pull request changes into its description, before and after side by side, in a section of
// its own that a later run replaces. The pictures are the ones in screenshots/, as the two sides of the pull
// request have them, served by GitHub at those commits: push first, and nothing is uploaded.
//   bun scripts/pr-screenshots.ts <pr number>
// Run it after `boat-kit verify --pr <n>`, which keeps what it did not write. scripts/shot.tsx makes the pictures.
//
// A change to a part many screens share changes every picture of it, in both appearances. Where the same pixels of
// several pictures change, one is shown and the others are named, unless the pull request changes src/theme.ts:
// then one of each appearance is shown. Reading the pictures takes ffmpeg and both commits in this checkout.
import { writeFileSync } from 'node:fs'

const pr = Number(process.argv[2])
if (!pr) throw new Error('usage: pr-screenshots.ts <pr number>')

const START = '<!-- screenshots:start -->'
const END = '<!-- screenshots:end -->'
const FOLDER = 'apps/desktop/screenshots/'
const THEME = 'apps/desktop/src/theme.ts'
/** A picture is 1520 or 1720 points wide at twice the size: two to a row of a description read at 900 or so. */
const WIDTH = 420
/** How much of what changes in two pictures must be the same pixels for one to stand for the other. Not all: the edges of letters are drawn a little differently on another background. */
const SAME = 0.9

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
const themed = (compared.files ?? []).some((f) => f.filename === THEME)

/** A picture as a commit has it: its width and height from the PNG's header, and three bytes a pixel. */
const pixels = (sha: string, file: string) => {
  const png = Bun.spawnSync(['git', 'show', `${sha}:${file}`])
  if (png.exitCode !== 0) throw new Error(`${file} at ${sha.slice(0, 9)} is not in this checkout: fetch it first.`)
  const header = new DataView(png.stdout.buffer, png.stdout.byteOffset)
  const run = Bun.spawnSync(['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdin: png.stdout })
  if (run.exitCode !== 0) throw new Error(`ffmpeg could not read ${file}: ${run.stderr.toString().trim()}`)
  return { width: header.getUint32(16), height: header.getUint32(20), rgb: run.stdout }
}
/** Which pixels of a picture differ between the two commits, and how many. Nothing for a picture that is new, gone, of another size, or changed in its bytes alone. */
const changedPixels = (f: (typeof shots)[number]) => {
  if (f.status === 'added' || f.status === 'removed') return
  const before = pixels(from, f.previous_filename ?? f.filename)
  const after = pixels(headRefOid, f.filename)
  if (before.width !== after.width || before.height !== after.height) return
  const differs = new Uint8Array(after.width * after.height)
  let count = 0
  for (let i = 0; i < differs.length; i++) {
    if (after.rgb[i * 3] === before.rgb[i * 3] && after.rgb[i * 3 + 1] === before.rgb[i * 3 + 1] && after.rgb[i * 3 + 2] === before.rgb[i * 3 + 2]) continue
    differs[i] = 1
    count++
  }
  if (count > 0) return { differs, count }
}
type Changed = NonNullable<ReturnType<typeof changedPixels>>
const sameChange = (a: Changed, b: Changed) => {
  if (a.differs.length !== b.differs.length) return false
  let both = 0
  for (let i = 0; i < a.differs.length; i++) both += a.differs[i]! & b.differs[i]!
  return both / (a.count + b.count - both) >= SAME
}

const nameOf = (f: (typeof shots)[number]) => f.filename.slice(FOLDER.length, -'.png'.length)
const appearance = (name: string) => name.match(/-(dark|light)$/)?.[1]
/** The pictures to show, each with the names of those it stands for. */
const groups: Array<{ shot: (typeof shots)[number]; changed?: Changed; same: string[] }> = []
for (const shot of shots) {
  const changed = changedPixels(shot)
  const group = changed && groups.find((g) => g.changed && sameChange(g.changed, changed) && (!themed || appearance(nameOf(g.shot)) === appearance(nameOf(shot))))
  if (group) group.same.push(nameOf(shot))
  else groups.push({ shot, changed, same: [] })
}

const picture = (sha: string, file: string) => `<img width="${WIDTH}" src="https://raw.githubusercontent.com/${repo}/${sha}/${file}">`
const rows = groups.map(({ shot: f }) => {
  const before = f.status === 'added' ? 'new' : picture(from, f.previous_filename ?? f.filename)
  const after = f.status === 'removed' ? 'removed' : picture(headRefOid, f.filename)
  return `| \`${nameOf(f)}\` | ${before} | ${after} |`
})
const stoodFor = groups.filter((g) => g.same.length > 0).map((g) => `- \`${nameOf(g.shot)}\` stands for ${g.same.map((name) => `\`${name}\``).join(', ')}.`)
const count = shots.length === 1 ? 'picture' : `${shots.length} pictures`
const intro = stoodFor.length
  ? `This changes ${count} in \`${FOLDER}\`, from the fake engine on macOS. ${groups.length} are shown: where the same pixels of several pictures change, one stands for them.`
  : `The ${count} in \`${FOLDER}\` that this changes, from the fake engine on macOS.`
const section = shots.length
  ? [START, `## Screenshots`, '', intro, '', '| | Before | After |', '| --- | --- | --- |', ...rows, ...(stoodFor.length ? ['', ...stoodFor] : []), END].join('\n')
  : ''

const start = body.indexOf(START)
const end = body.indexOf(END)
const evidence = body.indexOf('<!-- evidence:start -->')
let next: string
if (start >= 0 && end > start) next = (body.slice(0, start) + section + body.slice(end + END.length)).replace(/\n{3,}/g, '\n\n')
else if (!section) next = body
// Above the evidence summary.
else if (evidence >= 0) next = `${body.slice(0, evidence)}${section}\n\n${body.slice(evidence)}`
else next = `${body.trimEnd()}\n\n${section}\n`
if (next !== body) {
  const file = `${process.env.TMPDIR ?? '/tmp'}/pr-screenshots-${pr}.md`
  writeFileSync(file, next)
  gh('pr', 'edit', String(pr), '--body-file', file)
}
console.log(shots.length ? `${groups.length} of ${count} ${next === body ? 'already' : 'put'} in the description of PR #${pr}.` : `PR #${pr} changes no screenshots.`)
