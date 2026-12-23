#!/bin/sh
# Checks private tabs: the app itself, with tests/private-test.swift in place of its start, in a home folder of its own.
# No window shows; pages come from a local server.
set -e
cd "$(dirname "$0")"
T=$(cd "$(mktemp -d)" && pwd -P)
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null || true; rm -rf "$T"' EXIT
cat > "$T/server.py" <<'PY'
# /set?<who> sets a cookie; every page shows the cookies it was asked with.
import http.server, os, sys, urllib.parse
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        u = urllib.parse.urlparse(self.path); b = ("<!doctype html><title>Page</title><body>cookies: " + (self.headers.get("Cookie") or "none")).encode()
        self.send_response(200); self.send_header("Content-Type", "text/html")
        if u.path == "/set": self.send_header("Set-Cookie", f"who={u.query}; Path=/; Max-Age=9999")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(sys.argv[1] + ".new", "w").write(str(s.server_port)); os.rename(sys.argv[1] + ".new", sys.argv[1])
s.serve_forever()
PY
python3 "$T/server.py" "$T/port" & SERVER=$!
mkdir "$T/src" "$T/home" && cp ../*.swift "$T/src/"
sed '/^app.delegate = delegate$/,$d' ../main.swift > "$T/src/main.swift" && cat private-test.swift >> "$T/src/main.swift"
swiftc "$T"/src/*.swift -o "$T/private-test"
while [ ! -s "$T/port" ]; do sleep 0.1; done
CFFIXED_USER_HOME="$T/home" "$T/private-test" "$(basename "$T")/home" "http://127.0.0.1:$(cat "$T/port")"
