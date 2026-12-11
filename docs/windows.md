# Windows

On Windows (x64) there is the daemon, the CLI, the MCP server and the search panel. Download `trove-windows-x64.zip` from the
[releases page](https://github.com/somus/trove/releases) and install it for the current user:

```powershell
Expand-Archive trove-windows-x64.zip .
powershell -ExecutionPolicy Bypass -File .\windows-x64\install.ps1
trove add C:\Users\me\Documents                # in a new terminal
trove search <query>
```

The installer copies it to `%LOCALAPPDATA%\Programs\trove`, puts that folder on the user's PATH, starts
the daemon at sign-in (turned off in Settings, or with `trove config set startAtLogin off`) and puts the panel in the Start menu as Trove, where Ctrl+Shift+Space opens it and closes it
(the key is in the properties of that shortcut); `install.ps1 -Remove` takes it out again. Its data is in `%LOCALAPPDATA%\Trove`. A
disk is known by its volume GUID, so a changed drive letter keeps its sources; a mapped network drive or a
`\\server\share` path is known by its root. Trove needs the Microsoft Visual C++ runtime, which a
new Windows lacks: the installer stops and says how to install it (`winget install --id Microsoft.VCRedist.2015+.x64 -e`,
or https://aka.ms/vs/17/release/vc_redist.x64.exe). There is no build for
Windows on ARM: the text extraction library has none.

## Building the archive

```bash
bash packages/cli/scripts/build-windows.sh      # writes dist/trove-windows-x64.zip, on any machine
bash packages/cli/scripts/test-windows.sh       # on Windows: installs it, indexes the test corpus and searches it
```

