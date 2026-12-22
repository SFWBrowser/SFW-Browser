#!/bin/sh
# The Video Downloader's helpers (yt-dlp and ffmpeg), which the apps download when the plugin is turned on: this makes
# them as assets of the GitHub release helpers-video-1 of SFWBrowser/SFW-Browser, and uploads them. macOS only (it
# builds ffmpeg for macOS).
#   scripts/video-helpers.sh          makes them in build/helpers-video-1/ from upstream files checked against pinned
#                                     checksums, and prints their sizes and SHA-256
#   scripts/video-helpers.sh upload   checks them against the checksums compiled into the apps (VIDEO_HELPERS in
#                                     desktop/lib.js and videodownloader.swift), then creates the release with them
# Mirrored rather than fetched from upstream by the apps: BtbN's FFmpeg builds are nightly assets that get deleted, and
# no reputable LGPL-only ffmpeg for macOS exists, so it's built here. The macOS build isn't byte-for-byte reproducible:
# the apps pin the files made here. New files (new versions, a rebuild) go into a new tag (helpers-video-2) with new
# pins in both apps; files under a published tag never change.
set -e
cd "$(dirname "$0")/.."
TAG=helpers-video-1
REPO=SFWBrowser/SFW-Browser
OUT="build/$TAG"
DL=build/video-helpers-dl
FILES="yt-dlp-2026.12.12-mac.tar.gz yt-dlp-2026.12.12-win-x64.tar.gz yt-dlp-2026.12.12-linux-x64.tar.gz
ffmpeg-9.1-mac-universal.tar.gz ffmpeg-9.1-win-x64.tar.gz ffmpeg-9.1-linux-x64.tar.gz ffmpeg-9.1.tar.xz"

if [ "$1" = upload ]; then
  for f in $FILES; do [ -f "$OUT/$f" ] || { echo "missing $OUT/$f: run $0 first"; exit 1; }; done
  # Every archive must be the one the apps expect, byte for byte.
  node -e '
    const crypto = require("crypto"), fs = require("fs"), path = require("path");
    const { VIDEO_HELPERS: H } = require("./desktop/lib.js");
    let bad = 0;
    for (const p of Object.values(H.platforms)) for (const f of Object.values(p)) {
      const file = path.join(process.argv[1], f.file), sha = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      if (sha !== f.sha256 || fs.statSync(file).size !== f.size) { console.log("not the pinned file:", file); bad++; }
    }
    if (H.base !== `https://github.com/SFWBrowser/SFW-Browser/releases/download/${process.argv[2]}/`) { console.log("VIDEO_HELPERS.base is", H.base); bad++; }
    process.exit(bad ? 1 : 0);' "$OUT" "$TAG"
  grep -q "releases/download/$TAG/" videodownloader.swift || { echo "videodownloader.swift doesn't point at $TAG"; exit 1; }
  gh release create "$TAG" --repo "$REPO" --title "Video Downloader helpers 1" --latest=false --notes "yt-dlp 2026.12.12 and FFmpeg 9.1 (ffmpeg only, LGPL, no GPL or non-free parts) for the Video Downloader plugin. SFW Browser downloads these when the plugin is turned on and checks each against a SHA-256 built into the app. Each archive carries its licence and source notes; ffmpeg-9.1.tar.xz is FFmpeg's unmodified source. Made by scripts/video-helpers.sh. These files never change: new versions get a new tag." \
    $(for f in $FILES; do echo "$OUT/$f"; done) "$OUT/SHA256SUMS"
  exit 0
fi

PATH=/usr/bin:/bin:/usr/sbin:/sbin:$PATH
# The apps pin the files made here: making them again (new files, new checksums) is for a new tag.
[ ! -e "$OUT" ] || { echo "$OUT exists and the apps pin its files: move it away only to make files for a new tag"; exit 1; }
mkdir -p "$DL" "$OUT"
W=$(mktemp -d) && trap 'rm -rf "$W"' EXIT
# url sha256: downloaded once into build/video-helpers-dl/, then checked.
get() {
  f="$DL/$(basename "$1")"
  if [ ! -f "$f" ]; then curl -fsSL -o "$f.tmp" "$1" && mv "$f.tmp" "$f"; fi
  echo "$2  $f" | shasum -a 256 -c - >/dev/null || { echo "checksum mismatch: $1"; rm -f "$f"; exit 1; }
}
# Archives the apps unpack with the system's tar (macOS, Windows 10 and later, Linux): no owners, no macOS metadata.
pack() { out="$OUT/$1" dir=$2; shift 2; COPYFILE_DISABLE=1 tar --uid 0 --gid 0 --uname root --gname root --no-mac-metadata -czf "$out" -C "$dir" "$@"; }

