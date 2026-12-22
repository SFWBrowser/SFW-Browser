#!/bin/sh
# Checks Report a Problem: the GitHub issue address, the JSON it sends, and sending to a local stub of the report service.
set -e
cd "$(dirname "$0")"
T=$(mktemp -d)
trap 'kill $STUB 2>/dev/null; wait $STUB 2>/dev/null || true; rm -rf "$T"' EXIT
cat > "$T/stub.py" <<'PY'
# /ok answers 200 when the request is JSON with a message, /mail 503 and /busy 429, as the real service does.
import http.server, json, sys
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try: good = self.headers.get("Content-Type") == "application/json" and len(json.loads(body)["message"]) >= 10
        except Exception: good = False
        status, reply = {"/ok": (200, {"ok": True}) if good else (400, {"ok": False, "error": "invalid"}),
                         "/mail": (503, {"ok": False, "error": "mail-not-configured"}),
                         "/busy": (429, {"ok": False, "error": "rate-limited"}),
                         "/full": (429, {"ok": False, "error": "busy"})}.get(self.path, (404, {"ok": False}))
        self.send_response(status); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps(reply).encode())
    def log_message(self, *a): pass
s = http.server.HTTPServer(("127.0.0.1", 0), H)
open(sys.argv[1], "w").write(str(s.server_port))
s.serve_forever()
PY
python3 "$T/stub.py" "$T/port" & STUB=$!
cp report-test.swift "$T/main.swift"
swiftc ../brand.swift ../report.swift ../vpn.swift ../dns.swift ../files.swift "$T/main.swift" -o "$T/report-test"
while [ ! -s "$T/port" ]; do sleep 0.1; done
"$T/report-test" "http://127.0.0.1:$(cat "$T/port")"
