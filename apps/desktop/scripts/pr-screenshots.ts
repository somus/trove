// Publishes the screenshots a pull request changes as its Screenshots artifact, before and after side by side, and
// links it under the evidence summary of the description. A later run replaces both. The pictures are the ones in
// screenshots/, as the two sides of the pull request have them, served by GitHub at those commits: push first, and
// nothing is uploaded. They are not in the Evidence artifact because each `boat-kit verify` replaces that one.
//   bun scripts/pr-screenshots.ts <pr number>
// Run it after `boat-kit verify --pr <n>`, which writes that summary and keeps what it did not write. scripts/shot.tsx
// makes the pictures.
//
// One picture stands for the others with the same change (screenshot-groups.ts), unless the pull request changes
// src/theme.ts: then one of each appearance is shown. Reading the pictures takes ffmpeg and both commits in this
// checkout, and publishing them takes the github/gh-pr-artifact extension of gh.
import { writeFileSync } from 'node:fs'
import { type Changed, groupShots } from './screenshot-groups.ts'

const pr = Number(process.argv[2])
if (!pr) throw new Error('usage: pr-screenshots.ts <pr number>')

const START = '<!-- screenshots:start -->'
const END = '<!-- screenshots:end -->'
const ARTIFACT = 'Screenshots'
const FOLDER = 'apps/desktop/screenshots/'
const THEME = 'apps/desktop/src/theme.ts'
/** A picture is 1520 or 1720 points wide at twice the size: two to a row of an artifact read at 900 or so. */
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
const changedPixels = (f: (typeof shots)[number]): Changed | undefined => {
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
const nameOf = (f: (typeof shots)[number]) => f.filename.slice(FOLDER.length, -'.png'.length)
const groups = groupShots(
  shots.map((file) => ({ file, name: nameOf(file), status: file.status, changed: changedPixels(file) })),
  themed,
)

const picture = (sha: string, file: string) => `<img width="${WIDTH}" src="https://raw.githubusercontent.com/${repo}/${sha}/${file}">`
const rows = groups.map(({ shot: { file: f } }) => {
  const before = f.status === 'added' ? 'new' : picture(from, f.previous_filename ?? f.filename)
  const after = f.status === 'removed' ? 'removed' : picture(headRefOid, f.filename)
  return `| \`${nameOf(f)}\` | ${before} | ${after} |`
})
const stoodFor = groups.filter((g) => g.same.length > 0).map((g) => `- \`${g.shot.name}\` stands for ${g.same.map((name) => `\`${name}\``).join(', ')}.`)
const count = shots.length === 1 ? 'picture' : `${shots.length} pictures`
const intro = stoodFor.length
  ? `This changes ${count} in \`${FOLDER}\`, from the fake engine on macOS. ${groups.length === 1 ? 'One is' : `${groups.length} are`} shown: a picture stands for the others with the same change.`
  : `The ${count} in \`${FOLDER}\` that this changes, from the fake engine on macOS.`
const report = [`## Screenshots for ${headRefOid.slice(0, 9)}`, '', intro, '', '| | Before | After |', '| --- | --- | --- |', ...rows, ...(stoodFor.length ? ['', ...stoodFor] : [])].join('\n')
const shown = `${shots.length} changed, ${groups.length} shown`
const section = shots.length ? [START, `- **Screenshots:** ${shown}, in [Screenshots](https://github.com/${repo}/pull/${pr}/artifacts) on the Artifacts tab.`, END].join('\n') : ''

const start = body.indexOf(START)
const end = body.indexOf(END)
const without = start >= 0 && end > start ? body.slice(0, start) + body.slice(end + END.length) : body
// Under the evidence summary, as a part of that section.
const EVIDENCE_END = '<!-- evidence:end -->'
const evidence = without.indexOf(EVIDENCE_END)
if (section && evidence < 0) throw new Error(`PR #${pr} has no evidence summary: run \`boat-kit verify --pr ${pr}\` first.`)
const at = evidence + EVIDENCE_END.length
// The artifact goes first, so the description never links to one that isn't there.
if (section) gh('pr-artifact', 'publish', String(pr), '--name', ARTIFACT, '--body', report, '--commit', headRefOid)
else if (gh('pr-artifact', 'list', String(pr), '--commit', 'all', '--json', 'name', '--jq', '.[].name').split('\n').includes(ARTIFACT)) gh('pr-artifact', 'delete', String(pr), ARTIFACT, '--yes')
const next = (section ? `${without.slice(0, at)}\n\n${section}\n${without.slice(at)}` : without).replace(/\n{3,}/g, '\n\n')
if (next !== body) {
  const file = `${process.env.TMPDIR ?? '/tmp'}/pr-screenshots-${pr}.md`
  writeFileSync(file, next)
  gh('pr', 'edit', String(pr), '--body-file', file)
}
console.log(section ? `${shown} in the ${ARTIFACT} artifact of PR #${pr}.` : `PR #${pr} changes no screenshots.`)