# yt-dlp (Unlicense): the project's folder builds (the single-file ones unpack themselves on every run, which virus
# scanners then check: seconds a start). They bundle Python and packages under their own licences
# (_internal/THIRD_PARTY_LICENSES.txt), which go into yt-dlp-LICENSE.txt with yt-dlp's own.
YTDLP=2026.12.12
YU="https://github.com/yt-dlp/yt-dlp/releases/download/$YTDLP"
get "$YU/yt-dlp.tar.gz" 8376e3b29d340851a8e17fe1d061dc78c9e9ff137f0e3bc21581105039acec25
tar xzf "$DL/yt-dlp.tar.gz" -C "$W" yt-dlp/LICENSE
for t in mac:yt-dlp_macos.zip:yt-dlp_macos:29148ce37b511c90c7df1972b0c42746b20eef22dfc307224a1364ca3b5e1991 \
         win-x64:yt-dlp_win.zip:yt-dlp.exe:838224680e56894d2873fad6441c29a6f52641d96f7ecfd03dd3c799be53a9d7 \
         linux-x64:yt-dlp_linux.zip:yt-dlp_linux:37490532c844b62736f0625b355ef7af7f9006ffc7a7fcb51a4a0edd07294367; do
  IFS=: read -r os zip exe sum <<EOF
$t
EOF
  get "$YU/$zip" "$sum"
  d="$W/yt-$os" && mkdir -p "$d/yt-dlp" && tar xf "$DL/$zip" -C "$d/yt-dlp"
  chmod 755 "$d/yt-dlp/$exe"
  { printf 'yt-dlp %s, used by the Video Downloader plugin of SFW Browser: the project'\''s build %s/%s\n' $YTDLP "$YU" "$zip"
    printf '(SHA-256 %s), unchanged.\nSource: %s/yt-dlp.tar.gz, https://github.com/yt-dlp/yt-dlp\n\n' "$sum" "$YU"
    cat "$W/yt-dlp/LICENSE" && echo && cat "$d/yt-dlp/_internal/THIRD_PARTY_LICENSES.txt"
  } > "$d/yt-dlp-LICENSE.txt"
  pack "yt-dlp-$YTDLP-$os.tar.gz" "$d" yt-dlp yt-dlp-LICENSE.txt
done

# FFmpeg 9.1, only ffmpeg itself (yt-dlp does without ffprobe), with no GPL or non-free parts.
FFMPEG=9.1
FFMPEG_SHA=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
MIRROR="https://github.com/$REPO/releases/download/$TAG"
get "https://ffmpeg.org/releases/ffmpeg-$FFMPEG.tar.xz" $FFMPEG_SHA
cp "$DL/ffmpeg-$FFMPEG.tar.xz" "$OUT/"
# macOS: built here from the release source for both Apple silicon and Intel, only Apple's own frameworks
# (LGPL-2.1-or-later), cached in build/ffmpeg-9.1.
FF="build/ffmpeg-$FFMPEG"
FLAGS="--disable-doc --disable-ffplay --disable-ffprobe --disable-debug --disable-sdl2 --disable-xlib --disable-libxcb --disable-x86asm"
for arch in arm64 x86_64; do
  [ -x "$FF/ffmpeg" ] && lipo "$FF/ffmpeg" -verify_arch $arch 2>/dev/null && continue
  D="$W/ff-$arch" && mkdir -p "$D" "$FF" && tar xJf "$DL/ffmpeg-$FFMPEG.tar.xz" -C "$D" --strip-components 1
  echo "building ffmpeg $FFMPEG for $arch (a few minutes)"
  cross=""; [ $arch != "$(uname -m)" ] && cross="--enable-cross-compile"
  (cd "$D" && ./configure --arch=$arch --target-os=darwin $cross --cc="clang -arch $arch" \
      --extra-cflags=-mmacosx-version-min=13.0 --extra-ldflags=-mmacosx-version-min=13.0 $FLAGS \
    && make -j"$(sysctl -n hw.ncpu)") > "$W/ff-$arch.log" 2>&1 || { tail -20 "$W/ff-$arch.log"; echo "ffmpeg build failed"; exit 1; }
  grep -q '^!CONFIG_GPL=yes' "$D/ffbuild/config.mak" && grep -q '^!CONFIG_NONFREE=yes' "$D/ffbuild/config.mak" || { echo "ffmpeg isn't LGPL-only"; exit 1; }
  strip "$D/ffmpeg"
  if [ -x "$FF/ffmpeg" ]; then lipo -create "$FF/ffmpeg" "$D/ffmpeg" -output "$FF/ffmpeg.new" && mv "$FF/ffmpeg.new" "$FF/ffmpeg"
  else cp "$D/ffmpeg" "$FF/ffmpeg"; fi
  cp "$D/COPYING.LGPLv2.1" "$FF/ffmpeg-LICENSE.txt"
