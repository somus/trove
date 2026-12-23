// The UIDs of a mailbox that trove knows, written as an IMAP sequence set ('1:500,502,600:9000') so that a mailbox
// of a hundred thousand messages is a short string in the cursor.

export function parseUids(set: string): number[] {
  const out: number[] = []
  for (const part of set.split(',')) {
    if (!part) continue
    const [from, to = from] = part.split(':').map(Number) as [number, number?]
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) throw new Error(`not a set of UIDs: ${set}`)
    for (let uid = from; uid <= to; uid++) out.push(uid)
  }
  return out
}

export function formatUids(uids: Iterable<number>): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < sorted.length; ) {
    let j = i
    while (sorted[j + 1] === sorted[j]! + 1) j++
    parts.push(i === j ? `${sorted[i]}` : `${sorted[i]}:${sorted[j]}`)
    i = j + 1
  }
  return parts.join(',')
}
