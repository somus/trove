# Installs the trove in this folder for the current user.
#   .\install.ps1            install or update: %LOCALAPPDATA%\Programs\trove, that folder on the user's PATH, the
#                            daemon started when the user signs in, and the panel in the Start menu (Ctrl+Shift+Space).
#                            An update leaves starting at sign-in as it is: it can be turned off (Settings, or
#                            trove config set startAtLogin off)
#   .\install.ps1 -Remove    take it out again (the data in %LOCALAPPDATA%\Trove stays)
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$dest = Join-Path $env:LOCALAPPDATA 'Programs\trove'
$path = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @($path -split ';' | Where-Object { $_ -and $_ -ne $dest })
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Trove.lnk'

Get-Process trove-app -ErrorAction SilentlyContinue | Stop-Process -Force
# Whatever the daemon says as it stops is let pass: with errors made to stop the script, Windows PowerShell also stops
# at a line a program writes to its error output, and the daemon may close the connection before it has answered.
if (Test-Path (Join-Path $dest 'trove.exe')) {
  $ErrorActionPreference = 'Continue'
  & (Join-Path $dest 'trove.exe') stop *> $null
  $ErrorActionPreference = 'Stop'
}
if ($Remove) {
  if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
  [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User')
  Remove-ItemProperty -Path $run -Name 'trove' -ErrorAction SilentlyContinue
  Remove-Item $shortcut -ErrorAction SilentlyContinue
  Write-Output "Removed. Data is still in $(Join-Path $env:LOCALAPPDATA 'Trove')."
  exit 0
}
# The addons and the model server need the Microsoft C++ runtime, which a new Windows does not have.
$missing = @('vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll') | Where-Object { -not (Test-Path (Join-Path $env:SystemRoot "System32\$_")) }
if ($missing) {
  Write-Output 'Trove needs the Microsoft Visual C++ runtime, which this Windows does not have. Install it, then run this again:'
  Write-Output '  winget install --id Microsoft.VCRedist.2015+.x64 -e'
  Write-Output '  or download https://aka.ms/vs/17/release/vc_redist.x64.exe and run it'
  exit 1
}
# An update, not a first install: what the user chose about starting at sign-in stays.
$update = Test-Path (Join-Path $dest 'trove.exe')
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'trove*.exe') $dest
if (Test-Path (Join-Path $dest 'native')) { Remove-Item -Recurse -Force (Join-Path $dest 'native') }
Copy-Item -Recurse -Force (Join-Path $PSScriptRoot 'native') $dest
[Environment]::SetEnvironmentVariable('Path', (($parts + $dest) -join ';'), 'User')
# At sign-in: a command that needs the daemon starts it when none runs, its output kept in trove.log. conhost --headless keeps a console window from showing.
$exe = Join-Path $dest 'trove.exe'
# The same value as trove writes when this is turned on later (core login.ts).
$starts = [bool](Get-ItemProperty -Path $run -Name 'trove' -ErrorAction SilentlyContinue)
if (-not $update -or $starts) {
  # A new account has no such key yet.
  if (-not (Test-Path $run)) { New-Item -Path $run -Force | Out-Null }
  Set-ItemProperty -Path $run -Name 'trove' -Value "conhost.exe --headless `"$exe`" sources"
  $starts = $true
}
# The panel: a Start menu shortcut whose key opens it, and closes the open one.
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
$link.TargetPath = Join-Path $dest 'trove-app.exe'
$link.Arguments = '--toggle'
$link.Hotkey = 'CTRL+SHIFT+SPACE'
$link.Description = 'Search your files by name and by what they say'
$link.Save()
Write-Output "Installed in $dest. $(if ($starts) { 'The daemon starts when you sign in.' } else { 'Starting when you sign in is left turned off.' }) Trove is in the Start menu (Ctrl+Shift+Space). Or open a new terminal and run: trove add <folder>"
