#!/bin/sh
# Checks Video+ player offline: a local server (range-server.py) stands in for the sites. Headless and silent: windows
# stay off the screen and the pages are muted. SHOTS=<folder> saves pictures of the test's own panel and buttons.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null || true; rm -rf "$T"' EXIT
W="$T/www" && mkdir -p "$W"
# A sound file plays in a video element too.
python3 - "$W" <<'P'
import math, struct, sys
def wav(name, seconds, gaps=False, rate=8000):   # 0.5 s of a tone and 1.5 s of nothing, or the tone alone
    cycle = bytes(128 + (int(40 * math.sin(i * .35)) if not gaps or i < rate / 2 else 0) for i in range(2 * rate))
    data = cycle * (seconds // 2)
    open(f"{sys.argv[1]}/{name}.wav", "wb").write(b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate, 1, 8) + b"data" + struct.pack("<I", len(data)) + data)
wav("long", 600); wav("other", 300); wav("gaps", 200, True, 44100);   # as web videos: at 8 kHz WebKit stumbles as soon as a page listens to a sound
wav("short", 20)
P
video() { echo "<video id=\"$1\" src=\"/f/$2.wav\" style=\"position:absolute;left:0;top:0;width:600px;height:330px;background:#123\" $3></video>"; }
page() { printf '<!doctype html><meta charset=utf-8><title>%s</title><body>%s' "$2" "$3" > "$W/$1.html"; }
page film "The film" "$(video v long)"
page auto "Opened after" "$(video v other autoplay)"
page clip "News" "<video id=ad src=/f/short.wav autoplay loop style='position:absolute;right:0;bottom:0;width:200px;height:110px'></video>$(video silent other 'autoplay muted')"
page episode2 "Episode 2" "second"
page intro "Show" "$(video v long)<button id=s style='position:absolute;left:400px;top:250px' onclick='v.currentTime=90;this.remove();window.n=(window.n||0)+1'>Skip Intro</button><button style='position:absolute;left:10px;top:400px' onclick='window.wrong=1'>Skip intro (below the video)</button>"
page gaps "Lecture" "$(video v gaps)"
python3 range-server.py "$T" "$T/port" & SERVER=$!
while [ ! -s "$T/port" ]; do sleep 0.1; done
page frame "Player inside" "<iframe src='http://localhost:$(cat "$T/port")/f/film.html' allow=autoplay style='border:0;position:absolute;left:0;top:0;width:640px;height:360px'></iframe><a href=/f/episode2.html style='position:absolute;top:400px;left:10px'>Sonraki Bölüm »</a>"
cp plus-test.swift "$T/main.swift"
swiftc ../plugins.swift ../videoplus.swift ../fastdownloads.swift ../videodownloader.swift ../downloads.swift ../screenshare.swift ../shield.swift ../adblock.swift ../filters.swift \
  ../systemsound.swift ../vpn.swift ../dns.swift ../brand.swift ../files.swift "$T/main.swift" -o "$T/plus-test"
SFWB_PLUGINS="$PWD/../plugins" "$T/plus-test" "$T" "$(cat "$T/port")"
