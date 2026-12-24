# Searching across your devices

Each machine runs trove and indexes its own files. Your devices form one group. Every device in it
answers the others' searches from the folders it shares, so a query on one shows results from all
that are switched on.

## Mail and other accounts

An account is shared only when you choose it, like a folder, and it starts unshared. A shared account is
searched and read on the device that signed in to it, each time you ask. Nothing of it is copied to the
other devices, so it gives no results while its device is away.

A shared account can also be found while its device is away. This is off at first: turn it on under the
account in Settings > Shared from Here, or with `trove peer share 1 7 --while-away 7`. The other devices then keep
the subject, sender, mailbox and date of each message and the names of its files, and find it by those.
The text of a message is never copied, on a device that keeps text included, so a message found this way
is read once its device is back. Who a message was sent to is not copied either: a search with `to:` finds
it only while its device is connected. It opens at once in your mail app where the same account is set up
there. Turning this off, or no longer sharing the account, removes the copies (see
[When you stop sharing](#when-you-stop-sharing)).

A message found on another device opens in the panel as one of your own does. If that device is away,
the panel says so and offers Open in Mail App and Copy Link in place of the text. It also says when the
device no longer shares the account. A file that came with it is copied to Downloads when you open it,
as [any file](#copying-a-file) is. An agent that is allowed a device reaches its folders, never its
accounts.

## Devices that are away

Each device also keeps the names, folders, sizes and dates of the files the others share. A device
that is asleep or away therefore still shows up in results, by file and folder name and marked
offline. A file you ask for from a device that is away is copied when it is back, and you get a
notification.

### A device that keeps the others' text

A device that is always on, such as a server, can also keep the text of what the others share
(`trove peer keep-text on`, off by default). Their files are then found by content while they are
away, on that device and, through it, on every other device of the group.

Their words count as they do for a file on the device itself. A file with most of the words is
found, and a rare word counts for more than a common one.

With the text, it keeps the vectors each device made for its own passages. Those files are then
found by meaning as well as by their words. The keeping device runs the embedding model only for the
query.

The text and vectors are kept in that device's database; the files stay where they were.

## When you stop sharing

When you stop sharing a folder or an account, or stop listing an account, the other devices drop what they
keep of it: the names, any text and vectors, and the small pictures.

- **A connected device** does so at once.
- **A device that is away** does so when it next connects. Until then the Shared from Here pane names it under
  the folder or account, and so do `trove peer list` and `trove peer share`.
- **A device on an older Trove** drops its copy too, but can't say that it has. It is named as one that may still
  have a copy until it is updated and has connected.

What is dropped is written over in that device's index file, so it cannot be read out of the file afterwards.
This guards against someone reading the file, not against recovering old data from the disk itself.

Two things stay on the other device, since they are its user's own copies: files copied to its Downloads or to
another folder, and files opened there, with whatever the app that opened them kept.

The notice rests on what each device says it holds. A device that was tampered with could say otherwise.
A folder removed from Trove is dropped by the other devices too, within a minute when they are connected, but no
notice names the ones that are away.

## Commands

```bash
trove peer invite            # prints a one-time invite (about 75 characters), valid for 10 minutes; the first one creates the group
trove peer join <invite>     # on the device being added; it shows six digits and waits to be allowed
trove peer approve [digits]  # on the inviting device: allow the one that asks, if it shows these digits
trove peer decline           # do not allow it, which ends the invite
trove peer list              # the other devices, whether each is connected directly or by relay, and at which address
trove peer remove <id>       # takes a device out of the group, on every device (--with-added: and the devices it let in)
trove peer recovery on       # make a recovery code; removing a device then needs it
trove peer leave             # this device leaves the group
trove peer share 1 3         # the sources (by id, from `trove sources`) the group may search and fetch from
trove peer share 1 7 --while-away 7  # also list account 7 on the other devices, by subject and sender
trove peer share none        # the default: nothing
trove search <query> --local # this machine only
trove get <ref>              # copy a file from another device into Downloads (--to <folder> for elsewhere)
trove get <ref> --text       # print its extracted text
trove get <query...>         # the same for the best match on another device; it says which file it took
trove get <ref> --cancel     # stop a copy that is running or waiting, as Ctrl-C does for the one it started
trove peer keep-text on      # on an always-on device: keep the others' text, to search it while they are away
```

## Copying a file

A result from another device shows its name and ends in a reference such as `6ba972551c:42`, which is
what `trove get` takes. Every copy is checked against a SHA-256 of the file before it is put in place.

If the device is not connected, the copy is made when the device is next connected. A copy that is
cut short continues then from where it stopped. `trove peer list` shows what is waiting.

## In the app

In the search panel, results from another device show its name. Opening a file copies it to Downloads
first; if its device is away, the copy is made when it is back.

The copy is saved under the name the result showed and marked as having come from another machine,
so macOS and Windows check it before they run it. A file that would run when opened, such as a script
or a shortcut, is shown in its folder and left for you to open.

Settings, opened with Cmd+comma, have the same controls as `trove peer` in two panes under Sharing:

- **Devices** is where you copy an invite, join with one, remove a device, and see or cancel copies.
- **Shared from Here** is where you choose which folders and accounts to share, and which accounts to find
  while this device is away. It also lists what this device gave out.

MCP searches stay on the local machine unless you allow devices (see [MCP](mcp.md)).

## Versions

Devices in a group tell each other the version of Trove they run each time they connect. `trove peer
list` and the Devices pane say which of the others runs an older one, with its version, so you know to
update it. An older device may not answer everything a newer one asks. When it is this device that is
behind, they say that instead, with the version the other runs.

A device on a release from before accounts could be shared is given your folders and none of your
accounts, until it is updated.

A device on a release up to 0.3.10 sends no version and is flagged without one. A device that has not
connected since the daemon started is not flagged, since its version is not known yet.

## Who is in the group

Any device in the group can invite another or remove one. The others learn of it the next time they
connect. A removed device stays out: to come back it joins again, as a new device. A device is in one
group at a time.

Every device is told when one joins, with the name of the device that allowed it, and when one leaves
or is removed.

### Allowing a device in

An invite alone lets nobody in. The device that uses it shows six digits and waits. The device that
made the invite asks whether to allow it, showing the same digits. It asks in Settings > Devices, in
the terminal that ran `trove peer invite`, or later with `trove peer approve`.

The digits come from the invite and the two devices' keys, so a device that got hold of your invite
shows other digits than the one in your hands.

An invite belongs to the first device that uses it; a second one is told that it was used. If a
device asks that you did not add, or the digits differ, do not allow it and make a new invite.

### Removing a device

Removing a device stops it from being answered; it does not take back what it already copied.

A device that was stolen may have let others in before you removed it. The removal lists them, and
`--with-added` or the switch in Settings sends them out with it.

### Recovery code

A recovery code keeps a stolen device from removing the others: once the group has one, removing a
device needs it, typed on any device. Only the device that created the group can make it, once, with
`trove peer recovery on` or Make Recovery Code in the Devices pane. It cannot be changed or turned off.

The code is shown once and kept on no device. The app also copies it to the clipboard and forgets it
when you press Done or leave the pane. The Devices pane then says the recovery code is on, and removes
a device with the code on the clipboard.

## Record of what was shared

Each device keeps a record of what it gave the others. It holds the files they copied from it and the
files whose text they read, with the device's name and the time.

`trove log` prints it, newest first, and `trove log clear` forgets it. The app's Shared from Here pane lists the
newest 20 under "Shared activity", with a Clear button. The newest 10,000 entries of the last 90 days
are kept, in the index, and never sent anywhere.

Text that a device takes in one go, as one that keeps text does, is one entry that names the first
file and counts the rest.

A shared folder's catalog goes to every device of the group, which search their own copy, and its
vectors to a device that keeps text.
Those, and the small pictures a device is sent, are not in the record.

## How devices connect

Device sharing uses [iroh](https://www.iroh.computer/): devices are identified by a public key and
connect over QUIC, directly when a path exists. It is off until you run `peer invite` or `peer join`.
Once on, the daemon contacts hosts run by n0, iroh's maintainers:

- relay servers under `relay.n0.iroh.link`, used to find a direct path and to carry traffic when
  there is none. Traffic is end-to-end encrypted; a relay sees device keys, IP addresses and volume.
- the discovery server `dns.iroh.link`, where each device publishes its current address under its key.

Set `"relay": false` under `p2p` in `settings.json` to use neither. Devices then reach each other only
at the addresses they last told the group, which in practice means the same network, or a private
network such as Tailscale.

### When to add Tailscale

Start with the relays on and nothing else: devices find each other from any network, and on most home
networks they connect directly. Tailscale on both devices is worth adding in three cases:

- You use it already. The address is found by itself, and the direct path no longer depends on getting
  through two routers.
- `trove peer list` keeps saying a device is connected by relay. Some routers, mobile networks and
  office firewalls allow no direct path, and a relayed connection is slower.
- You want nothing to pass n0's servers. With the relays off, Tailscale is what still connects devices
  on different networks.

Tailscale's own servers then arrange the connection in place of n0's, unless you run your own
(Headscale): it is a gain in privacy only if you trust them more.

### The address a device announces

A device on a tailnet finds its address there by itself and tells the group, on port 47610 when that
port is free. It asks the Tailscale client on the machine (`tailscale status --json`) and no service of
Tailscale's. It looks again every minute, and tells the group within that minute when the address has
changed.

`trove peer list` shows the address it found, and so does the Devices pane, with a switch that stops
and starts the finding. Being on the tailnet lets nobody in: a device still joins by an invite.

```bash
trove peer address 100.64.0.2    # a fixed address in place of the one found; port 47610 unless you add :port
trove peer address studio-mac    # a name, such as a MagicDNS one; each device looks it up when it connects
trove peer address auto          # back to the one found on Tailscale, as at first
trove peer address off           # announce no address
```

An invite made with the relays off carries the address the group reaches the device on, found or
typed, along with the addresses of its network interfaces. A device on the same tailnet joins with
the invite alone.

## Access and the device key

A device in the group can search and copy what is in the sources this device shares, and nothing
else.

The device key is kept in the system's store of secrets where there is one Trove can use without
asking you anything:

- Credential Manager on Windows
- the Secret Service on a Linux desktop, while its default keyring exists and is unlocked
- the Keychain on a Mac in a build signed with a Developer ID

Elsewhere, such as a server or a Linux desktop whose keyring is locked or not yet made, it is in `p2p.key` in the data directory (mode 0600). A backup or
snapshot made while the key was still in that file keeps its copy of it. The group is kept in
`settings.json`.

Once the key is in the Keychain, a release before 0.4.3 cannot read it. Put back on that Mac, such a
release searches as before and shares with no device until a newer release is installed.
