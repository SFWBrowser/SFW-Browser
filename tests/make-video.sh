#!/bin/sh
# Test media for the Video Downloader tests, made with the bundled ffmpeg: <out>/test.mp4 (4 s, 640x360, H.264 and AAC),
# an HLS stream with two renditions (<out>/hls/master.m3u8: 360p and 180p) and a fake protected HLS stream whose key is
# FairPlay's (<out>/drm/index.m3u8; yt-dlp reports it as DRM). Usage: make-video.sh <ffmpeg> <out>
set -e
FF=$1 OUT=$2
mkdir -p "$OUT/hls" "$OUT/drm"
# H.264: VideoToolbox on macOS, else whichever encoder this build has (the LGPL builds have no x264).
ENC=$("$FF" -hide_banner -encoders 2>/dev/null | awk '{print $2}' | grep -m1 -x -e h264_videotoolbox -e libopenh264 -e libx264)
q() { "$FF" -hide_banner -loglevel error -y "$@"; }
for r in 640x360:360 320x180:180; do
  q -f lavfi -i "testsrc2=size=${r%%:*}:rate=25" -f lavfi -i "sine=frequency=440:sample_rate=44100" -t 4 \
    -c:v "${ENC:-mpeg4}" -b:v 600k -g 25 -pix_fmt yuv420p -c:a aac -b:a 64k -movflags +faststart "$OUT/v${r#*:}.mp4"
  q -i "$OUT/v${r#*:}.mp4" -c copy -f hls -hls_time 1 -hls_playlist_type vod -hls_segment_filename "$OUT/hls/${r#*:}_%d.ts" "$OUT/hls/${r#*:}.m3u8"
done
mv "$OUT/v360.mp4" "$OUT/test.mp4" && rm "$OUT/v180.mp4"
cat > "$OUT/hls/master.m3u8" <<M3U
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=700000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"
360.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180,CODECS="avc1.64000d,mp4a.40.2"
180.m3u8
M3U
cat > "$OUT/drm/index.m3u8" <<M3U
#EXTM3U
#EXT-X-VERSION:5
#EXT-X-TARGETDURATION:1
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://test-key",KEYFORMAT="com.apple.streamingkeydelivery",KEYFORMATVERSIONS="1"
#EXTINF:1.0,
../hls/180_0.ts
#EXT-X-ENDLIST
M3U
