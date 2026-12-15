// What the fake engine is filled with: volumes, sources, the words its files are made of and a few pictures, recordings and videos.
import { join } from 'node:path'
import type { ItemKind, Volume } from '@trove/core/types'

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
