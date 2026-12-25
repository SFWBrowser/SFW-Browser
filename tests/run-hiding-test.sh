#!/bin/sh
# Checks the opacity under the pointer, letting clicks through, the disguise and pausing on another sound output: the
# app itself, with tests/hiding-test.swift in place of its start. Its windows stay off the screen. SHOTS=<folder> saves pictures.
set -e
cd "$(dirname "$0")"
T=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$T"' EXIT
mkdir "$T/src" "$T/home" && cp ../*.swift "$T/src/" && cp -R ../disguises "$T/" && cp ../brand/chameleon.png ../brand/*.woff2 "$T/"
sed '/^app.delegate = delegate$/,$d' ../main.swift > "$T/src/main.swift" && cat hiding-test.swift >> "$T/src/main.swift"
# macOS pulls a window back to the screen's edge: the test's may stay off it.
sed -i '' 's/^final class BrowserWindow: NSWindow {/&\
    override func constrainFrameRect(_ f: NSRect, to s: NSScreen?) -> NSRect { f }/' "$T/src/main.swift"
grep -q constrainFrameRect "$T/src/main.swift"
swiftc "$T"/src/*.swift -o "$T/hiding-test"
CFFIXED_USER_HOME="$T/home" "$T/hiding-test" "$(basename "$T")/home"
