// Reads bookmarks, history, cookies and passwords from other browsers installed on this Mac.
// Pure reading: nothing here touches the SFW Browser's own stores (see main.swift for that).
import Foundation
import SQLite3
import CommonCrypto
import Security

struct ImportedBookmark { var title: String; var url: String; var folder: String }
struct ImportedVisit { var url: String; var title: String; var date: Date }
struct ImportedLogin: Equatable { var url: String; var username: String; var password: String }

struct ImportData {
    var bookmarks: [ImportedBookmark] = []
    var history: [ImportedVisit] = []
    var cookies: [HTTPCookie] = []
    var logins: [ImportedLogin] = []
    var problems: [String] = []
}

enum DataKind: String, CaseIterable {
    case bookmarks = "Bookmarks", history = "History", cookies = "Cookies (stay signed in)", passwords = "Passwords"
}

enum Engine { case chromium(keychainService: String), firefox, safari }

struct BrowserSource {
    var name: String
    var engine: Engine
    var profile: URL
    var bundleID: String
    var home: URL

    /// Why a kind can't be read from this browser, or nil when it can.
    func unsupported(_ k: DataKind) -> String? {
        switch engine {
        case .chromium: return nil
        case .firefox:
            return k == .passwords ? "Export them from \(name) (Passwords › ⋯ › Export Passwords) and import the CSV file." : nil
        case .safari:
            if k == .passwords { return "Export them from Safari (File › Export › Passwords) and import the CSV file." }
            return BrowserSource.canRead(profile.appendingPathComponent("Bookmarks.plist")) ? nil
                : "Safari's data needs Full Disk Access: System Settings › Privacy & Security › Full Disk Access › add SFW Browser."
        }
    }

    static func canRead(_ u: URL) -> Bool { (try? FileHandle(forReadingFrom: u))?.closeFile() != nil }

    // MARK: discovery

    static let chromiumBrowsers: [(name: String, dir: String, service: String, bundle: String)] = [
        ("Chrome", "Google/Chrome", "Chrome Safe Storage", "com.google.Chrome"),
        ("Edge", "Microsoft Edge", "Microsoft Edge Safe Storage", "com.microsoft.edgemac"),
        ("Brave", "BraveSoftware/Brave-Browser", "Brave Safe Storage", "com.brave.Browser"),
        ("Opera", "com.operasoftware.Opera", "Opera Safe Storage", "com.operasoftware.Opera"),
        ("Opera GX", "com.operasoftware.OperaGX", "Opera Safe Storage", "com.operasoftware.OperaGX"),
        ("Vivaldi", "Vivaldi", "Vivaldi Safe Storage", "com.vivaldi.Vivaldi"),
        ("Arc", "Arc/User Data", "Arc Safe Storage", "company.thebrowser.Browser"),
        ("Chromium", "Chromium", "Chromium Safe Storage", "org.chromium.Chromium"),
    ]
    static let firefoxBrowsers: [(name: String, dir: String, bundle: String)] = [
        ("Firefox", "Firefox", "org.mozilla.firefox"),
        ("Zen", "zen", "app.zen-browser.zen"),
        ("LibreWolf", "librewolf", "io.gitlab.librewolf-community"),
        ("Waterfox", "Waterfox", "net.waterfox.waterfox"),
        ("Floorp", "Floorp", "one.ablaze.floorp"),
    ]

