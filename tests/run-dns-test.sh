#!/bin/sh
# Runs the DNS-over-HTTPS proxy and fetches through it: a site must load, an ad server AdGuard DNS blocks must not.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cp dns-test.swift "$T/main.swift"
swiftc ../dns.swift ../vpn.swift ../files.swift "$T/main.swift" -o "$T/dns-test"
"$T/dns-test"
