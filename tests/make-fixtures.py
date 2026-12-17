# Builds fake Chrome, Firefox and Safari profiles under the folder given, for import-test.swift.
import sys, os, json, sqlite3, hashlib, subprocess, struct, plistlib
home = sys.argv[1]
sup = os.path.join(home, "Library/Application Support")
FUTURE_UNIX = 4102444800            # 2100-01-01
def chrome_time(unix): return int((unix + 11644473600) * 1e6)

key = hashlib.pbkdf2_hmac("sha1", b"testpass", b"saltysalt", 1003, 16)
def enc(plain):
    out = subprocess.run(["openssl", "enc", "-aes-128-cbc", "-K", key.hex(), "-iv", "20" * 16],
                         input=plain, capture_output=True, check=True).stdout
    return b"v10" + out

# Chrome, two profiles
root = os.path.join(sup, "Google/Chrome")
for d, name in [("Default", "Personal"), ("Profile 1", "Work")]:
    os.makedirs(os.path.join(root, d, "Network"), exist_ok=True)
json.dump({"profile": {"info_cache": {"Default": {"name": "Personal"}, "Profile 1": {"name": "Work"}}}},
          open(os.path.join(root, "Local State"), "w"))
p = os.path.join(root, "Default")
json.dump({"roots": {"bookmark_bar": {"type": "folder", "name": "Bookmarks bar", "children": [
    {"type": "url", "name": "Example", "url": "https://example.com/"},
    {"type": "folder", "name": "Video", "children": [{"type": "url", "name": "Tube", "url": "https://tube.test/"}]}]},
    "other": {"type": "folder", "name": "Other", "children": []}}}, open(os.path.join(p, "Bookmarks"), "w"))
db = sqlite3.connect(os.path.join(p, "History"))
db.execute("CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_time INTEGER, hidden INTEGER)")
db.execute("INSERT INTO urls VALUES (1, 'https://example.com/', 'Example', ?, 0)", (chrome_time(1700000000),))
db.execute("INSERT INTO urls VALUES (2, 'https://hidden.test/', 'Hidden', ?, 1)", (chrome_time(1700000000),))
db.commit(); db.close()
db = sqlite3.connect(os.path.join(p, "Network/Cookies"))
db.execute("CREATE TABLE meta (key TEXT, value TEXT)"); db.execute("INSERT INTO meta VALUES ('version', '24')")
db.execute("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)")
host = ".example.com"
db.execute("INSERT INTO cookies VALUES (?, 'sid', '', ?, '/', ?, 1, 1, 1)",
           (host, enc(hashlib.sha256(host.encode()).digest() + b"secret-session"), chrome_time(FUTURE_UNIX)))
db.execute("INSERT INTO cookies VALUES ('old.test', 'gone', 'x', X'', '/', ?, 0, 0, -1)", (chrome_time(1000000000),))
db.commit(); db.close()
db = sqlite3.connect(os.path.join(p, "Login Data"))
db.execute("CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER)")
db.execute("INSERT INTO logins VALUES ('https://example.com/login', 'alice', ?, 0)", (enc(b"pa,ss\"word"),))
db.execute("INSERT INTO logins VALUES ('https://never.test/', '', X'', 1)")
db.commit(); db.close()
json.dump({"roots": {}}, open(os.path.join(root, "Profile 1", "Bookmarks"), "w"))

# Zen (Firefox engine)
p = os.path.join(sup, "zen/Profiles/ab12cd.Default (release)")
os.makedirs(p, exist_ok=True)
db = sqlite3.connect(os.path.join(p, "places.sqlite"))
db.execute("CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_date INTEGER, hidden INTEGER)")
db.execute("CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, title TEXT)")
db.execute("INSERT INTO moz_places VALUES (1, 'https://zen.test/', 'Zen page', 1700000000000000, 0)")
db.execute("INSERT INTO moz_bookmarks VALUES (1, 2, NULL, 0, 'toolbar')")
db.execute("INSERT INTO moz_bookmarks VALUES (2, 1, 1, 1, 'Zen bookmark')")
db.commit(); db.close()
db = sqlite3.connect(os.path.join(p, "cookies.sqlite"))
db.execute("CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)")
db.execute("INSERT INTO moz_cookies VALUES ('.zen.test', 'z', 'zv', '/', ?, 0, 0, 2)", (FUTURE_UNIX * 1000,))
db.commit(); db.close()

# Safari
s = os.path.join(home, "Library/Safari")
os.makedirs(s, exist_ok=True)
plistlib.dump({"Title": "", "WebBookmarkType": "WebBookmarkTypeList", "Children": [
    {"Title": "BookmarksBar", "WebBookmarkType": "WebBookmarkTypeList", "Children": [
        {"WebBookmarkType": "WebBookmarkTypeLeaf", "URLString": "https://apple.test/", "URIDictionary": {"title": "Apple"}}]}]},
    open(os.path.join(s, "Bookmarks.plist"), "wb"))
db = sqlite3.connect(os.path.join(s, "History.db"))
db.execute("CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT)")
db.execute("CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER, visit_time REAL, title TEXT)")
db.execute("INSERT INTO history_items VALUES (1, 'https://apple.test/')")
db.execute("INSERT INTO history_visits VALUES (1, 1, 700000000.0, 'Apple')")
db.commit(); db.close()

def cookie_record(domain, name, path, value, flags, expiry_unix):
    strings = b""
    offs = []
    base = 56
    for sv in (domain, name, path, value):
        offs.append(base + len(strings)); strings += sv.encode() + b"\0"
    exp = expiry_unix - 978307200
    rec = struct.pack("<iiii", 0, 0, flags, 0) + struct.pack("<iiii", *offs) + b"\0" * 8 + struct.pack("<dd", exp, 0) + strings
    return struct.pack("<i", len(rec)) + rec[4:]
recs = [cookie_record(".apple.test", "a", "/", "av", 5, FUTURE_UNIX), cookie_record("old.test", "o", "/", "ov", 0, 1000000000)]
hdr = 8 + 4 * len(recs) + 4
offsets, off = [], hdr
for r in recs: offsets.append(off); off += len(r)
page = b"\x00\x00\x01\x00" + struct.pack("<i", len(recs)) + b"".join(struct.pack("<i", o) for o in offsets) + b"\0\0\0\0" + b"".join(recs)
cdir = os.path.join(home, "Library/Containers/com.apple.Safari/Data/Library/Cookies")
os.makedirs(cdir, exist_ok=True)
open(os.path.join(cdir, "Cookies.binarycookies"), "wb").write(b"cook" + struct.pack(">i", 1) + struct.pack(">i", len(page)) + page + b"\0" * 8)
print("fixtures in", home)
