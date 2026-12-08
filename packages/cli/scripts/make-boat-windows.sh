#!/usr/bin/env bash
# Makes the Windows machine test-boat-windows.sh runs in. Run it on a new large Boat machine, then run the tests
# there once to fetch the models, take Trove out again, switch Windows off and save the snapshot:
#   boat new --type large --name trove-windows && boat push <id> . --to /home/user/trove
#   boat exec <id> --timeout 0 --stream -- bash trove/packages/cli/scripts/make-boat-windows.sh
#   boat exec <id> --timeout 0 --stream -- bash trove/packages/cli/scripts/test-boat-windows.sh
#   boat exec <id> -- bash trove/packages/cli/scripts/make-boat-windows.sh clean && boat snapshot <id> trove-windows
# Windows Server 2025, as on GitHub's runners, installs itself from Microsoft's evaluation image (about ten
# minutes); the evaluation runs out after 180 days, and the snapshot is made again. With it go what the runners
# have and the scripts use: Git Bash, Node for npm, the Visual C++ runtime, Bun and an unzip.
set -euo pipefail
win() { ssh -i ~/.ssh/winvm -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=5 Docker@127.0.0.1 "$@"; }
# A snapshot keeps the disk in ~/winvm and not Docker's containers: a machine made from it gets the container anew,
# and Windows starts from the disk as it was.
vm() {
  docker start windows >/dev/null 2>&1 && return
  docker run -d --name windows -e VERSION=2025 -e RAM_SIZE=12G -e CPU_CORES=8 -e DISK_SIZE=64G \
    --device /dev/kvm --device /dev/net/tun --cap-add NET_ADMIN --stop-timeout 120 \
    -p 127.0.0.1:2222:22 -v ~/winvm/storage:/storage -v ~/winvm/oem:/oem dockurr/windows >/dev/null && return
  # On a machine that has just come up, `docker run` has made the container and then failed saying its name was
  # taken, by that same container: it is there, and only has to be started.
  docker start windows >/dev/null
}
if [ "${1:-}" = start ]; then
  vm
  exit
fi
if [ "${1:-}" = clean ]; then
  win 'powershell -NoProfile -Command "Remove-ItemProperty -Path HKCU:\Software\Microsoft\Windows\CurrentVersion\Run -Name trove -ErrorAction SilentlyContinue; Get-Process trove,trove-app,llama-server -ErrorAction SilentlyContinue | Stop-Process -Force"
    rm -rf "$LOCALAPPDATA/Programs/trove" "$APPDATA/Microsoft/Windows/Start Menu/Programs/Trove.lnk" "$LOCALAPPDATA"/Temp/* 2>/dev/null; true'
  docker stop windows >/dev/null
  rm -rf ~/trove
  exit
fi
mkdir -p ~/winvm/storage ~/winvm/oem
[ -f ~/.ssh/winvm ] || ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/winvm
# Run by the installer at the end: the SSH server with this machine's key, and Defender's scanning off as on the runners.
cat > ~/winvm/oem/install.bat <<EOF
powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0; Set-Content -Path C:\ProgramData\ssh\administrators_authorized_keys -Value '$(cat ~/.ssh/winvm.pub)' -Encoding ascii; icacls C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant Administrators:F /grant SYSTEM:F; Set-Service sshd -StartupType Automatic; Start-Service sshd; New-NetFirewallRule -Name sshd-any -DisplayName sshd-any -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -Profile Any; Set-MpPreference -DisableRealtimeMonitoring \$true"
EOF
vm
t=$SECONDS
until win ver >/dev/null 2>&1; do [ $((SECONDS - t)) -lt 3600 ] || { docker logs windows 2>&1 | tail -5; exit 1; }; sleep 10; done
echo "Windows installed in $((SECONDS - t)) s"
win 'powershell -NoProfile -ExecutionPolicy Bypass -Command -' <<'EOF'
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force C:\setup, C:\tools\bun, $env:USERPROFILE\bin | Out-Null
$git = (Invoke-RestMethod https://api.github.com/repos/git-for-windows/git/releases/latest).assets | Where-Object name -like 'Git-*-64-bit.exe' | Select-Object -First 1
Invoke-WebRequest $git.browser_download_url -OutFile C:\setup\git.exe
Start-Process C:\setup\git.exe -ArgumentList '/VERYSILENT','/NORESTART','/SUPPRESSMSGBOXES' -Wait
Invoke-WebRequest https://nodejs.org/dist/v22.12.0/node-v22.12.0-x64.msi -OutFile C:\setup\node.msi
Start-Process msiexec -ArgumentList '/i','C:\setup\node.msi','/qn','/norestart' -Wait
Invoke-WebRequest https://aka.ms/vs/17/release/vc_redist.x64.exe -OutFile C:\setup\vc.exe
Start-Process C:\setup\vc.exe -ArgumentList '/install','/quiet','/norestart' -Wait
Invoke-WebRequest https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-windows-x64.zip -OutFile C:\setup\bun.zip
Expand-Archive C:\setup\bun.zip C:\setup\bun -Force
Copy-Item C:\setup\bun\bun-windows-x64\bun.exe C:\tools\bun\bun.exe
[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','Machine') + ';C:\tools\bun', 'Machine')
# Commands over SSH run in Git Bash, as the workflow's steps do.
New-ItemProperty -Path HKLM:\SOFTWARE\OpenSSH -Name DefaultShell -Value 'C:\Program Files\Git\bin\bash.exe' -PropertyType String -Force | Out-Null
# Git Bash has no unzip, which the runners do; the tar that comes with Windows reads zips.
[IO.File]::WriteAllText("$env:USERPROFILE\bin\unzip", "#!/bin/sh`n[ `"`$1`" = -q ] && shift`nexec /c/Windows/System32/tar.exe -xf `"`$(cygpath -w `"`$1`")`"`n")
Remove-Item -Recurse -Force C:\setup
EOF
win 'echo "bun $(bun --version), node $(node --version), $(git --version)"'