done
lipo "$FF/ffmpeg" -verify_arch arm64 && lipo "$FF/ffmpeg" -verify_arch x86_64
codesign --force --sign - "$FF/ffmpeg"
d="$W/ff-mac" && mkdir -p "$d" && cp "$FF/ffmpeg" "$FF/ffmpeg-LICENSE.txt" "$d/"
printf '%s\n' "FFmpeg $FFMPEG (ffmpeg, LGPL-2.1-or-later), used by the Video Downloader plugin of SFW Browser. Built for macOS" \
  "(arm64 and x86_64, macOS 13 or later) from the unmodified release source, with no GPL or non-free parts:" \
  "https://ffmpeg.org/releases/ffmpeg-$FFMPEG.tar.xz (SHA-256 $FFMPEG_SHA), also at $MIRROR/ffmpeg-$FFMPEG.tar.xz" \
  "configure --target-os=darwin --arch=<arch> --extra-cflags=-mmacosx-version-min=13.0 --extra-ldflags=-mmacosx-version-min=13.0 $FLAGS" \
  "The build script: scripts/video-helpers.sh in https://github.com/$REPO. Source code: https://ffmpeg.org/download.html" > "$d/ffmpeg-SOURCE.txt"
pack "ffmpeg-$FFMPEG-mac-universal.tar.gz" "$d" ffmpeg ffmpeg-LICENSE.txt ffmpeg-SOURCE.txt
# Windows and Linux x64: the LGPL builds of BtbN/FFmpeg-Builds (GitHub Actions) of the 9.1 release branch,
# LGPL-3.0-or-later (they configure with --enable-version3); their build scripts at that tag name every library linked in.
BT=autobuild-2026-12-17-12-44 BN=ffmpeg-n9.1-54-gc04ebf51dc
for t in win-x64:win64:zip:.exe:db6c8dfb9bf65eb162e11645492031ac3554dbaac10c38ada1af25ab74ae7182 \
         linux-x64:linux64:tar.xz::69a796a3c5e3e81c911032582e0d5ea0fa884128f6c5df800f1541abe25f86ed; do
  IFS=: read -r os bos ext exe sum <<EOF
$t
EOF
  a="$BN-$bos-lgpl-$FFMPEG.$ext" u="https://github.com/BtbN/FFmpeg-Builds/releases/download/$BT/$BN-$bos-lgpl-$FFMPEG.$ext"
  get "$u" "$sum"
  d="$W/ff-$os" && mkdir -p "$d" && tar xf "$DL/$a" -C "$W" "$BN-$bos-lgpl-$FFMPEG/bin/ffmpeg$exe" "$BN-$bos-lgpl-$FFMPEG/LICENSE.txt"
  mv "$W/$BN-$bos-lgpl-$FFMPEG/bin/ffmpeg$exe" "$d/" && mv "$W/$BN-$bos-lgpl-$FFMPEG/LICENSE.txt" "$d/ffmpeg-LICENSE.txt"
  chmod 755 "$d/ffmpeg$exe"
  printf '%s\n' "FFmpeg $FFMPEG (ffmpeg, LGPL-3.0-or-later, no GPL or non-free parts), used by the Video Downloader plugin of SFW Browser." \
    "This copy is ffmpeg$exe from the LGPL build of BtbN/FFmpeg-Builds, unchanged: $u (SHA-256 $sum)" \
    "FFmpeg source: https://github.com/FFmpeg/FFmpeg/tree/${BN##*-g} (release branch $FFMPEG), https://ffmpeg.org/download.html" \
    "Build scripts, naming each library linked in and its version: https://github.com/BtbN/FFmpeg-Builds/tree/$BT" > "$d/ffmpeg-SOURCE.txt"
  pack "ffmpeg-$FFMPEG-$os.tar.gz" "$d" "ffmpeg$exe" ffmpeg-LICENSE.txt ffmpeg-SOURCE.txt
done

(cd "$OUT" && shasum -a 256 $FILES > SHA256SUMS)
for f in $FILES; do printf '%s %s %s\n' "$(stat -f %z "$OUT/$f")" "$(shasum -a 256 "$OUT/$f" | cut -d' ' -f1)" "$f"; done
echo "in $OUT: pin these in desktop/lib.js and videodownloader.swift (VIDEO_HELPERS), then: $0 upload"
