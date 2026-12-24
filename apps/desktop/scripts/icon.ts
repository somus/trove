// Draws Trove's icon and writes every file the packages carry, into apps/desktop/assets. Run it after changing
// the drawing, look at the pictures, and commit them: `bun scripts/icon.ts`.
//   icon.svg        the drawing, for the README and anywhere a vector is wanted
//   Trove.icns      macOS, on Apple's grid: an 824 px body on a 1024 px canvas, with its shadow
//   trove.ico       Windows, the body filling the picture
//   trove-<n>.png   Linux, the same, one per size the launcher asks for
//   src/ui/app-icon.ts   the 128 px picture as a data URL, so the app shows it without a file beside the program
// The menu bar's image on a Mac is the same cluster in one colour, drawn by native/hotkey-helper/main.swift.
import { Resvg } from '@resvg/resvg-js'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

type RGB = [number, number, number]
const rgb = (h: string): RGB => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) as RGB
// From a dot the light does not reach to the one that was found.
const GOLD = ['#3A3E4D', '#8A7440', '#FFC454', '#FFE7A8'].map(rgb)
const gold = (t: number) => {
  const p = t * (GOLD.length - 1)
  const i = Math.min(GOLD.length - 2, Math.floor(p))
  const [from, to] = [GOLD[i]!, GOLD[i + 1]!]
  return `rgb(${from.map((v, k) => Math.round(v + (to[k]! - v) * (p - i))).join(',')})`
}

// A hexagon of dots around the centre of the canvas. `hit` is the found one, as (column, row) on the slanted axes
// of a honeycomb; `reach` is how many dots away its light still shows.
type Cluster = { rings: number; pitch: number; hit: [number, number]; reach: number; least: number; most: number }
// 19 dots. Below 48 px they run together, so the small sizes show the seven around the centre.
const FULL: Cluster = { rings: 2, pitch: 156, hit: [1, -1], reach: 2.3, least: 34, most: 70 }
const SMALL: Cluster = { rings: 1, pitch: 236, hit: [1, -1], reach: 1.9, least: 68, most: 104 }

const BODY = { at: 100, size: 824, radius: 185.4 }

function drawing(c: Cluster, shadow: boolean): string {
  const at = (q: number, r: number): [number, number] => [512 + c.pitch * (q + r / 2), 512 + c.pitch * (Math.sqrt(3) / 2) * r]
  const [hx, hy] = at(...c.hit)
  let dots = ''
  for (let q = -c.rings; q <= c.rings; q++)
    for (let r = -c.rings; r <= c.rings; r++) {
      if (Math.abs(q + r) > c.rings) continue
      const [x, y] = at(q, r)
      const light = Math.max(0, 1 - Math.hypot(x - hx, y - hy) / (c.reach * c.pitch)) ** 1.5
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(c.least + (c.most - c.least) * light).toFixed(1)}" fill="${gold(light)}"/>`
    }
  const body = `x="${BODY.at}" y="${BODY.at}" width="${BODY.size}" height="${BODY.size}" rx="${BODY.radius}"`
  return `<defs>
<linearGradient id="ink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#262932"/><stop offset="1" stop-color="#101116"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="#FFC454" stop-opacity=".42"/><stop offset="1" stop-color="#FFC454" stop-opacity="0"/></radialGradient>
<clipPath id="body"><rect ${body}/></clipPath>
<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter>
</defs>
${shadow ? `<rect ${body} transform="translate(0 10)" fill="#000" fill-opacity=".3" filter="url(#shadow)"/>` : ''}
<rect ${body} fill="url(#ink)"/>
<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="${(c.reach * c.pitch * 1.05).toFixed(1)}" fill="url(#glow)" clip-path="url(#body)"/>
${dots}
<rect x="${BODY.at + 4}" y="${BODY.at + 4}" width="${BODY.size - 8}" height="${BODY.size - 8}" rx="${BODY.radius - 4}" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="8"/>`
}

const svg = (c: Cluster, tight: boolean) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${tight ? `${BODY.at} ${BODY.at} ${BODY.size} ${BODY.size}` : '0 0 1024 1024'}">${drawing(c, !tight)}</svg>\n`

function render(px: number, tight: boolean) {
  return new Resvg(svg(px <= 32 ? SMALL : FULL, tight), { fitTo: { mode: 'width', value: px } }).render()
}

// An .icns is a list of named PNGs. These names are the ones that hold PNGs on every macOS Trove supports.
function icns(): Buffer {
  const kinds: [string, number][] = [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]
  const parts = kinds.map(([kind, px]) => {
    const png = render(px, false).asPng()
    const head = Buffer.alloc(8)
    head.write(kind, 0, 'latin1')
    head.writeUInt32BE(png.length + 8, 4)
    return Buffer.concat([head, png])
  })
  const head = Buffer.alloc(8)
  head.write('icns', 0, 'latin1')
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4)
  return Buffer.concat([head, ...parts])
}

// An .ico holds a bitmap per size, bottom row first and blue first, each followed by a one-bit mask the alpha
// channel makes redundant but the format still requires. 256 px is a PNG, as Windows expects of that size.
function ico(): Buffer {
  const images = [16, 24, 32, 48, 64, 256].map(px => {
    const picture = render(px, true)
    if (px === 256) return { px, data: picture.asPng() }
    const rgba = picture.pixels
    const head = Buffer.alloc(40)
    head.writeUInt32LE(40, 0)
    head.writeInt32LE(px, 4)
    head.writeInt32LE(px * 2, 8)
    head.writeUInt16LE(1, 12)
    head.writeUInt16LE(32, 14)
    const colour = Buffer.alloc(px * px * 4)
    for (let y = 0; y < px; y++)
      for (let x = 0; x < px; x++) {
        const from = ((px - 1 - y) * px + x) * 4
        const to = (y * px + x) * 4
        const a = rgba.readUInt8(from + 3)
        // resvg gives colour already multiplied by alpha; a bitmap wants it plain.
        const plain = (v: number) => (a === 0 ? 0 : Math.min(255, Math.round((v * 255) / a)))
        colour[to] = plain(rgba.readUInt8(from + 2))
        colour[to + 1] = plain(rgba.readUInt8(from + 1))
        colour[to + 2] = plain(rgba.readUInt8(from))
        colour[to + 3] = a
      }
    const mask = Buffer.alloc(Math.ceil(px / 32) * 4 * px)
    return { px, data: Buffer.concat([head, colour, mask]) }
  })
  const head = Buffer.alloc(6 + images.length * 16)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach(({ px, data }, i) => {
    const at = 6 + i * 16
    head.writeUInt8(px === 256 ? 0 : px, at)
    head.writeUInt8(px === 256 ? 0 : px, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(data.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  return Buffer.concat([head, ...images.map(i => i.data)])
}

export const LINUX_SIZES = [32, 48, 128, 256]

if (import.meta.main) {
  const out = path.join(import.meta.dir, '..', 'assets')
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, 'icon.svg'), svg(FULL, true))
  writeFileSync(path.join(out, 'Trove.icns'), icns())
  writeFileSync(path.join(out, 'trove.ico'), ico())
  for (const px of LINUX_SIZES) writeFileSync(path.join(out, `trove-${px}.png`), render(px, true).asPng())
  const url = `data:image/png;base64,${Buffer.from(render(128, true).asPng()).toString('base64')}`
  writeFileSync(path.join(import.meta.dir, '..', 'src', 'ui', 'app-icon.ts'), `// Written by scripts/icon.ts. Do not edit.\nexport const APP_ICON = '${url}'\n`)
  console.log(`wrote ${out}`)
}
