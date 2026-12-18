#!/bin/sh
# Checks the bookmark tree in a temporary folder.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cp bookmarks-test.swift "$T/main.swift"
swiftc ../bookmarks.swift ../import.swift ../files.swift "$T/main.swift" -o "$T/bookmarks-test"
"$T/bookmarks-test" "$T"
