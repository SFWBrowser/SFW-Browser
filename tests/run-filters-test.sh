#!/bin/sh
# Checks the filter-list converter; given filter lists, also compiles them with WebKit and names any rule it rejects.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cp filters-test.swift "$T/main.swift"
swiftc -O ../filters.swift "$T/main.swift" -o "$T/filters-test"
"$T/filters-test" "$@"
