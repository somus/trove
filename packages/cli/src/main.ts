#!/usr/bin/env bun
import { ErrorCode, RpcError } from '@trove/core/rpc/index'
import { clean } from './format.ts'
import { config } from './commands/config.ts'
import { context } from './commands/context.ts'
import { runDaemon } from './commands/daemon.ts'
import { mcp } from './commands/mcp-access.ts'
import { peer } from './commands/peer.ts'
import { get, history, log, search } from './commands/search.ts'
import { UsageError } from './commands/shared.ts'
import { account } from './commands/account.ts'
import { add, exclude, excluded, failed, pauseOrResume, read, removeOrRescan, sources } from './commands/sources.ts'
import { status, stop } from './commands/status.ts'
import { update } from './commands/update.ts'

const USAGE = `Usage: trove <command> [options]

  daemon                         Run the core in the foreground
  add <folder> [--name N] [--code]
                                 Index a folder (--code also indexes source code)
  account add <kind> [--name N] [--<setting> <value>...]
                                 Add an account, such as mail: \`trove account kinds\` lists the kinds and
                                 their settings. What is not given is asked for; a password always is, or is
                                 read from standard input.
  account show <id>              An account's settings and mailboxes, and which of them are read
  account read | skip <id> <mailbox...>
                                 Read a mailbox, or leave it out
  account signin <id>            Sign in again, as after a changed password
  sources                        List sources
  remove <id>                    Remove a source and its index
  rescan <id>                    Rescan a source
  status [--watch]               Show indexing status
  search <query...> [--limit N] [--keyword] [--json]
                                 Search; filters like "pdf last week in NGO" are understood
  context list                   List contexts
  context save <name> <sourceId...>
                                 Create or replace a context
  context remove <id>            Remove a context
  pause | resume                 Pause or resume indexing
  config                         Show the indexing settings: when it runs and what it leaves out
  config set <key> <value>       onBattery recent|all|nothing, pauseWhenHot on|off, gentle on|off, slowWhenWarm on|off, ocr on|off,
                                 pictures on|off, audio on|off, video on|off, transcripts on|off, hours 22:00-07:00|off,
                                 exclude.hidden on|off, startAtLogin on|off (start when you sign in)
  config add | remove <list> <name...>
                                 Change a list: exclude.folders, exclude.projectFolders, exclude.projectMarkers,
                                 exclude.packages, exclude.patterns, unread.extensions, unread.nameStarts,
                                 unread.nameHas
  config reset <key> | all       Back to the default
  excluded <sourceId> [--limit N] List what is excluded from a source, and why
  failed <sourceId> [--limit N]   List the files of a source that could not be read, and why
  exclude <sourceId>              Show the exclusions of this source only
  exclude <sourceId> add | remove <pattern...>
                                 Change them, such as 'Archive/**'; the source is scanned again
  read <sourceId>                Show the folders of this source read although they look like a dataset
  read <sourceId> add | remove <folder...>
                                 Read the pictures, recordings and videos of such a folder anyway, or list them
                                 by name again; the source is scanned again
  history [on | off | clear]     Show, switch or forget the record of results you opened (kept on this Mac)
  log [--limit N] [--json]       Show what was given out, newest first: the text read and the files copied by the
                                 other devices of the group, and what agents searched for, read and copied through MCP
  log clear                      Forget it
  stop                           Ask the daemon to shut down
  update                         Install the latest release in place of this one
  update --check                 Only say whether there is a newer release
  update on | off                Ask GitHub once a day whether there is one (on at first), or never
  update auto on | off           Install what is found by itself while the panel is not in use (on at first), or
                                 only say that it is out
  search ... --local             Search this machine only, without asking the other devices in its group
  search ... --all               Also list results well below the best match
  peer invite                    Print a one-time invite into this device's group (the first one creates it)
  peer join <invite>             Ask to join the group of the device that printed the invite. It shows six
                                 digits and waits to be allowed
  peer approve [digits]          Allow the device that asks to join, if it shows these digits
  peer decline                   Turn it away, which ends the invite
  peer list                      Show this device and the others in its group
  peer remove <id>               Take a device out of the group, for every member (an id prefix is enough).
                                 --with-added takes out the devices it let in too
  peer recovery on               Make a recovery code for the group. Removing a device then needs it, so a
                                 stolen device cannot remove the others. On the device that created the group
  peer leave                     Leave the group and turn device sharing off
  peer address <ip|name[:port]>  A fixed address the group reaches this device on
  peer address auto | off        Announce the address found on Tailscale, if this device is on a tailnet (as at
                                 first), or none
  peer share <sourceId...|none>  Choose the sources the other devices may search and fetch from (none at first)
  peer keep-text on | off        Keep the text of what the others share, so it is searched while they are away
                                 (for a device that is always on)
  get <ref> [--to <folder>]      Copy a file from another device (the ref ends its line in search results)
  get <query...>                 Copy the best match on another device, saying which file it is
  get <ref> --text               Print its extracted text instead
  get <ref> --cancel             Stop a copy that is running or waiting
  mcp                            Run the MCP server on stdio (must be enabled)
  mcp enable | disable | status  Turn MCP access on or off, or show it
  mcp allow-context <id...> | allow-source <id...> [--clear]
                                 Limit MCP to these contexts or sources (--clear lifts the limit)
  mcp allow-account <id...> [--clear]
                                 Let MCP into these accounts too: none is open to it until named here
  mcp allow-device <id[:sourceId,...]>... [--clear]
                                 Let MCP also search and fetch from these devices of the group (none at first),
                                 wholly or only in the listed sources of the device
  mcp save-to <folder> | --clear The folder MCP copies files from other devices into (Downloads at first)`

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  switch (command) {
    case 'daemon':
      return runDaemon()
    case 'add':
      return add(rest)
    case 'account':
      return account(rest)
    case 'sources':
      return sources()
    case 'remove':
    case 'rescan':
      return removeOrRescan(command, rest)
    case 'status':
      return status(rest)
    case 'search':
      return search(rest)
    case 'get':
      return get(rest)
    case 'context':
      return context(rest)
    case 'history':
      return history(rest)
    case 'log':
      return log(rest)
    case 'config':
      return config(rest)
    case 'exclude':
      return exclude(rest)
    case 'read':
      return read(rest)
    case 'excluded':
      return excluded(rest)
    case 'failed':
      return failed(rest)
    case 'pause':
    case 'resume':
      return pauseOrResume(command)
    case 'stop':
      return stop()
    case 'update':
      return update(rest)
    case 'peer':
      return peer(rest)
    case 'mcp':
      return mcp(rest)
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return console.log(USAGE)
    default:
      throw new UsageError(`unknown command: ${command}`)
  }
}

try {
  await main(process.argv.slice(2))
} catch (err) {
  if (err instanceof UsageError) {
    console.error(`trove: ${clean(err.message)}\n\n${USAGE}`)
    process.exit(2)
  }
  const code = (err as NodeJS.ErrnoException).code
  // A daemon from another release does not know a request this one makes.
  const other = err instanceof RpcError && err.code === ErrorCode.methodNotFound
  const message = code === 'ENOENT' || code === 'ECONNREFUSED' ? 'cannot reach the trove daemon' : other ? `the daemon running is another version of trove and does not know this command. Run trove stop, then try again (${(err as Error).message})` : (err as Error).message
  // Engine errors can quote file paths.
  console.error(`trove: ${clean(message, '\n')}`)
  process.exit(1)
}