    static func discover(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> [BrowserSource] {
        let fm = FileManager.default
        let support = home.appendingPathComponent("Library/Application Support")
        var out: [BrowserSource] = []
        for b in chromiumBrowsers {
            let root = support.appendingPathComponent(b.dir)
            guard fm.fileExists(atPath: root.path) else { continue }
            // Profile folders and their names, from "Local State"; Opera keeps its only profile in the root.
            var profiles: [(dir: String, name: String)] = []
            if let d = try? Data(contentsOf: root.appendingPathComponent("Local State")),
               let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
               let cache = (j["profile"] as? [String: Any])?["info_cache"] as? [String: Any] {
                for (dir, info) in cache { profiles.append((dir, (info as? [String: Any])?["name"] as? String ?? dir)) }
            }
            if fm.fileExists(atPath: root.appendingPathComponent("History").path) || fm.fileExists(atPath: root.appendingPathComponent("Bookmarks").path) {
                profiles.append(("", ""))
            }
            profiles = profiles.filter { p in
                let u = root.appendingPathComponent(p.dir)
                return ["History", "Bookmarks"].contains { fm.fileExists(atPath: u.appendingPathComponent($0).path) }
            }.sorted { $0.dir.localizedStandardCompare($1.dir) == .orderedAscending }
            for p in profiles {
                out.append(BrowserSource(name: profiles.count > 1 && !p.name.isEmpty ? "\(b.name) (\(p.name))" : b.name,
                                         engine: .chromium(keychainService: b.service),
                                         profile: root.appendingPathComponent(p.dir), bundleID: b.bundle, home: home))
            }
        }
        for b in firefoxBrowsers {
            let dir = support.appendingPathComponent(b.dir).appendingPathComponent("Profiles")
            let profiles = ((try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [])
                .filter { fm.fileExists(atPath: $0.appendingPathComponent("places.sqlite").path) }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
            for p in profiles {
                let short = p.lastPathComponent.split(separator: ".", maxSplits: 1).last.map(String.init) ?? p.lastPathComponent
                out.append(BrowserSource(name: profiles.count > 1 ? "\(b.name) (\(short))" : b.name, engine: .firefox,
                                         profile: p, bundleID: b.bundle, home: home))
            }
        }
        let safari = home.appendingPathComponent("Library/Safari")
        if fm.fileExists(atPath: safari.path) {
            out.append(BrowserSource(name: "Safari", engine: .safari, profile: safari, bundleID: "com.apple.Safari", home: home))
        }
        return out
    }

    // MARK: reading

    /// Reads the chosen kinds. `chromiumPassword` replaces the Keychain lookup (for tests).
    /// `progress` gets a line to show and the share done, 0 to 1.
    func read(_ kinds: Set<DataKind>, chromiumPassword: Data? = nil, progress: (String, Double) -> Void = { _, _ in }) -> ImportData {
        var r = ImportData()
        var done = 0
        func attempt(_ what: String, _ body: () throws -> Void) {
            if what == "Keychain" { progress("Waiting for Keychain permission…", Double(done) / Double(kinds.count)) }
            else { progress("Reading \(what.lowercased()) from \(name)…", Double(done) / Double(kinds.count)); done += 1 }
            do { try body() } catch { r.problems.append("\(what): \(error.localizedDescription)") }
        }
        switch engine {
        case .chromium(let service):
            if kinds.contains(.bookmarks) { attempt("Bookmarks") { r.bookmarks = try chromiumBookmarks() } }
            if kinds.contains(.history) { attempt("History") { r.history = try chromiumHistory() } }
            if kinds.contains(.cookies) || kinds.contains(.passwords) {
                attempt("Keychain") {
                    let key = try chromiumKey(password: chromiumPassword ?? keychainPassword(service: service))
                    if kinds.contains(.cookies) { attempt("Cookies") { r.cookies = try chromiumCookies(key: key) } }
                    if kinds.contains(.passwords) { attempt("Passwords") { r.logins = try chromiumLogins(key: key) } }
                }
            }
        case .firefox:
            if kinds.contains(.bookmarks) { attempt("Bookmarks") { r.bookmarks = try firefoxBookmarks() } }
            if kinds.contains(.history) { attempt("History") { r.history = try firefoxHistory() } }
            if kinds.contains(.cookies) { attempt("Cookies") { r.cookies = try firefoxCookies() } }
        case .safari:
            if kinds.contains(.bookmarks) { attempt("Bookmarks") { r.bookmarks = try safariBookmarks() } }
            if kinds.contains(.history) { attempt("History") { r.history = try safariHistory() } }
            if kinds.contains(.cookies) { attempt("Cookies") { r.cookies = try safariCookies() } }
        }
        progress("Read from \(name)", 1)
        return r
    }

    // MARK: Chromium

    func chromiumBookmarks() throws -> [ImportedBookmark] {
        let d = try Data(contentsOf: profile.appendingPathComponent("Bookmarks"))
        guard let roots = (try JSONSerialization.jsonObject(with: d) as? [String: Any])?["roots"] as? [String: Any] else { return [] }
        var out: [ImportedBookmark] = []
        func walk(_ node: [String: Any], _ folder: String) {
            if node["type"] as? String == "url", let u = node["url"] as? String {
                out.append(ImportedBookmark(title: node["name"] as? String ?? u, url: u, folder: folder))
            }
            let name = node["name"] as? String ?? ""
            for c in node["children"] as? [[String: Any]] ?? [] { walk(c, folder.isEmpty ? name : "\(folder)/\(name)") }
        }
        for key in ["bookmark_bar", "other", "synced"] { if let n = roots[key] as? [String: Any] { walk(n, "") } }
        return out
    }

    func chromiumHistory() throws -> [ImportedVisit] {
        var out: [ImportedVisit] = []
        try SQLite.query(profile.appendingPathComponent("History"),
                         "SELECT url, title, last_visit_time FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT 5000") { r in
            out.append(ImportedVisit(url: r.text(0), title: r.text(1), date: Date(timeIntervalSince1970: Double(r.int(2)) / 1e6 - 11_644_473_600)))
        }
        return out
    }

    func chromiumKey(password: Data) throws -> Data {
        var key = Data(count: kCCKeySizeAES128)
        let salt = Data("saltysalt".utf8)
        let status = key.withUnsafeMutableBytes { k in
            password.withUnsafeBytes { p in
                salt.withUnsafeBytes { s in
                    CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), p.baseAddress?.assumingMemoryBound(to: Int8.self), password.count,
                                         s.baseAddress?.assumingMemoryBound(to: UInt8.self), salt.count,
                                         CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA1), 1003,
                                         k.baseAddress?.assumingMemoryBound(to: UInt8.self), kCCKeySizeAES128)
                }
            }
        }
        guard status == kCCSuccess else { throw ImportError("could not derive the key") }
        return key
    }

    /// The browser's "Safe Storage" password. macOS asks the user to allow this.
    func keychainPassword(service: String) throws -> Data {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        let s = SecItemCopyMatching(q as CFDictionary, &out)
        guard s == errSecSuccess, let d = out as? Data else {
            throw ImportError(s == errSecUserCanceled || s == errSecAuthFailed ? "access to \(service) was not allowed"
                              : "\(service) was not found in the Keychain")
        }
        return d
    }

    /// Chromium on macOS: "v10" + AES-128-CBC with an IV of 16 spaces.
    static func decrypt(_ blob: Data, key: Data) -> Data? {
        guard blob.count > 3, blob.prefix(3) == Data("v10".utf8) else { return blob }
        let body = Data(blob.dropFirst(3))
        let iv = Data(repeating: 0x20, count: 16)
        var out = Data(count: body.count + kCCBlockSizeAES128)
        var n = 0
        let outCount = out.count
        let s = out.withUnsafeMutableBytes { o in
            body.withUnsafeBytes { b in key.withUnsafeBytes { k in iv.withUnsafeBytes { v in
                CCCrypt(CCOperation(kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                        k.baseAddress, key.count, v.baseAddress, b.baseAddress, body.count, o.baseAddress, outCount, &n)
            } } }
        }
        guard s == kCCSuccess else { return nil }
        return out.prefix(n)
    }

    func chromiumCookies(key: Data) throws -> [HTTPCookie] {
        let fm = FileManager.default
        let db = [profile.appendingPathComponent("Network/Cookies"), profile.appendingPathComponent("Cookies")]
            .first { fm.fileExists(atPath: $0.path) }
        guard let db else { return [] }
        // From database version 24 the plaintext starts with the SHA-256 of the cookie's domain.
        var version = 0
        try SQLite.query(db, "SELECT value FROM meta WHERE key = 'version'") { r in version = Int(r.text(0)) ?? 0 }
        var out: [HTTPCookie] = []
        let now = Date()
        try SQLite.query(db, "SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies") { r in
            var value = r.text(2)
            let enc = r.blob(3)
            if !enc.isEmpty {
                guard var plain = BrowserSource.decrypt(enc, key: key) else { return }
                if version >= 24 && plain.count >= 32 { plain = plain.dropFirst(32) }
                value = String(decoding: plain, as: UTF8.self)
            }
            let exp = r.int(5)
            let expires = exp == 0 ? nil : Date(timeIntervalSince1970: Double(exp) / 1e6 - 11_644_473_600)
            if let expires, expires < now { return }
            if let c = makeCookie(domain: r.text(0), name: r.text(1), value: value, path: r.text(4), expires: expires,
                                  secure: r.int(6) != 0, httpOnly: r.int(7) != 0, sameSite: Int(r.int(8))) { out.append(c) }
        }
        return out
    }

    func chromiumLogins(key: Data) throws -> [ImportedLogin] {
        var out: [ImportedLogin] = []
        try SQLite.query(profile.appendingPathComponent("Login Data"),
                         "SELECT origin_url, username_value, password_value FROM logins WHERE blacklisted_by_user = 0") { r in
            guard let p = BrowserSource.decrypt(r.blob(2), key: key) else { return }
            let pw = String(decoding: p, as: UTF8.self)
            if !pw.isEmpty { out.append(ImportedLogin(url: r.text(0), username: r.text(1), password: pw)) }
        }
        return out
    }

    // MARK: Firefox, Zen and friends

    func firefoxHistory() throws -> [ImportedVisit] {
        var out: [ImportedVisit] = []
        try SQLite.query(profile.appendingPathComponent("places.sqlite"),
                         "SELECT url, IFNULL(title, ''), last_visit_date FROM moz_places WHERE last_visit_date IS NOT NULL AND hidden = 0 ORDER BY last_visit_date DESC LIMIT 5000") { r in
            out.append(ImportedVisit(url: r.text(0), title: r.text(1), date: Date(timeIntervalSince1970: Double(r.int(2)) / 1e6)))
        }
        return out
    }

    func firefoxBookmarks() throws -> [ImportedBookmark] {
        var out: [ImportedBookmark] = []
        try SQLite.query(profile.appendingPathComponent("places.sqlite"), """
            SELECT IFNULL(b.title, ''), p.url, IFNULL(f.title, '') FROM moz_bookmarks b JOIN moz_places p ON b.fk = p.id
            LEFT JOIN moz_bookmarks f ON b.parent = f.id WHERE b.type = 1 AND p.url LIKE 'http%' ORDER BY b.id
            """) { r in
            out.append(ImportedBookmark(title: r.text(0).isEmpty ? r.text(1) : r.text(0), url: r.text(1), folder: r.text(2)))
        }
        return out
    }

    func firefoxCookies() throws -> [HTTPCookie] {
        var out: [HTTPCookie] = []
        let now = Date()
        try SQLite.query(profile.appendingPathComponent("cookies.sqlite"),
                         "SELECT host, name, value, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies") { r in
            let e = Double(r.int(4))
            let expires = Date(timeIntervalSince1970: e > 1e11 ? e / 1000 : e)   // newer Firefox stores milliseconds
            if expires < now { return }
            // Firefox: 0 None, 1 Lax, 2 Strict; mapped to Chromium's numbering for makeCookie.
            if let c = makeCookie(domain: r.text(0), name: r.text(1), value: r.text(2), path: r.text(3), expires: expires,
                                  secure: r.int(5) != 0, httpOnly: r.int(6) != 0, sameSite: Int(r.int(7))) { out.append(c) }
        }
        return out
    }

    // MARK: Safari

    func safariHistory() throws -> [ImportedVisit] {
        var out: [ImportedVisit] = []
        try SQLite.query(profile.appendingPathComponent("History.db"), """
            SELECT i.url, IFNULL(v.title, ''), MAX(v.visit_time) FROM history_items i JOIN history_visits v ON v.history_item = i.id
            GROUP BY i.id ORDER BY 3 DESC LIMIT 5000
            """) { r in
            out.append(ImportedVisit(url: r.text(0), title: r.text(1), date: Date(timeIntervalSinceReferenceDate: r.double(2))))
        }
        return out
    }

    func safariBookmarks() throws -> [ImportedBookmark] {
        let d = try Data(contentsOf: profile.appendingPathComponent("Bookmarks.plist"))
        guard let root = try PropertyListSerialization.propertyList(from: d, format: nil) as? [String: Any] else { return [] }
        var out: [ImportedBookmark] = []
        func walk(_ n: [String: Any], _ folder: String) {
            if n["WebBookmarkType"] as? String == "WebBookmarkTypeLeaf", let u = n["URLString"] as? String {
                let title = (n["URIDictionary"] as? [String: Any])?["title"] as? String ?? u
                out.append(ImportedBookmark(title: title, url: u, folder: folder))
            }
            var name = n["Title"] as? String ?? ""
            if name == "BookmarksBar" { name = "Favorites" } else if name == "BookmarksMenu" { name = "" }
            else if name == "com.apple.ReadingList" { name = "Reading List" }
            for c in n["Children"] as? [[String: Any]] ?? [] { walk(c, [folder, name].filter { !$0.isEmpty }.joined(separator: "/")) }
        }
        walk(root, "")
        return out
    }

    func safariCookies() throws -> [HTTPCookie] {
        let candidates = [home.appendingPathComponent("Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies"),
                          home.appendingPathComponent("Library/Cookies/Cookies.binarycookies")]
        guard let u = candidates.first(where: { FileManager.default.fileExists(atPath: $0.path) }) else { return [] }
        return try BrowserSource.parseBinaryCookies(Data(contentsOf: u))
    }

    /// Safari's Cookies.binarycookies: "cook", page count and sizes (big-endian), then pages of little-endian cookie records.
    static func parseBinaryCookies(_ d: Data) throws -> [HTTPCookie] {
        let b = [UInt8](d)
        func be32(_ i: Int) -> Int { i + 4 <= b.count ? Int(b[i]) << 24 | Int(b[i+1]) << 16 | Int(b[i+2]) << 8 | Int(b[i+3]) : 0 }
        func le32(_ i: Int) -> Int { i + 4 <= b.count ? Int(b[i]) | Int(b[i+1]) << 8 | Int(b[i+2]) << 16 | Int(b[i+3]) << 24 : 0 }
        func le64d(_ i: Int) -> Double {
            guard i + 8 <= b.count else { return 0 }
            var v: UInt64 = 0
            for k in 0..<8 { v |= UInt64(b[i + k]) << (8 * UInt64(k)) }
            return Double(bitPattern: v)
        }
        func cstr(_ i: Int, _ end: Int) -> String {
            guard i < end, i >= 0 else { return "" }
            var j = i
            while j < end && b[j] != 0 { j += 1 }
            return String(decoding: b[i..<j], as: UTF8.self)
        }
        guard b.count >= 8, b[0..<4] == [0x63, 0x6f, 0x6f, 0x6b] else { throw ImportError("not a Safari cookies file") }
        let pages = be32(4)
        var sizes: [Int] = []
        for p in 0..<pages { sizes.append(be32(8 + 4 * p)) }
        var page = 8 + 4 * pages
        var out: [HTTPCookie] = []
        let now = Date()
        for size in sizes {
            let n = le32(page + 4)
            for k in 0..<n {
                let c = page + le32(page + 8 + 4 * k)
                let len = le32(c), end = min(c + len, b.count), flags = le32(c + 8)
                let expires = Date(timeIntervalSinceReferenceDate: le64d(c + 40))
                guard expires > now else { continue }
                if let ck = makeCookie(domain: cstr(c + le32(c + 16), end), name: cstr(c + le32(c + 20), end),
                                       value: cstr(c + le32(c + 28), end), path: cstr(c + le32(c + 24), end), expires: expires,
                                       secure: flags & 1 != 0, httpOnly: flags & 4 != 0, sameSite: -1) { out.append(ck) }
            }
            page += size
        }
        return out
    }
}

