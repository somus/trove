// The macOS sandbox a program that reads files it did not write is run in.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/**
 * No network access, no opening of another program or address through the system, no Apple Events, and no writing
 * but to temporary folders and the folders named. Xberg links a Hugging Face client and model download code; with
 * this profile they cannot reach the network even if a code path tried, and a parser or decoder taken over by a
 * crafted file cannot connect anywhere, have the browser do it, or change the user's files, the app or anything
 * another program would run. It can still read them: reading files is its work. It can also still talk to the
 * system's services, so this narrows what such a program can do and does not make it harmless. What it is given on
 * inherited pipes and sockets the profile does not affect.
 */
const profile = (writable: number) =>
  `(version 1)(allow default)(deny network*)(deny lsopen)(deny appleevent-send)(deny file-write*)(allow file-write* (subpath "/private/var/folders") (subpath "/private/tmp") (subpath "/dev")${Array.from({ length: writable }, (_, i) => ` (subpath (param "W${i}"))`).join('')})`
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const sandboxCommand = (writable: string[] = []) => [SANDBOX_EXEC, ...writable.flatMap((dir, i) => ['-D', `W${i}=${dir}`]), '-p', profile(writable.length)]
/**
 * The words to put before a command for it to run in the sandbox: none where there is no such thing. `writable`
 * are folders it may write in besides the temporary ones.
 */
export const sandboxed = (writable: string[] = []) => (process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? sandboxCommand(writable) : [])

/**
 * The system's own helper in the sandbox. It reads pictures, PDF pages, sound and video with the system's decoders,
 * which keep the models they make ready in a folder named for the program: that one it may write.
 */
export const helperCommand = (helperPath: string, cachesDir = join(homedir(), 'Library', 'Caches')) => [...sandboxed([join(cachesDir, basename(helperPath))]), helperPath]
