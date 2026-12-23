#!/bin/sh
# Checks Video Downloader offline: a local server (range-server.py) stands in for the internet (the GitHub release of
# the helpers, the video sites) and for the VPN's proxy. It serves the helper archives scripts/video-helpers.sh made
# (build/helpers-video-1/), which the test downloads as the app does, and test media made with their ffmpeg
# (make-video.sh). Headless: no window shows, nothing takes the focus.
set -e
cd "$(dirname "$0")"
A=$(cd ../build/helpers-video-1 2>/dev/null && pwd) && [ -f "$A/ffmpeg-9.1-mac-universal.tar.gz" ] \
  || { echo "the helper archives aren't there: run scripts/video-helpers.sh first"; exit 1; }
T=$(mktemp -d)
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null || true; pkill -f "$T" 2>/dev/null || true; rm -rf "$T"' EXIT
mkdir "$T/tools" && tar xzf "$A/ffmpeg-9.1-mac-universal.tar.gz" -C "$T/tools" ffmpeg
sh make-video.sh "$T/tools/ffmpeg" "$T/media"
W="$T/www" && mkdir -p "$W"
# The macOS archives, as the release serves them, and a copy of ffmpeg's changed on the way (one byte, same size).
ln -s "$A/yt-dlp-2026.12.12-mac.tar.gz" "$A/ffmpeg-9.1-mac-universal.tar.gz" "$W/"
cp "$A/ffmpeg-9.1-mac-universal.tar.gz" "$W/bad-ffmpeg.tar.gz" && printf x | dd of="$W/bad-ffmpeg.tar.gz" bs=1 seek=1000000 conv=notrunc 2>/dev/null
cp "$T/media/test.mp4" "$T/media/hls/"* "$W/" && cp "$T/media/drm/index.m3u8" "$W/drm.m3u8"
# A slow copy of the stream (each segment at 30 kB/s), to pause and cancel.
for r in 360 180; do sed 's/\.ts$/.ts?rate=30000/' "$W/$r.m3u8" > "$W/slow$r.m3u8"; done
sed -e 's/^360.m3u8/slow360.m3u8/' -e 's/^180.m3u8/slow180.m3u8/' "$W/master.m3u8" > "$W/slowmaster.m3u8"
V='muted autoplay loop playsinline style="position:absolute;left:20px;top:60px;width:640px;height:360px"'
echo "<!doctype html><title>Plain</title><video id=v src=/f/test.mp4 $V></video>" > "$W/plain.html"
echo "<!doctype html><title>HLS test</title><video id=v $V><source src=/f/master.m3u8 type=application/x-mpegURL><source src=/f/test.mp4 type=video/mp4></video>" > "$W/hls.html"
echo "<!doctype html><title>Slow</title><video id=v $V><source src=/f/test.mp4 type=video/mp4><source src=/f/slowmaster.m3u8 type=application/x-mpegURL></video>" > "$W/slow.html"
echo "<!doctype html><title>Protected</title><video id=v src=/f/test.mp4 $V></video><script>v.addEventListener('playing', () => v.dispatchEvent(new Event('encrypted')), { once: true })</script>" > "$W/eme.html"
# A page whose HTML names no video, and its player's playlist, a .txt that range-server.py refuses to page visits.
cp "$W/master.m3u8" "$W/player.txt"
echo "<!doctype html><title>Show: 11/12</title><p>Player</p>" > "$W/player.html"
echo "<!doctype html><meta http-equiv=Content-Security-Policy content=\"default-src 'self'; media-src *; require-trusted-types-for 'script'\"><title>Strict</title><video src=/f/test.mp4 width=640 height=360 muted autoplay loop playsinline></video>" > "$W/csp.html"
echo "<!doctype html><title>DRM stream</title><video src=/f/drm.m3u8></video>" > "$W/drm.html"
python3 range-server.py "$T" "$T/port" & SERVER=$!
cp video-test.swift "$T/main.swift"
swiftc ../plugins.swift ../fastdownloads.swift ../videodownloader.swift ../downloads.swift ../screenshare.swift ../shield.swift ../adblock.swift \
  ../filters.swift ../vpn.swift ../dns.swift ../brand.swift ../files.swift "$T/main.swift" -o "$T/video-test"
while [ ! -s "$T/port" ]; do sleep 0.1; done
SFWB_VIDEOS="$T/Movies/SFW Browser" SFWB_PLUGINS="$PWD/../plugins" "$T/video-test" "$T" "$(cat "$T/port")"
