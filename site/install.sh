#!/bin/sh
# Installs SFW Browser on macOS or Linux, or puts the newest version over an older one:
#   curl -fsSL https://sfwbrowser.vercel.app/install.sh | sh
# The file comes from the project's GitHub releases and is checked against the release's SHA256SUMS.txt.
# macOS: /Applications (or ~/Applications). Linux: ~/.local/bin, and an entry in the applications menu. No root needed.
# SFWB_DIR=<folder> installs somewhere else, SFWB_OPEN=0 doesn't open it at the end.
set -eu

die() { echo "SFW Browser: $*" >&2; exit 1; }
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
fetch() { curl -fL --proto '=https' --retry 3 "$@"; }

main() {
  releases=https://github.com/SFWBrowser/SFW-Browser/releases
  case "$(uname -s)" in
    Darwin) kind='SFW-Browser-macOS-.*\.zip'
      [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || die "needs macOS 13 or later." ;;
    Linux) kind='SFW-Browser-.*\.AppImage'
      [ "$(uname -m)" = x86_64 ] || die "the Linux version is for x64 computers only." ;;
    *) die "this script is for macOS and Linux. For Windows see https://sfwbrowser.vercel.app/download.html" ;;
  esac
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  fetch -sS -o "$tmp/sums" "$releases/latest/download/SHA256SUMS.txt" || die "couldn't reach GitHub."
  line=$(grep -E "^[0-9a-f]{64} [ *]$kind\$" "$tmp/sums" | head -1)
  sum=${line%% *} name=${line##*[ *]}
  [ -n "$name" ] || die "the newest release has no file for this system."
  version=$(echo "$name" | sed -E 's/.*-([0-9]+\.[0-9]+\.[0-9]+)\.(zip|AppImage)$/\1/')
  echo "Downloading SFW Browser $version"
  fetch -# -o "$tmp/$name" "$releases/download/v$version/$name" || die "the download failed."
  [ "$(sha256 "$tmp/$name")" = "$sum" ] || die "the download is damaged (its checksum is wrong). Nothing was installed."
  if [ "$(uname -s)" = Darwin ]; then mac; else linux; fi
}

mac() {
  dir=${SFWB_DIR:-/Applications}
  if [ -z "${SFWB_DIR:-}" ] && [ ! -w "$dir" ]; then dir=$HOME/Applications; fi
  mkdir -p "$dir"
  app="$dir/SFW Browser.app"
  if pgrep -qf "^$app/Contents/MacOS/SFWB"; then die "quit SFW Browser first, then run this again."; fi
  ditto -x -k "$tmp/$name" "$tmp/x"
  codesign --verify --deep --strict "$tmp/x/SFW Browser.app" || die "the app is damaged. Nothing was installed."
  # The old one stays until the new one is in place.
  if [ -d "$app" ]; then mv "$app" "$tmp/old.app"; fi
  mv "$tmp/x/SFW Browser.app" "$app" || { [ ! -d "$tmp/old.app" ] || mv "$tmp/old.app" "$app"; die "couldn't write to $dir."; }
  echo "Installed in $app"
  [ "${SFWB_OPEN:-1}" = 0 ] || open "$app"
}

linux() {
  dir=${SFWB_DIR:-$HOME/.local/bin} data=${XDG_DATA_HOME:-$HOME/.local/share}
  app="$dir/SFW-Browser.AppImage"
  mkdir -p "$dir" "$data/applications" "$data/icons/hicolor/512x512/apps"
  chmod +x "$tmp/$name"
  mv "$tmp/$name" "$app"
  # Its icon, and the menu entry. Without FUSE 2 an AppImage unpacks itself each time it starts.
  (cd "$tmp" && "$app" --appimage-extract 'usr/share/icons/hicolor/*/apps/*.png' >/dev/null 2>&1) || true
  icon=$(find "$tmp/squashfs-root" -name '*.png' -size +0 2>/dev/null | sort | tail -1)
  if [ -n "$icon" ]; then cp "$icon" "$data/icons/hicolor/512x512/apps/sfw-browser.png"; fi
  run="\"$app\""
  if ! ldconfig -p 2>/dev/null | grep -q 'libfuse\.so\.2'; then run="env APPIMAGE_EXTRACT_AND_RUN=1 $run"; fi
  cat > "$data/applications/sfw-browser.desktop" <<D
[Desktop Entry]
Type=Application
Name=SFW Browser
Comment=A small see-through browser that hides with a panic key
Exec=$run %U
Icon=sfw-browser
Categories=Network;WebBrowser;
StartupWMClass=sfw-browser
D
  if command -v update-desktop-database >/dev/null; then update-desktop-database "$data/applications" 2>/dev/null || true; fi
  echo "Installed as $app. SFW Browser is in your applications menu."
  if [ "${SFWB_OPEN:-1}" != 0 ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then eval "nohup $run >/dev/null 2>&1 &"; fi
}

main
