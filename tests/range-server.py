# Local test server for the Fast Downloads test: files with Range support, optionally throttled, and a CONNECT proxy
# on the same port that sends the made-up host dl.test to this machine; it also takes plain HTTP proxy requests
# ("GET http://dl.test:<port>/f/..."), logged as PROXY. Logs every request to <root>/server.log.
# argv: root folder (files in <root>/www), port file. GET /f/<name>?rate=<bytes per second per connection>
#   &need=cookie (403 without the cookie session=yes)  &attach (Content-Disposition). GET /s<rate>/<name>: the same as
#   /f/<name>?rate=<rate>, for clients that can't add a query.
import http.server, socketserver, os, sys, time, socket, select, re, mimetypes
root, portfile = sys.argv[1], sys.argv[2]
log = open(os.path.join(root, "server.log"), "a", buffering=1)

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def do_CONNECT(self):
        log.write(f"CONNECT {self.path}\n")
        host, port = self.path.rsplit(":", 1)
        up = socket.create_connection(("127.0.0.1" if host == "dl.test" else host, int(port)))
        self.send_response(200); self.end_headers()
        conns = [self.connection, up]
        while True:
            r, _, _ = select.select(conns, [], [], 30)
            if not r: return
            for s in r:
                d = s.recv(65536)
                if not d: return
                (up if s is self.connection else self.connection).sendall(d)
    def do_HEAD(self): self.serve(False)
    def do_GET(self): self.serve(True)
    def serve(self, body):
        if self.path.startswith("http://"):
            log.write(f"PROXY {self.command} {self.path}\n")
            self.path = "/" + self.path.split("/", 3)[3]
        path, _, q = self.path.partition("?")
        slow = re.match(r"/s(\d+)/", path)
        if slow: path, q = "/f/" + path[slow.end():], f"{q}&rate={slow.group(1)}"
        h = self.headers
        who = "aria2" if h.get("Want-Digest") else "other"
        log.write(f"{self.command} {path} {who} range={h.get('Range')} cookie={h.get('Cookie')} referer={h.get('Referer')} ua={h.get('User-Agent')}\n")
        f = os.path.join(root, "www", os.path.basename(path))
        if not path.startswith("/f/") or not os.path.isfile(f):
            self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
        if "need=cookie" in q and "session=yes" not in (h.get("Cookie") or ""):
            self.send_response(403); self.send_header("Content-Length", "0"); self.end_headers(); return
        if path.endswith(".txt"):   # a player's playlist: refused, with a 200, to anything asking for a page
            page = "text/html" in (h.get("Accept") or "")
            data = b"security error" if page else open(f, "rb").read()
            self.send_response(200); self.send_header("Content-Type", "text/html" if page else "application/x-mpegURL")
            self.send_header("Content-Length", str(len(data))); self.end_headers()
            if body: self.wfile.write(data)
            return
        rate = int(re.search(r"rate=(\d+)", q).group(1)) if "rate=" in q else 0
        size = os.path.getsize(f); start, end = 0, size - 1
        m = re.match(r"bytes=(\d*)-(\d*)", h.get("Range") or "")
        if m:
            start = int(m.group(1) or 0); end = min(size - 1, int(m.group(2))) if m.group(2) else size - 1
            self.send_response(206); self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else: self.send_response(200)
        self.send_header("Accept-Ranges", "bytes"); self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Content-Type", mimetypes.guess_type(f)[0] or "application/octet-stream")
        if "attach" in q: self.send_header("Content-Disposition", f'attachment; filename="{os.path.basename(path)}"')
        self.end_headers()
        if not body: return
        sent = 0
        with open(f, "rb") as fh:
            fh.seek(start); left = end - start + 1
            while left > 0:
                chunk = fh.read(min(left, 16384 if rate else 1 << 20))
                try: self.wfile.write(chunk)
                except Exception: break
                left -= len(chunk); sent += len(chunk)
                if rate: time.sleep(len(chunk) / rate)
        log.write(f"SENT {path} {sent}\n")

class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    def handle_error(self, *a): pass   # clients hanging up mid-transfer (pause, cancel, restart) are expected
s = S(("127.0.0.1", 0), H)
open(portfile, "w").write(str(s.server_port))
s.serve_forever()
