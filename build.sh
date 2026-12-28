#!/bin/sh
# Builds "SFW Browser.app" into /Applications (or the folder given as $1).
# UNIVERSAL=1 builds for both Apple silicon and Intel.
set -e
cd "$(dirname "$0")"
APP="${1:-/Applications}/SFW Browser.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
if [ -n "$UNIVERSAL" ]; then
  T=$(mktemp -d)
  swiftc -O -target arm64-apple-macos13 -o "$T/arm64" *.swift
  swiftc -O -target x86_64-apple-macos13 -o "$T/x86_64" *.swift
  lipo -create "$T/arm64" "$T/x86_64" -output "$APP/Contents/MacOS/SFWB"
  rm -rf "$T"
else
  swiftc -O -o "$APP/Contents/MacOS/SFWB" *.swift
fi
cp *.js "$APP/Contents/Resources/"
# Headings font (Bagel Fat One, SIL OFL) and the chameleon for the Settings and bookmark manager windows.
cp brand/* "$APP/Contents/Resources/"
# The Dock disguises (hiding.swift).
rm -rf "$APP/Contents/Resources/disguises" && cp -R disguises "$APP/Contents/Resources/"
# App icon from icon/icon.png (the SFWB glass wordmark, 1024 px with the macOS margin).
if [ ! -f build/AppIcon.icns ] || [ icon/icon.png -nt build/AppIcon.icns ]; then
  mkdir -p build && rm -rf build/AppIcon.iconset && mkdir build/AppIcon.iconset
  for s in 16 32 128 256 512; do
    sips -z $s $s icon/icon.png --out build/AppIcon.iconset/icon_${s}x${s}.png >/dev/null
    sips -z $((s*2)) $((s*2)) icon/icon.png --out build/AppIcon.iconset/icon_${s}x${s}@2x.png >/dev/null
  done
  iconutil -c icns build/AppIcon.iconset -o build/AppIcon.icns
fi
cp build/AppIcon.icns "$APP/Contents/Resources/"

# The VPN's WireGuard client (wireproxy, ISC licence), built from source with Go and cached in build/.
WIREPROXY=v1.1.3
if [ ! -x build/wireproxy ]; then
  if command -v go >/dev/null; then
    mkdir -p build
    SRC=$(cd /tmp && go mod download -json "github.com/whyvl/wireproxy@$WIREPROXY" | sed -n 's/^[[:space:]]*"Dir": "\(.*\)",$/\1/p')
    for arch in arm64 amd64; do
      (cd "$SRC" && CGO_ENABLED=0 GOOS=darwin GOARCH=$arch go build -trimpath -ldflags "-s -w" -o "$OLDPWD/build/wireproxy-$arch" ./cmd/wireproxy)
    done
    lipo -create build/wireproxy-arm64 build/wireproxy-amd64 -output build/wireproxy
    cp "$SRC/LICENSE" build/wireproxy-LICENSE.txt && chmod 644 build/wireproxy-LICENSE.txt
  elif [ -n "${UNIVERSAL:-}" ]; then
    echo "Go not found: a release build must have the VPN"; exit 1
  else
    echo "Go not found: building without the VPN (install Go to include it)"
  fi
fi
# Tor, for the Tor option of the VPN: the Tor Project's expert bundle, checked against pinned checksums.
TOR=16.0.4
if [ ! -x build/tor/tor ]; then
  mkdir -p build/tor-dl build/tor
  for a in aarch64:cad68d130daeaa24a10a6dd3c42174f5c20cbc0a91e84a9e0a88422fafebf0c8 x86_64:ef8d2b4e251b4649816caccac4b1006c0b44aa1d61ee7f08f3e10bb7724a6fd0; do
    arch=${a%%:*}; sum=${a#*:}
    f="build/tor-dl/tor-$arch.tar.gz"
    curl -fsSL -o "$f" "https://archive.torproject.org/tor-package-archive/torbrowser/$TOR/tor-expert-bundle-macos-$arch-$TOR.tar.gz"
    echo "$sum  $f" | shasum -a 256 -c - >/dev/null || { echo "Tor download checksum mismatch"; rm -rf build/tor build/tor-dl; exit 1; }
    mkdir -p "build/tor-dl/$arch" && tar xzf "$f" -C "build/tor-dl/$arch"
  done
  lipo -create build/tor-dl/aarch64/tor/tor build/tor-dl/x86_64/tor/tor -output build/tor/tor
  lipo -create build/tor-dl/aarch64/tor/libevent-2.1.7.dylib build/tor-dl/x86_64/tor/libevent-2.1.7.dylib -output build/tor/libevent-2.1.7.dylib
  cat build/tor-dl/aarch64/docs/tor.txt build/tor-dl/aarch64/docs/libevent.txt build/tor-dl/aarch64/docs/openssl.txt > build/tor/tor-LICENSES.txt
  chmod 755 build/tor/tor build/tor/libevent-2.1.7.dylib
  codesign --force --sign - build/tor/libevent-2.1.7.dylib build/tor/tor
  rm -rf build/tor-dl
fi
cp build/tor/tor build/tor/libevent-2.1.7.dylib "$APP/Contents/MacOS/"
install -m 644 build/tor/tor-LICENSES.txt "$APP/Contents/Resources/"
codesign --force --sign - "$APP/Contents/MacOS/libevent-2.1.7.dylib" "$APP/Contents/MacOS/tor"

if [ -x build/wireproxy ]; then
  cp build/wireproxy "$APP/Contents/MacOS/wireproxy"
  install -m 644 build/wireproxy-LICENSE.txt "$APP/Contents/Resources/"
  codesign --force --sign - "$APP/Contents/MacOS/wireproxy"
fi

# aria2c for the Fast Downloads plugin (GPL-2.0-or-later): no official macOS binary exists, so it is built here from
# the pinned release tarball with the system's compiler and TLS (AppleTLS), and cached in build/. The GPL text and
# a source link ship next to it. A clean PATH: other tools named like the system's (diff) break its configure script.
ARIA2=1.37.0
ARIA2_SHA=60a420ad7085eb616cb6e2bdf0a7206d68ff3d37fb5a956dc44242eb2f79b66b
A2="build/aria2-$ARIA2"
A2_ARCHS=$(uname -m); [ -n "$UNIVERSAL" ] && A2_ARCHS="arm64 x86_64"
for arch in $A2_ARCHS; do
  [ -x "$A2/aria2c" ] && lipo "$A2/aria2c" -verify_arch $arch 2>/dev/null && continue
  (
    PATH=/usr/bin:/bin:/usr/sbin:/sbin
    set -e
    D=build/aria2-dl
    mkdir -p "$D" "$A2"
    f="$D/aria2-$ARIA2.tar.xz"
    [ -f "$f" ] || curl -fsSL -o "$f" "https://github.com/aria2/aria2/releases/download/release-$ARIA2/aria2-$ARIA2.tar.xz"
    echo "$ARIA2_SHA  $f" | shasum -a 256 -c - >/dev/null || { echo "aria2 download checksum mismatch"; rm -f "$f"; exit 1; }
    rm -rf "$D/$arch" && mkdir "$D/$arch" && tar xJf "$f" -C "$D/$arch" --strip-components 1
    echo "building aria2 $ARIA2 for $arch (about a minute)"
    host=$arch; [ $arch = arm64 ] && host=aarch64
    flags="-O2 -mmacosx-version-min=13.0"
    (cd "$D/$arch" && ./configure --host=$host-apple-darwin --disable-nls --with-appletls --without-gnutls --without-openssl \
        --without-libnettle --without-libgmp --without-libgcrypt --without-libxml2 --without-libexpat --without-sqlite3 \
        --without-libssh2 --without-libcares --without-libuv --with-libz --enable-bittorrent --disable-metalink \
        CC="clang -arch $arch" CXX="clang++ -arch $arch" CFLAGS="$flags" CXXFLAGS="$flags" LDFLAGS="$flags" ZLIB_CFLAGS=" " ZLIB_LIBS=-lz \
      && make -j"$(sysctl -n hw.ncpu)") > "$D/$arch.log" 2>&1 || { tail -20 "$D/$arch.log"; echo "aria2 build failed: $D/$arch.log"; exit 1; }
    strip "$D/$arch/src/aria2c"
    if [ -x "$A2/aria2c" ]; then lipo -create "$A2/aria2c" "$D/$arch/src/aria2c" -output "$A2/aria2c.new" && mv "$A2/aria2c.new" "$A2/aria2c"
    else cp "$D/$arch/src/aria2c" "$A2/aria2c"; fi
    cp "$D/$arch/COPYING" "$A2/aria2-LICENSE.txt"
    printf 'aria2 %s (GPL-2.0-or-later), built from the unmodified release source:\nhttps://github.com/aria2/aria2/releases/download/release-%s/aria2-%s.tar.xz\nSHA-256 %s\nSource code: https://github.com/aria2/aria2\n' \
      $ARIA2 $ARIA2 $ARIA2 $ARIA2_SHA > "$A2/aria2-SOURCE.txt"
    rm -rf "$D/$arch" "$D/$arch.log"
  ) || exit 1
done
cp "$A2/aria2c" "$APP/Contents/MacOS/aria2c"
install -m 644 "$A2/aria2-LICENSE.txt" "$A2/aria2-SOURCE.txt" "$APP/Contents/Resources/"
codesign --force --sign - "$APP/Contents/MacOS/aria2c"

# Video Downloader's yt-dlp and ffmpeg aren't bundled: the app downloads them when the plugin is turned on
# (scripts/video-helpers.sh makes them). An app built over an older one loses its copies.
rm -rf "$APP/Contents/Resources/yt-dlp" "$APP/Contents/MacOS/ffmpeg" "$APP/Contents/Resources/yt-dlp-LICENSE.txt" \
  "$APP/Contents/Resources/ffmpeg-LICENSE.txt" "$APP/Contents/Resources/ffmpeg-SOURCE.txt"
# The plugins (shared with the Windows and Linux app): Resources/plugins/<id>/.
rm -rf "$APP/Contents/Resources/plugins" && mkdir -p "$APP/Contents/Resources/plugins"
for p in plugins/*/; do cp -R "${p%/}" "$APP/Contents/Resources/plugins/"; done
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>SFW Browser</string>
  <key>CFBundleDisplayName</key><string>SFW Browser</string>
  <key>CFBundleIdentifier</key><string>app.sfwb.browser</string>
  <key>CFBundleExecutable</key><string>SFWB</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION:-0.11.0-nightly.1}</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAudioCaptureUsageDescription</key><string>Video+ player listens to this browser's own sound to remove background noise and skip silent parts. Nothing is recorded or kept.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
echo "built $APP"
