#!/bin/sh
# Checks automatic updates: a small app without windows updates itself from a local server. Nothing leaves this computer.
set -e
cd "$(dirname "$0")"
T=$(cd "$(mktemp -d)" && pwd -P)
LS=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null || true; pkill -f "$T" 2>/dev/null || true; $LS -u "$T/Apps/SFW Browser.app" 2>/dev/null || true; chmod -R u+w "$T"; rm -rf "$T"' EXIT
mkdir -p "$T/www" "$T/old" "$T/new" "$T/broken" "$T/Apps" "$T/support"
cat > "$T/server.py" <<'PY'
# <base>/latest/download/<file> and <base>/download/v<version>/<file>, as GitHub's releases answer.
import http.server, os, sys
T = sys.argv[1]
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        open(T + "/requests", "a").write(self.path + "\n")
        f = T + "/www/" + os.path.basename(self.path)
        if not os.path.isfile(f): self.send_response(404); self.end_headers(); return
        d = open(f, "rb").read()
        self.send_response(200); self.send_header("Content-Length", str(len(d))); self.end_headers(); self.wfile.write(d)
    def log_message(self, *a): pass
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(T + "/port.new", "w").write(str(s.server_port)); os.rename(T + "/port.new", T + "/port")
s.serve_forever()
PY
python3 "$T/server.py" "$T" & SERVER=$!
cp update-test.swift "$T/main.swift"
swiftc ../updates.swift ../plugins.swift ../fastdownloads.swift ../videodownloader.swift ../downloads.swift ../screenshare.swift ../shield.swift \
  ../adblock.swift ../filters.swift ../vpn.swift ../dns.swift ../brand.swift ../files.swift "$T/main.swift" -o "$T/update-test"
app() {   # app <folder> <version>
  A="$1/SFW Browser.app"; mkdir -p "$A/Contents/MacOS" "$A/Contents/Resources"; cp "$T/update-test" "$A/Contents/MacOS/SFWB"; echo "$2" > "$A/Contents/Resources/v"
  cat > "$A/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>app.sfwb.updatetest</string><key>CFBundleExecutable</key><string>SFWB</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleShortVersionString</key><string>$2</string><key>LSUIElement</key><true/><key>SFWBTest</key><string>$T</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>
PLIST
  codesign --force --sign - "$A" 2>/dev/null
}
app "$T/old" 1.0.0; app "$T/new" 1.0.1; app "$T/broken" 1.0.1
echo changed > "$T/broken/SFW Browser.app/Contents/Resources/v"
ditto -c -k --keepParent "$T/new/SFW Browser.app" "$T/www/good.zip"
ditto -c -k --keepParent "$T/broken/SFW Browser.app" "$T/www/broken.zip"
while [ ! -s "$T/port" ]; do sleep 0.1; done
# The test runs as the bundle id its updates must have.
app "$T/driver" 1.0.0 && /usr/libexec/PlistBuddy -c "Delete :SFWBTest" "$T/driver/SFW Browser.app/Contents/Info.plist" && codesign --force --sign - "$T/driver/SFW Browser.app" 2>/dev/null
"$T/driver/SFW Browser.app/Contents/MacOS/SFWB" "$T"
