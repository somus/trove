// The sandbox a program that reads files it did not write is run in: the system's own on macOS, bubblewrap on Linux.
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'

/**
 * No network access, no opening of another program or address through the system, no Apple Events, and no writing
 * but to temporary folders and the folders named. Xberg links a Hugging Face client and model download code; with
 * this profile they cannot reach the network even if a code path tried, and a parser or decoder taken over by a
 * crafted file cannot connect anywhere, have the browser do it, or change the user's files, the app or anything
 * another program would run, or signal another process. It can still read them: reading files is its work. What
 * it is given on inherited pipes and sockets the profile does not affect.
 *
 * This lenient profile, which allows what it does not name, is the one of the system's own helper. That one reads
 * with Apple's frameworks (Vision, Core ML, the media decoders), which talk to services of the system whose names
 * differ from one version of macOS to the next: a list of them would break it on the next one. So it can still
 * talk to those services, which narrows what it can do and does not make it harmless.
 */
const named = (writable: number) => Array.from({ length: writable }, (_, i) => ` (subpath (param "W${i}"))`).join('')
const lenient = (writable: number) =>
  `(version 1)(allow default)(deny network*)(deny lsopen)(deny appleevent-send)(deny signal)(allow signal (target same-sandbox))(deny file-write*)(allow file-write* (subpath "/private/var/folders") (subpath "/private/tmp") (subpath "/dev")${named(writable)})`
/**
 * The profile of the document parser and ffmpeg, which read the formats most often used against a reader: what is
 * not named is refused. They read files, write the temporary folders, start programs that are held to the same,
 * and ask the system the few things a program asks to start at all. No service of the system is open to them but
 * those, so none can be asked to do what the profile refuses.
 */
const strict = (writable: number) =>
  [
    '(version 1)(deny default)',
    '(allow process-fork)(allow process-exec)(allow signal (target same-sandbox))(allow process-info* (target same-sandbox))',
    '(allow file-read*)',
    `(allow file-write* (subpath "/private/var/folders") (subpath "/private/tmp") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper")${named(writable)})`,
    '(allow file-ioctl (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
    '(allow sysctl-read)',
  ].join('')
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
const command = (profile: string, writable: string[]) => [SANDBOX_EXEC, ...writable.flatMap((dir, i) => ['-D', `W${i}=${dir}`]), '-p', profile]
/** The lenient profile, which the system's own helper runs in: see `helperCommand`. */
export const sandboxCommand = (writable: string[] = []) => command(lenient(writable.length), writable)
export const strictCommand = (writable: string[] = []) => command(strict(writable.length), writable)

let strictWorks: boolean | undefined
/**
 * Whether this system takes the strict profile: a version of macOS that does not know one of its words refuses
 * all of it, and the readers then run in the lenient one. Tried once.
 */
function macSandbox(writable: string[]): string[] {
  strictWorks ??= spawnSync(SANDBOX_EXEC, [...strictCommand().slice(1), '/usr/bin/true'], { stdio: 'ignore', timeout: 10_000 }).status === 0
  return strictWorks ? strictCommand(writable) : sandboxCommand(writable)
}

// On Linux the same is done with bubblewrap, as Flatpak and the coding agents do: the program gets namespaces of
// its own with no network in them, sees the files read-only but for the temporary folders and the folders named,
// and sees no other process. A socket in a file would still be open to it (the session bus runs programs for
// whoever asks), so a seccomp filter refuses it every new socket, and io_uring, which can make one.
const BWRAP_DIRS = ['/usr/bin', '/bin', '/usr/local/bin']
const SYSCALLS: Partial<Record<NodeJS.Architecture, { arch: number; socket: number; ioUringSetup: number }>> = {
  x64: { arch: 0xc000003e, socket: 41, ioUringSetup: 425 },
  arm64: { arch: 0xc00000b7, socket: 198, ioUringSetup: 425 },
}

