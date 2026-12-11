// The macOS sandbox a program that reads files it did not write is run in.
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'

/**
 * No network access, and no writing inside the home folder. Xberg links a Hugging Face client and model download
 * code; with this profile they cannot reach the network even if a code path tried, and a parser or decoder taken
 * over by a crafted file can neither send what it reads nor change the user's files. It can still read them:
 * reading files is its work. What it is given on inherited pipes and sockets the profile does not affect.
 */
const SANDBOX_PROFILE = '(version 1)(allow default)(deny network*)(deny file-write* (subpath (param "HOME")))'
const SANDBOX_EXEC = '/usr/bin/sandbox-exec'
export const sandboxCommand = () => [SANDBOX_EXEC, '-D', `HOME=${realpathSync(homedir())}`, '-p', SANDBOX_PROFILE]
/** The words to put before a command for it to run in the sandbox: none where there is no such thing. */
export const sandboxed = () => (process.platform === 'darwin' && existsSync(SANDBOX_EXEC) ? sandboxCommand() : [])
