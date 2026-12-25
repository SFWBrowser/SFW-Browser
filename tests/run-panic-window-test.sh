#!/bin/sh
# Checks the layout of the panic key's settings, offline and with nothing shown.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
grep -q '^let app = NSApplication.shared$' ../main.swift
{ sed '/^let app = NSApplication.shared$/,$d' ../main.swift; cat panic-window-test.swift; } > "$T/main.swift"
mkdir -p "$T/sfwb-panic-window/Library/Preferences"
swiftc $(ls ../*.swift | grep -v '/main.swift$') "$T/main.swift" -o "$T/sfwb-panic-test"
CFFIXED_USER_HOME="$T/sfwb-panic-window" "$T/sfwb-panic-test"