/** The filter as the kernel takes it: instructions of a code, two jumps and a value. */
export function seccompFilter(arch: NodeJS.Architecture = process.arch): Buffer | null {
  const n = SYSCALLS[arch]
  if (!n) return null
  const [LOAD, EQUAL, AT_LEAST, RETURN] = [0x20, 0x15, 0x35, 0x06]
  const [KILL, ALLOW, REFUSE] = [0x80000000, 0x7fff0000, 0x00050001]
  const program: Array<[code: number, yes: number, no: number, value: number]> = [
    [LOAD, 0, 0, 4], // the architecture the call was made for
    [EQUAL, 1, 0, n.arch],
    [RETURN, 0, 0, KILL], // another one has other numbers: 32-bit calls on x64
    [LOAD, 0, 0, 0], // the number of the call
    [AT_LEAST, 3, 0, 0x40000000], // the x32 numbers of x64
    [EQUAL, 2, 0, n.socket],
    [EQUAL, 1, 0, n.ioUringSetup],
    [RETURN, 0, 0, ALLOW],
    [RETURN, 0, 0, REFUSE], // "operation not permitted"
  ]
  const out = Buffer.alloc(program.length * 8)
  program.forEach(([code, yes, no, value], i) => {
    out.writeUInt16LE(code, i * 8)
    out.writeUInt8(yes, i * 8 + 2)
    out.writeUInt8(no, i * 8 + 3)
    out.writeUInt32LE(value, i * 8 + 4)
  })
  return out
}

/**
 * bubblewrap's arguments. The filter is read from a file descriptor, which a shell opens: the programs are started
 * from several places, each with its own pipes, and none of them has to know.
 */
export function bubblewrapCommand(bwrap: string, filter: string, writable: string[] = []): string[] {
  const open = [...new Set(['/tmp', '/var/tmp', tmpdir(), ...writable])]
  return [
    '/bin/sh',
    '-c',
    'filter=$1; shift; exec "$0" --seccomp 9 "$@" 9<"$filter"',
    bwrap,
    filter,
    ...['--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--unshare-net'],
    ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'],
    ...open.flatMap((dir) => ['--bind-try', dir, dir]),
    ...['--die-with-parent', '--new-session', '--'],
  ]
}

let bubblewrap: { bwrap: string; filter: string } | null | undefined
/**
 * bubblewrap and the filter, where this machine has it and lets this user use it: some systems keep a user from
 * making namespaces, and inside a container there may be none to make. Tried once, by running it.
 */
function linuxSandbox(): { bwrap: string; filter: string } | null {
  if (bubblewrap !== undefined) return bubblewrap
  bubblewrap = null
  const bwrap = BWRAP_DIRS.map((dir) => join(dir, 'bwrap')).find((file) => existsSync(file))
  const program = seccompFilter()
  if (!bwrap || !program) return null
  try {
    // Kept open and without a name: what runs in the sandbox may write the temporary folders, and must not be
    // able to change the filter of the next one. /proc gives the open file a path for the shell.
    const dir = mkdtempSync(join(tmpdir(), 'trove-sandbox-'))
    writeFileSync(join(dir, 'filter'), program, { mode: 0o600 })
    const fd = openSync(join(dir, 'filter'), 'r')
    rmSync(dir, { recursive: true, force: true })
    const filter = `/proc/${process.pid}/fd/${fd}`
    if (spawnSync(bubblewrapCommand(bwrap, filter)[0]!, [...bubblewrapCommand(bwrap, filter).slice(1), bwrap, '--version'], { stdio: 'ignore', timeout: 10_000 }).status === 0) bubblewrap = { bwrap, filter }
    else closeSync(fd)
  } catch {}
  return bubblewrap
}

/**
 * The words to put before a command for it to run in the sandbox: none where there is no such thing. `writable`
 * are folders it may write in besides the temporary ones.
 */
export function sandboxed(writable: string[] = []): string[] {
  if (process.platform === 'darwin') return existsSync(SANDBOX_EXEC) ? macSandbox(writable) : []
  const linux = process.platform === 'linux' ? linuxSandbox() : null
  return linux ? bubblewrapCommand(linux.bwrap, linux.filter, writable) : []
}

/**
 * Whether the programs that read files run in a sandbox here: 'install' where they would if bubblewrap were
 * installed and allowed, 'none' where there is no sandbox to use.
 */
export const sandboxState = (): 'on' | 'install' | 'none' => (process.platform === 'win32' ? 'none' : sandboxed().length ? 'on' : process.platform === 'linux' ? 'install' : 'none')

/**
 * The system's own helper in the sandbox. It reads pictures, PDF pages, sound and video with the system's decoders,
 * which keep the models they make ready in a folder named for the program: that one it may write.
 */
export const helperCommand = (helperPath: string, cachesDir = join(homedir(), 'Library', 'Caches')) => [...(process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? sandboxCommand([join(cachesDir, basename(helperPath))]) : []), helperPath]
