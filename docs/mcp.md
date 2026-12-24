# MCP

The CLI can serve the index to an MCP client (for example a coding agent) over stdio, with four
tools: `search`, `fetch`, `list_sources` and `get_file`. It is off by default, and it stays on this
machine unless you name devices of your group for it to reach.

It is set up in the Agents pane of the app's Settings or with `trove mcp`. Both change the same settings, and a
change holds from the agent's next call on.

## In the app

Settings > Agents has the same choices as the commands below:

- **Let agents search with Trove** turns the server on. Once it is on, Copy Command and Copy Configuration copy
  what an agent needs to start it: the command, or an `mcpServers` entry for a configuration file.
- **Folders and contexts** is every folder at first. Turning Every Folder off keeps the folders you have and
  leaves out the ones you add later. Then each folder and context has a switch of its own.
- **Accounts** are off until you turn one on.
- **Other devices** are off until you turn one on, wholly or for some of the folders it shares. Where agents save
  copies is chosen there too.

What agents were given is in Settings > Shared from Here, which Show Activity opens.

## From the command line

```sh
trove mcp enable                  # allow it
trove mcp allow-context 3         # optional: limit it to these contexts
trove mcp allow-source 1 4        # optional: and these sources (--clear lifts a limit)
trove mcp allow-account 7         # optional: let it into these accounts too (none at first)
trove mcp allow-device 6ba972551c # optional: also search and fetch from these devices (ids from `trove peer list`)
trove mcp allow-device 6ba972551c:1,3  # or only from sources 1 and 3 of that device
trove mcp save-to ~/Inbox         # optional: where get_file puts its copies (--clear: back to Downloads)
trove mcp status
```

An account, such as mail, is not open to an agent until `trove mcp allow-account` names it, and an account
on another device is never open to one. Having no
limit opens every folder and no account, and `allow-source` and `allow-context` open folders only.

## What an agent can do

The first three tools only read. `get_file` copies a file from an allowed device into the Downloads
folder of the machine the MCP server runs on, or into the folder you set with `trove mcp save-to`. The
agent cannot name a folder itself. With no device allowed it does nothing. A device answers
MCP as it answers you: from the sources it shares with the group.

What an agent was given is kept in the same record as what the other devices were given, under the
name the client gives for itself: each search with its query and the number of results, each file
whose text it read, and each file it copied. `trove log` prints it (see [Devices](devices.md)).

## Connecting a client

Here `trove` is the installed command, `Trove.app/Contents/MacOS/trove` in the Mac app, or
`bun packages/cli/src/main.ts` in a checkout. Then configure your client to run `trove mcp` (or `bun /path/to/packages/cli/src/main.ts mcp`).

A Trove whose data folder was moved with `TROVE_DATA_DIR` needs that variable in the client's configuration as well
(`"env": { "TROVE_DATA_DIR": "/path/to/folder" }`), or the agent searches the default index. Copy Command and
Copy Configuration put it in.

Settings are re-read on every call, so `trove mcp disable` takes effect immediately. The allow-list is
applied inside the engine as a filter; a query cannot widen it.

