// What the fake engine is filled with: volumes, sources, the words its files are made of and a few pictures, recordings and videos.
import { join } from 'node:path'
import type { ItemKind, Message, Volume } from '@trove/core/types'

/**
 * Pictures, recordings and videos as the real engine returns them for "harbour": a moment in `loc.second`, and as
 * the snippet `at M:SS` alone (found by a frame or by how ten seconds sound) or `at M:SS: words` (a passage that was
 * written down). A picture found by what it shows has no snippet; one found by its words has them as the snippet.
 */
export type FakeMedia = { kind: ItemKind; ext: string; title: string; folder: string; found: { about: string[]; second?: number; words?: string } }
export const MEDIA: FakeMedia[] = [
  { kind: 'image', ext: 'jpg', title: 'IMG_5120', folder: 'Photos', found: { about: ['harbour', 'boats', 'sunset'] } },
  { kind: 'image', ext: 'png', title: 'Scan 2026-02-01', folder: 'Scans', found: { about: ['receipt', 'cafe'], words: 'Harbour Cafe, 14 Harbour Road. Two coffees and a cake, total 11.40 EUR' } },
  { kind: 'audio', ext: 'm4a', title: 'Voice memo 117', folder: 'Recordings', found: { about: ['harbour', 'boats'], second: 2465 } },
  { kind: 'audio', ext: 'm4a', title: 'Call with the landlord', folder: 'Recordings', found: { about: [], second: 754, words: 'so the harbour office stays ours until June, and the boats move out in the spring' } },
  { kind: 'video', ext: 'mov', title: 'Drone flight', folder: 'Videos', found: { about: ['harbour', 'boats', 'drone'], second: 8 } },
  { kind: 'video', ext: 'mp4', title: 'Offsite walkthrough', folder: 'Videos', found: { about: [], second: 3730, words: 'and this is the room over the harbour where we would all sit' } },
]
/** A message of the first made-up account, with what came with it. `webLink` is the page its webmail would have for it, `quoted` what it repeats of the message it answers. */
export type FakeMail = { title: string; daysAgo: number; author: Message['recipients'][number]; recipients: Message['recipients']; text: string; quoted?: string; link?: string; webLink?: string; /** The other mailboxes it is in, beside the inbox. */ alsoIn?: string[]; files?: Array<{ name: string; kind: ItemKind; size: number; text: string }> }
const person = (name: string) => ({ name, address: `${name.split(' ')[0]!.toLowerCase()}@example.org` })
const SAM = person('Sam Okafor')
const WELL_NOTES = [
  'Day {n}. The crew started at seven and drilled until the rig ran hot. The borewell gained six metres, mostly through weathered granite, and the water that came up was still cloudy.',
  'We kept a sample from every third metre in the labelled jars behind the store room. Please do not move them before the geologist has been.',
  'The school kitchen took its water from the tanker today. Two of the older children counted the buckets and wrote the number on the board, so we know what the pump will have to give.',
]
/** All of them are found by "borewell". */
export const MAIL_MESSAGES: FakeMail[] = [
  {
    title: 'Quote for the borewell pump',
    daysAgo: 2,
    author: person('Priya Nair'),
    recipients: [SAM, person('Tom Reyes')],
    link: 'mid:quote-118%40example.org',
    webLink: 'https://mail.example.org/?_mbox=INBOX&_uid=118',
    alsoIn: ['Projects/Borewell', 'Suppliers'],
    text: [
      'Hi Sam,',
      'The supplier sent the quote for the borewell pump this morning. It comes to 48,600, with the pipe and the control panel, and the price holds until the end of the month.',
      'I put the quote and a comparison with the other two suppliers in the attached files. The cheapest one leaves out the panel, so it ends up costing more.',
      'If you agree, reply by Friday and I will ask them to come on the 9th. They need the gate open from seven, and somebody on site who can sign for the delivery.',
      'Priya',
    ].join('\n\n'),
    files: [
      { name: 'Pump quote 2026-118.pdf', kind: 'pdf', size: 248_300, text: 'Quote 2026-118 for one submersible borewell pump with 60 metres of pipe and a control panel.' },
      { name: 'Supplier comparison.xlsx', kind: 'spreadsheet', size: 18_940, text: 'Three suppliers of a borewell pump, with price, delivery and what each leaves out.' },
    ],
  },
  {
    title: 'Diary of the borewell, all forty weeks of it',
    daysAgo: 9,
    author: person('Tom Reyes'),
    recipients: ['Sam Okafor', 'Priya Nair', 'Mira Holm', 'Anil Deshpande', 'Joana Prado', 'Kofi Mensah', 'Lena Fischer', 'Ravi Kumar', 'Sofia Rossi', 'Emeka Obi', 'Hana Sato', 'Luis Ortega'].map(person),
    link: 'mid:diary-40%40example.org',
    text: Array.from({ length: 480 }, (_, i) => WELL_NOTES[i % 3]!.replace('{n}', String(Math.floor(i / 3) + 1))).join('\n\n'),
  },
  {
    title: 'Water test results',
    daysAgo: 16,
    author: { address: 'lab@example.com' },
    recipients: [SAM],
    text: 'The sample from the borewell passed on every count. The full report follows by post.',
  },
]
/**
 * A reply with web addresses in it, one of them longer than a line, an address that is no web page, and the message
 * it answers quoted below. Found by "handpump", and by none of the words the other messages are looked for with.
 */