/// sameSite uses Chromium's numbering: -1 unspecified, 0 None, 1 Lax, 2 Strict.
func makeCookie(domain: String, name: String, value: String, path: String, expires: Date?,
                secure: Bool, httpOnly: Bool, sameSite: Int) -> HTTPCookie? {
    guard !domain.isEmpty, !name.isEmpty else { return nil }
    var p: [HTTPCookiePropertyKey: Any] = [.domain: domain, .name: name, .value: value, .path: path.isEmpty ? "/" : path]
    if let expires { p[.expires] = expires }
    if secure { p[.secure] = "TRUE" }
    if httpOnly { p[HTTPCookiePropertyKey("HttpOnly")] = "TRUE" }
    if sameSite == 1 { p[.sameSitePolicy] = HTTPCookieStringPolicy.sameSiteLax.rawValue }
    if sameSite == 2 { p[.sameSitePolicy] = HTTPCookieStringPolicy.sameSiteStrict.rawValue }
    return HTTPCookie(properties: p)
}

struct ImportError: LocalizedError {
    let errorDescription: String?
    init(_ s: String) { errorDescription = s }
}

// MARK: SQLite

enum SQLite {
    struct Row {
        let s: OpaquePointer
        func text(_ i: Int32) -> String { sqlite3_column_text(s, i).map { String(cString: $0) } ?? "" }
        func int(_ i: Int32) -> Int64 { sqlite3_column_int64(s, i) }
        func double(_ i: Int32) -> Double { sqlite3_column_double(s, i) }
        func blob(_ i: Int32) -> Data {
            let n = Int(sqlite3_column_bytes(s, i))
            guard n > 0, let p = sqlite3_column_blob(s, i) else { return Data() }
            return Data(bytes: p, count: n)
        }
    }

