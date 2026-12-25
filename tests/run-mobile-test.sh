#!/bin/sh
# Checks mobile sites: the app itself, with tests/mobile-test.swift in place of its start, in a home folder of its own.
# No window shows; pages come from a local server.
set -e
cd "$(dirname "$0")"
T=$(cd "$(mktemp -d)" && pwd -P)
trap 'kill $SERVER 2>/dev/null; wait $SERVER 2>/dev/null || true; rm -rf "$T"' EXIT
cat > "$T/server.py" <<'PY'
# Like many sites: a phone is sent to the m. address, a computer back from it. Every page says who asked.
import http.server, os, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        phone = "iPhone" in self.headers.get("User-Agent", "")
        to = {("/site", True): "/m/site", ("/m/site", False): "/site"}.get((self.path, phone))
        b = b"" if to else f"<!doctype html><title>Page</title><body>{self.path} {'phone' if phone else 'computer'}".encode()
        self.send_response(302 if to else 200)
        if to: self.send_header("Location", to)
        self.send_header("Content-Type", "text/html"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(sys.argv[1] + ".new", "w").write(str(s.server_port)); os.rename(sys.argv[1] + ".new", sys.argv[1])
s.serve_forever()
PY
python3 "$T/server.py" "$T/port" & SERVER=$!
mkdir "$T/src" "$T/home" && cp ../*.swift "$T/src/"
sed '/^app.delegate = delegate$/,$d' ../main.swift > "$T/src/main.swift" && cat mobile-test.swift >> "$T/src/main.swift"
swiftc "$T"/src/*.swift -o "$T/mobile-test"
while [ ! -s "$T/port" ]; do sleep 0.1; done
CFFIXED_USER_HOME="$T/home" "$T/mobile-test" "$(basename "$T")/home" "http://127.0.0.1:$(cat "$T/port")"
