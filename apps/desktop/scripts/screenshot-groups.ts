// Which of the screenshots a pull request changes to show, for pr-screenshots.ts. A change to a part many screens
// share changes every picture of it, and every screen has a picture in each appearance, so one picture stands for the
// others with the same change.

/** Which pixels of a picture differ between the two commits, and how many. */
export type Changed = { differs: Uint8Array; count: number }
/** A changed picture: its name without the folder or `.png`, what GitHub says happened to it, and its changed pixels when both commits have it at one size. */
export type Shot = { name: string; status: string; changed?: Changed }

/** How much of what changes in two pictures must be the same pixels for one to stand for the other. Not all: the edges of letters are drawn a little differently on another background. */
const SAME = 0.9

const sameChange = (a: Changed, b: Changed) => {
  if (a.differs.length !== b.differs.length) return false
  let both = 0
  for (let i = 0; i < a.differs.length; i++) both += a.differs[i]! & b.differs[i]!
  return both / (a.count + b.count - both) >= SAME
}
const appearance = (name: string) => name.match(/-(dark|light)$/)?.[1]
const screen = (name: string) => name.replace(/-(dark|light)$/, '')

/**
 * The pictures to show, each with the names of those it stands for. `themed` is a pull request that changes the
 * colours themselves: one picture then stands only for others of its own appearance.
 */
export function groupShots<T extends Shot>(shots: T[], themed: boolean) {
  const groups: Array<{ shot: T; same: string[] }> = []
  for (const shot of shots) {
    const group = groups.find((g) => {
      if (themed && appearance(g.shot.name) !== appearance(shot.name)) return false
      if (g.shot.changed && shot.changed) return sameChange(g.shot.changed, shot.changed)
      // No pixels to compare, as with a new or removed screen: its two appearances are one change.
      return !g.shot.changed && !shot.changed && g.shot.status === shot.status && screen(g.shot.name) === screen(shot.name)
    })
    if (group) group.same.push(shot.name)
    else groups.push({ shot, same: [] })
  }
  return groups
}