    /// Runs a query on a copy of the database, so a browser that's open (and locks it) doesn't get in the way.
    static func query(_ db: URL, _ sql: String, _ row: (Row) -> Void) throws {
        let fm = FileManager.default
        guard fm.fileExists(atPath: db.path) else { throw ImportError("\(db.lastPathComponent) not found") }
        let tmp = fm.temporaryDirectory.appendingPathComponent("sfwb-import-\(UUID().uuidString)")
        try fm.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tmp) }
        let copy = tmp.appendingPathComponent("db")
        try fm.copyItem(at: db, to: copy)
        for ext in ["-wal", "-shm"] {
            let side = URL(fileURLWithPath: db.path + ext)
            if fm.fileExists(atPath: side.path) { try? fm.copyItem(at: side, to: URL(fileURLWithPath: copy.path + ext)) }
        }
        var h: OpaquePointer?
        guard sqlite3_open_v2(copy.path, &h, SQLITE_OPEN_READWRITE, nil) == SQLITE_OK, let h else { throw ImportError("can't open \(db.lastPathComponent)") }
        defer { sqlite3_close(h) }
        var st: OpaquePointer?
        guard sqlite3_prepare_v2(h, sql, -1, &st, nil) == SQLITE_OK, let st else {
            throw ImportError("\(db.lastPathComponent): \(String(cString: sqlite3_errmsg(h)))")
        }
        defer { sqlite3_finalize(st) }
        while sqlite3_step(st) == SQLITE_ROW { row(Row(s: st)) }
    }
}

