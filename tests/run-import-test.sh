#!/bin/sh
# Builds fake browser profiles and checks the importer against them.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
python3 make-fixtures.py "$T/home" >/dev/null
cp import-test.swift "$T/main.swift"
swiftc ../import.swift "$T/main.swift" -o "$T/import-test"
"$T/import-test" "$T/home"