export const REPLY: FakeMail = {
  title: 'Re: Spares for the handpump',
  daysAgo: 1,
  author: person('Anil Deshpande'),
  recipients: [SAM],
  link: 'mid:spares-7%40example.org',
  text: [
    'Hi Sam,',
    'The seal kit is at https://pumps.example.com/parts/seal-kit?size=50 (the 50 mm one). It is in stock, and we can send it on Monday.',
    'The fitting guide, should the crew want it:\nhttps://pumps.example.com/guides/fitting-a-seal-kit-on-a-deep-handpump-step-by-step-with-pictures-and-torque-tables.pdf',
    'The price list is still on the old server, ftp://files.example.com/price-list, until we move it.',
    'Anil',
  ].join('\n\n'),
  quoted: ['On 22 Nov 2026, at 09:12, Sam Okafor <sam@example.org> wrote:', '> Do you have the seal kit for the handpump? The old one is listed at', '> https://pumps.example.com/parts/old-seal-kit and I am not sure it fits.', '>', '> Sam'].join('\n'),
}
/** The mail of the account another device shares. Found by "glaze". */
export const REMOTE_MESSAGES: FakeMail[] = [
  {
    title: 'Glaze order for the spring workshop',
    daysAgo: 4,
    author: person('Joana Prado'),
    recipients: [person('Mira Holm')],
    link: 'mid:glaze-31%40example.org',
    webLink: 'https://mail.example.org/?_mbox=INBOX&_uid=31',
    text: [
      'Hi Mira,',
      'The glaze for the spring workshop is ordered: two buckets of the celadon, one of the tenmoku and a small tin of the red. It should arrive on Thursday.',
      'The list with the prices is attached. Could you check that the celadon is the one that goes on at cone 6? The shop has two with nearly the same name.',
      'Joana',
    ].join('\n\n'),
    files: [{ name: 'Glaze order.pdf', kind: 'pdf', size: 86_200, text: 'Celadon, tenmoku and iron red glaze for the spring workshop, with prices.' }],
  },
]
export const ENCODER_BYTES = 555e6
export const SPEECH_BYTES = 1.0e9
export const PICTURE = join(import.meta.dir, '..', '..', '..', '..', 'packages', 'core', 'test-fixtures', 'sample-picture.jpg')
/** The first page of sample-text.pdf, as the engine draws it. */
export const PAGE = join(import.meta.dir, '..', '..', '..', '..', 'packages', 'core', 'test-fixtures', 'sample-page.jpg')
export const PHOTO = join(import.meta.dir, '..', '..', '..', '..', 'packages', 'core', 'test-fixtures', 'sample-photo.jpg')

/** A folder of source 1 that looks like a dataset: a download of COCO's validation pictures. */
export const FAKE_DATASET = { path: 'Downloads/coco/val2017', files: 5000 }

