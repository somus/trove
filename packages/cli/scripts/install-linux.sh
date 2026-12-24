#!/bin/sh
# Installs the `trove` in this folder for the current user and keeps its daemon running.
#   ./install.sh             install or update: ~/.local/lib/trove, ~/.local/bin/trove, a systemd user service,
#                            and where the build has the panel, trove-app and its launcher entry
#   ./install.sh --remove    stop the service and remove those (the data in ~/.local/share/trove stays)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
lib="$HOME/.local/lib/trove"
bin="$HOME/.local/bin"
unit="$HOME/.config/systemd/user/trove.service"
desktop="${XDG_DATA_HOME:-$HOME/.local/share}/applications/trove.desktop"
icons="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
panel=
has_systemd() { command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; }

if [ "${1:-}" = --remove ]; then
  if has_systemd; then systemctl --user disable --now trove.service 2>/dev/null || true; fi
  rm -f "$unit" "$bin/trove" "$bin/trove-app" "$desktop" "$icons"/*/apps/trove.png
  rm -rf "$lib"
  has_systemd && systemctl --user daemon-reload || true
  echo "Removed. Data is still in ${XDG_DATA_HOME:-$HOME/.local/share}/trove."
  exit 0
fi

# Started from inside the service, as an update that installs by itself is, this would be stopped along with the
# service half way: it moves out of the service first.
if has_systemd && [ -z "${TROVE_OUT_OF_SERVICE:-}" ] && command -v systemd-run >/dev/null && grep -q '/trove\.service' /proc/self/cgroup 2>/dev/null; then
  TROVE_OUT_OF_SERVICE=1 exec systemd-run --user --scope --quiet --collect sh "$0" "$@"
fi
# An update leaves starting at sign-in as the user has it (Settings, or trove config set startAtLogin off): a
# service that was turned off is not turned on again, and is only started when a daemon ran until now.
off=
ran=
if has_systemd && [ -f "$unit" ] && [ "$(systemctl --user is-enabled trove.service 2>/dev/null || true)" = disabled ]; then off=1; fi
if pgrep -f "^$lib/trove daemon" >/dev/null 2>&1; then ran=1; fi
if has_systemd; then systemctl --user stop trove.service 2>/dev/null || true; fi
"$lib/trove" stop >/dev/null 2>&1 || true
mkdir -p "$lib" "$bin"
install -m 755 "$here/trove" "$lib/trove"
rm -rf "$lib/native"
cp -R "$here/native" "$lib/native"
ln -sf "$lib/trove" "$bin/trove"
# The panel, where the build has one: a launcher entry, and a command to bind a key to.
if [ -f "$here/trove-app" ]; then
  install -m 755 "$here/trove-app" "$lib/trove-app"
  ln -sf "$lib/trove-app" "$bin/trove-app"
  for f in "$here"/icons/trove-*.png; do
    px=${f##*-}
    px=${px%.png}
    install -D -m 644 "$f" "$icons/${px}x$px/apps/trove.png"
  done
  mkdir -p "$(dirname "$desktop")"
  cat > "$desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Trove
Comment=Search your files by name and by what they say
Exec=$lib/trove-app
Icon=trove
Terminal=false
Categories=Utility;
StartupWMClass=trove
ENTRY
  panel=1
fi

if has_systemd; then
  mkdir -p "$(dirname "$unit")"
  cat > "$unit" <<UNIT
[Unit]
Description=trove search daemon
After=network-online.target

[Service]
ExecStart=$lib/trove daemon
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  if [ -n "$off" ]; then
    if [ -n "$ran" ]; then systemctl --user start trove.service; fi
    echo "Installed. The systemd user service 'trove' is left turned off: the daemon does not start when you sign in."
  else
    systemctl --user enable --now trove.service
    # Without this the service only runs while the user is logged in.
    loginctl enable-linger "$USER" 2>/dev/null || echo "Could not enable lingering: the daemon will stop when you log out. Run: sudo loginctl enable-linger $USER"
    echo "Installed. The daemon runs as the systemd user service 'trove'."
  fi
else
  echo "Installed. No systemd user session here: the daemon starts with the first trove command and stops at reboot."
fi
if [ -d "$here/native/llama-"* ] 2>/dev/null; then
  # The musl build carries its model server. Bun and the addons need the C++ runtime, and volumes are told apart with findmnt.
  for need in /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1; do [ -e "$need" ] || echo "Install the C++ runtime: apk add libstdc++ libgcc"; done | sort -u
  command -v findmnt >/dev/null || echo "Install findmnt: apk add findmnt"
# The embedding model's server needs it. Without it files are still found by their names and their words.
elif command -v ldconfig >/dev/null && ! ldconfig -p | grep -q 'libgomp\.so\.1'; then
  echo "To search by meaning, install libgomp and restart the daemon: sudo apt install libgomp1"
fi
if [ -n "$panel" ]; then
  echo "The panel is in your launcher as Trove. To summon it with a key, add a custom shortcut in your keyboard"
  echo "settings that runs: $lib/trove-app --toggle"
fi
case ":$PATH:" in *":$bin:"*) ;; *) echo "Add $bin to your PATH to run 'trove'." ;; esac
