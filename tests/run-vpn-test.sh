#!/bin/sh
# Checks the VPN end to end (needs the internet): WARP with SFWB_WIREPROXY=/path/to/wireproxy, Tor with SFWB_TOR=/path/to/tor.
# webrtc: with the VPN on, pages can't learn the real address through WebRTC. ./build.sh puts both helpers in build/.
set -e
cd "$(dirname "$0")"
: "${SFWB_WIREPROXY:=$PWD/../build/wireproxy}" "${SFWB_TOR:=$PWD/../build/tor/tor}"
export SFWB_WIREPROXY SFWB_TOR
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
for t in vpn tor webrtc; do
  mkdir -p "$T/$t/support"
  cp "$t-test.swift" "$T/$t/main.swift"
  swiftc ../vpn.swift ../dns.swift ../files.swift "$T/$t/main.swift" -o "$T/$t/test"
  echo "== $t"
  "$T/$t/test" "$T/$t/support"
done