// MARK: password CSV (Chrome, Safari, Firefox, Edge and 1Password exports all share the url/username/password columns)

enum PasswordCSV {
    static func parse(_ text: String) -> [ImportedLogin] {
        let rows = records(text)
        guard let header = rows.first?.map({ $0.lowercased().trimmingCharacters(in: .whitespaces) }) else { return [] }
        func col(_ names: [String]) -> Int? { names.lazy.compactMap { header.firstIndex(of: $0) }.first }
        guard let u = col(["url", "website", "login_uri", "origin"]), let n = col(["username", "login", "login_username", "user"]),
              let p = col(["password", "login_password"]) else { return [] }
        return rows.dropFirst().compactMap { r in
            guard r.count > max(u, n, p), !r[p].isEmpty else { return nil }
            return ImportedLogin(url: r[u], username: r[n], password: r[p])
        }
    }

    /// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks.
    static func records(_ text: String) -> [[String]] {
        var rows: [[String]] = [], row: [String] = [], field = "", quoted = false
        var it = Array(text.replacingOccurrences(of: "\r\n", with: "\n")).makeIterator()
        var pending: Character? = nil
        while let c = pending ?? it.next() {
            pending = nil
            if quoted {
                if c == "\"" {
                    if let nx = it.next() { if nx == "\"" { field.append("\"") } else { quoted = false; pending = nx } } else { quoted = false }
                } else { field.append(c) }
            } else if c == "\"" { quoted = true }
            else if c == "," { row.append(field); field = "" }
            else if c == "\n" { row.append(field); rows.append(row); row = []; field = "" }
            else { field.append(c) }
        }
        if !field.isEmpty || !row.isEmpty { row.append(field); rows.append(row) }
        return rows.filter { $0 != [""] }
    }

    static func write(_ logins: [ImportedLogin]) -> String {
        func q(_ s: String) -> String { s.contains(where: { ",\"\n\r".contains($0) }) ? "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : s }
        return "name,url,username,password\n" + logins.map { l in
            [URL(string: l.url)?.host ?? l.url, l.url, l.username, l.password].map(q).joined(separator: ",")
        }.joined(separator: "\n") + "\n"
    }
}
