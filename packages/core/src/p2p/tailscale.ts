import { existsSync } from 'node:fs'

/** How long the Tailscale client is given to answer. */
const TIMEOUT_MS = 5000

/** Where the client's command is when it is not on the PATH: the Mac app carries it, and Windows installs it here. */
const OTHER_PLACES = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']

/** This device's IPv4 address on its tailnet, from what `tailscale status --json` prints; null when it is not on one. */
export function tailnetAddress(status: unknown): string | null {
  const s = status as { BackendState?: unknown; Self?: { TailscaleIPs?: unknown } } | null
  if (s?.BackendState !== 'Running' || !Array.isArray(s.Self?.TailscaleIPs)) return null
  return s.Self.TailscaleIPs.find((ip): ip is string => typeof ip === 'string' && /^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) ?? null
}

/** Asks the Tailscale client on this machine, and no service of Tailscale's. Null without a client, or with it stopped. */
export async function findTailnetAddress(): Promise<string | null> {
  const command = Bun.which('tailscale') ?? OTHER_PLACES.find((p) => existsSync(p))
  if (!command) return null
  try {
    // The Mac app is one program for the window and the command: started by a daemon, it takes itself for the window
    // unless it is told.
    const proc = Bun.spawn([command, 'status', '--json'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: TIMEOUT_MS, env: { ...process.env, TAILSCALE_BE_CLI: '1' } })
    const out = await new Response(proc.stdout).text()
    return (await proc.exited) === 0 ? tailnetAddress(JSON.parse(out)) : null
  } catch {
    return null
  }
}
