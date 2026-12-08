// Politeness policy input: battery state from `pmset -g batt`.

export interface PowerState {
  onBattery: boolean
  /** 0-100, null when the machine has no battery. */
  percent: number | null
}

export type PowerSource = () => Promise<PowerState>

/** Embedding pauses on battery below this level. */
const LOW_BATTERY_PERCENT = 20

function parsePmset(out: string): PowerState {
  const pct = /(\d+)%/.exec(out)
  return { onBattery: out.includes("'Battery Power'"), percent: pct ? Number(pct[1]) : null }
}

export const pmsetPower: PowerSource = async () => {
  const proc = Bun.spawn(['pmset', '-g', 'batt'], { stdout: 'pipe', stderr: 'ignore' })
  return parsePmset(await new Response(proc.stdout).text())
}

export function shouldPauseForPower(p: PowerState): boolean {
  return p.onBattery && p.percent !== null && p.percent < LOW_BATTERY_PERCENT
}

/** True inside the hours given, which may run over midnight ("22:00" to "07:00"). */
export function withinHours(hours: { from: string; to: string }, now: Date): boolean {
  const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
  const [from, to, at] = [minutes(hours.from), minutes(hours.to), now.getHours() * 60 + now.getMinutes()]
  return from <= to ? at >= from && at < to : at >= from || at < to
}

/**
 * macOS thermal pressure: 0 nominal, 1 moderate (the fans are up), 2 heavy, the level at which the system itself
 * starts holding work back, and above.
 */
export async function thermalPressure(): Promise<number> {
  const proc = Bun.spawn(['notifyutil', '-g', 'com.apple.system.thermalpressurelevel'], { stdout: 'pipe', stderr: 'ignore' })
  return Number((await new Response(proc.stdout).text()).trim().split(' ').at(-1)) || 0
}
