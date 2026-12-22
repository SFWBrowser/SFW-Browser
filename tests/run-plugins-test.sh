#!/bin/sh
# Checks plugins and Fast Downloads offline: a local server with Range support stands in for the internet.
# Needs aria2c: run ./build.sh first (it caches it in build/), or set ARIA2. SHOTS=<folder> saves screenshots of the
# test's own Plugins page and popup there.
set -e
cd "$(dirname "$0")"
ARIA2=${ARIA2:-$(ls ../build/aria2-*/aria2c 2>/dev/null | tail -1)}
[ -x "$ARIA2" ] || { echo "aria2c not found: run ./build.sh first"; exit 1; }
ARIA2=$(cd "$(dirname "$ARIA2")" && pwd)/$(basename "$ARIA2")
T=$(mktemp -d)
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null || true; rm -rf "$T"' EXIT
mkdir -p "$T/www"
for f in big:8000000 slow:4000000 restart:3000000 popup:4000000 signed:300000 held:200000 builtin:100000; do
  head -c "${f#*:}" /dev/urandom > "$T/www/${f%%:*}.bin"
done
python3 range-server.py "$T" "$T/port" & SERVER=$!
cp plugins-test.swift "$T/main.swift"
swiftc ../plugins.swift ../fastdownloads.swift ../videodownloader.swift ../downloads.swift ../screenshare.swift ../shield.swift ../adblock.swift ../filters.swift \
  ../vpn.swift ../dns.swift ../brand.swift ../files.swift "$T/main.swift" -o "$T/plugins-test"
while [ ! -s "$T/port" ]; do sleep 0.1; done
SFWB_ARIA2="$ARIA2" SFWB_PLUGINS="$PWD/../plugins" "$T/plugins-test" "$T" "$(cat "$T/port")"
