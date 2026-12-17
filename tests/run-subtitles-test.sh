#!/bin/sh
# Checks the opaque subtitle copy: coordinates, what subs.js sends, fonts and drawing.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cp subtitles-test.swift "$T/main.swift"
swiftc ../subtitles.swift "$T/main.swift" -o "$T/subtitles-test"
"$T/subtitles-test"