export const VOLUMES: Volume[] = [
  { uuid: 'vol-mac', name: 'Macintosh HD', mountPoint: '/', isExternal: false, isRemovable: false, fsType: 'apfs', online: true, lastSeenAt: 0 },
  { uuid: 'vol-work', name: 'Work SSD', mountPoint: '/Volumes/Work SSD', isExternal: true, isRemovable: true, fsType: 'apfs', online: true, lastSeenAt: 0 },
  { uuid: 'vol-archive', name: 'Archive 2019', mountPoint: null, isExternal: true, isRemovable: true, fsType: 'exfat', online: false, lastSeenAt: 0 },
]

export const DEFAULT_SOURCES: Array<{ name: string; volumeUuid: string; root: string; share: number; folders: string[] }> = [
  { name: 'Documents', volumeUuid: 'vol-mac', root: 'Users/sam/Documents', share: 0.3, folders: ['', 'Finance', 'Finance/Taxes', 'Home', 'Home/Lease', 'Health', 'Travel/Lisbon', 'Notes'] },
  { name: 'Desktop', volumeUuid: 'vol-mac', root: 'Users/sam/Desktop', share: 0.08, folders: ['', 'Screenshots', 'Inbox'] },
  { name: 'Projects', volumeUuid: 'vol-work', root: 'Projects', share: 0.3, folders: ['Acme', 'Acme/Contracts', 'Atlas', 'Atlas/Research', 'Hiring', 'Design Reviews'] },
  { name: 'NGO Shared', volumeUuid: 'vol-work', root: 'NGO', share: 0.14, folders: ['Grants', 'Volunteers', 'Board Minutes', 'Fundraising'] },
  { name: 'Old Laptop', volumeUuid: 'vol-archive', root: 'Backups/Old Laptop', share: 0.18, folders: ['Documents', 'Documents/Scans', 'Archive/2019', 'Photos'] },
]

export const SUBJECTS = [
  'Acme', 'Atlas', 'quarterly budget', 'onboarding', 'invoice', 'design review', 'release notes', 'hiring plan',
  'offsite', 'pricing', 'contract', 'migration', 'incident', 'retrospective', 'grant application', 'tax return',
  'lease', 'insurance', 'research', 'interview', 'volunteer schedule', 'board meeting', 'fundraising', 'travel',
]
export const NOUNS = ['notes', 'draft', 'summary', 'proposal', 'checklist', 'report', 'minutes', 'spec', 'plan', 'brief']
export const SENTENCES = [
  'The team agreed to ship the {s} changes before the end of the quarter.',
  'Please review the attached {s} and leave comments by Friday.',
  'Budget for the {s} was approved with a ten percent contingency.',
  'Open questions about the {s} are tracked in the shared checklist.',
  'We moved the {s} meeting to Thursday afternoon.',
  'The {s} numbers look healthier than last month.',
  'Action items from the {s} sync are listed below.',
  'Legal asked for a final copy of the {s} before signing.',
  'Receipts for the {s} were filed with the accountant in March.',
  'The landlord confirmed the {s} terms by email.',
]
/** Query word -> related words, standing in for embedding similarity. */
export const RELATED: Record<string, string[]> = {
  invoice: ['receipts', 'budget', 'pricing'],
  receipt: ['invoice', 'tax'],
  money: ['budget', 'invoice', 'pricing', 'fundraising'],
  rent: ['lease', 'landlord'],
  apartment: ['lease', 'landlord'],
  meeting: ['minutes', 'offsite', 'sync'],
  plan: ['roadmap', 'proposal', 'spec'],
  taxes: ['tax', 'receipts', 'accountant'],
  donors: ['fundraising', 'grant'],
  people: ['hiring', 'interview', 'volunteer'],
  trip: ['travel', 'offsite'],
}

export const KIND_WEIGHTS: Array<[ItemKind, string, number]> = [
  ['document', 'docx', 22], ['pdf', 'pdf', 24], ['spreadsheet', 'xlsx', 12], ['presentation', 'key', 6],
  ['text', 'md', 14], ['image', 'png', 10], ['video', 'mov', 2], ['audio', 'm4a', 2], ['archive', 'zip', 3],
  ['other', 'pages', 1], ['code', 'ts', 4],
]

export function mulberry32(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
