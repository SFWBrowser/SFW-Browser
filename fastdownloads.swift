// Fast Downloads, the official plugin in plugins/fast-downloads: downloads go to a bundled aria2c over JSON-RPC on
// 127.0.0.1 (a random port and secret), split into parts and resumable, also across restarts (aria2's session file).
// aria2 takes the pages' route: it runs with the route's local HTTP proxy, or with a port that refuses everything while
// the VPN is chosen but down, and is restarted when the route changes. Torrents never run while the VPN is Tor.
import Cocoa
import WebKit

final class FastDownloads: PluginModule {
    static let shared = FastDownloads()
    static let id = "fast-downloads"
    static let binary = ProcessInfo.processInfo.environment["SFWB_ARIA2"].map(URL.init(fileURLWithPath:)) ?? Bundle.main.url(forAuxiliaryExecutable: "aria2c")
    static let heldStatus = "Waiting for the VPN to connect: downloads start when it's up."
    static let torStatus = "Torrents don't run while the VPN uses Tor."

    enum Route: Equatable { case held, direct, proxy(UInt16) }
    /// The pages' route, as aria2 can take it (it speaks HTTP proxies only): the secure-DNS proxy, else the tunnel's HTTP port.
    static var route: () -> Route = {
        if NetworkRoute.held { return .held }
        if DNSProxy.shared.port != 0 { return .proxy(DNSProxy.shared.port) }
        if VPN.shared.running { return VPN.shared.httpPort != 0 ? .proxy(VPN.shared.httpPort) : .held }
        return .direct
    }

    struct Item {
        var id: String, name: String, state: String, done: Int, total: Int, speed: Int, error: String, paths: [String], torrent: Bool
        var json: [String: Any] { ["id": id, "name": name, "state": state, "done": done, "total": total, "speed": speed, "error": error] }
    }
    private(set) var items: [Item] = []
    private(set) var status = ""
    private var process: Process?
    private var port: UInt16 = 0, secret = ""
    private(set) var launched: Route?
    private var ready = false
    private var queued: [() -> Void] = []
    private var pollTimer: Timer?
    private var order: [String: Int] = [:]
    private let session = supportDir.appendingPathComponent("aria2.session")
    private let http: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.connectionProxyDictionary = [:]   // straight to 127.0.0.1, whatever the system's proxy
        c.timeoutIntervalForRequest = 10
        return URLSession(configuration: c)
    }()

    init() {
        Plugins.shared.modules[FastDownloads.id] = self
        NotificationCenter.default.addObserver(forName: .sfwbPlugins, object: nil, queue: .main) { [weak self] _ in self?.pluginChanged() }
        NotificationCenter.default.addObserver(forName: .sfwbRoute, object: nil, queue: .main) { [weak self] _ in self?.routeChanged() }
        NotificationCenter.default.addObserver(forName: .sfwbVPN, object: nil, queue: .main) { [weak self] _ in self?.routeChanged() }
    }

    /// On, and its helper is there: downloads go to aria2.
    var enabled: Bool { Plugins.shared.enabled(FastDownloads.id) && FastDownloads.binary.map { FileManager.default.isExecutableFile(atPath: $0.path) } == true }
    var running: Bool { process?.isRunning == true }
    private var split: Int { (Plugins.shared.setting(FastDownloads.id, "split") as? NSNumber)?.intValue ?? 8 }
    private var torrents: Bool { (Plugins.shared.setting(FastDownloads.id, "torrents") as? Bool) == true && VPN.shared.mode != .tor }

    private func pluginChanged() {
        if enabled { start() } else { stop() }
        changed()
    }

    // MARK: the helper

    func start() {
        guard process == nil, enabled, let bin = FastDownloads.binary else { return }
        let route = FastDownloads.route()
        guard let p = try? launch(bin, route) else { status = "The download helper couldn't start."; return changed() }
        process = p
        launched = route
        status = ""
        let probe = request("aria2.getVersion", [])
        DispatchQueue.global(qos: .userInitiated).async {
            // Ready once it answers (it reads its session first); give up after 10 seconds. A wrong secret would be
            // answered only after a delay (aria2 slows down guessing), so the probe sends the right one.
            var ok = false
            let deadline = Date().addingTimeInterval(10)
            while !ok && p.isRunning && Date() < deadline {
                let done = DispatchSemaphore(value: 0)
                self.http.dataTask(with: probe) { d, _, _ in ok = d != nil; done.signal() }.resume()
                _ = done.wait(timeout: .now() + 2)
                if !ok { Thread.sleep(forTimeInterval: 0.1) }
            }
            DispatchQueue.main.async {
                guard self.process === p else { return }
                guard ok else { self.status = "The download helper didn't answer."; p.terminate(); return self.changed() }
                self.ready = true
                let q = self.queued
                self.queued = []
                q.forEach { $0() }
                self.afterLaunch()
            }
        }
    }

    private func launch(_ bin: URL, _ route: Route) throws -> Process {
        port = try VPN.freePort()
        var bytes = [UInt8](repeating: 0, count: 24)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        secret = bytes.map { String(format: "%02x", $0) }.joined()
        // The secret goes in a file only this user can read, not on the command line other processes can see.
        let conf = supportDir.appendingPathComponent("aria2.conf")
        FileManager.default.createFile(atPath: conf.path, contents: Data("rpc-secret=\(secret)\n".utf8), attributes: [.posixPermissions: 0o600])
        // Options given here are written into every download of the session; these change from run to run, so the
        // saved copies go, and the session's downloads take the ones of this run.
        let fresh = ["all-proxy", "no-proxy", "proxy-method", "max-tries", "retry-wait", "dir"]
        if let s = try? String(contentsOf: session, encoding: .utf8) {
            let kept = s.components(separatedBy: "\n").filter { l in !fresh.contains { l.hasPrefix(" \($0)=") } }
            try? kept.joined(separator: "\n").write(to: session, atomically: true, encoding: .utf8)
        }
        let held = route == .held
        var args = ["--conf-path=\(conf.path)", "--enable-rpc=true", "--rpc-listen-all=false", "--rpc-listen-port=\(port)",
                    "--stop-with-process=\(getpid())", "--dir=\(downloadsFolder.path)", "--continue=true", "--file-allocation=none",
                    "--save-session=\(session.path)", "--save-session-interval=5", "--force-save=false",
                    "--max-concurrent-downloads=5", "--min-split-size=1M", "--seed-time=0", "--follow-torrent=false",
                    "--content-disposition-default-utf8=true", "--user-agent=\(safariUA)",
                    "--max-tries=\(held ? 0 : 5)", "--retry-wait=\(held ? 2 : 3)",
                    "--quiet=true", "--console-log-level=error", "--summary-interval=0",
                    "--proxy-method=tunnel", "--no-proxy=\(NetworkRoute.local.flatMap { $0.contains(":") || $0.first!.isNumber || $0 == "localhost" ? [$0] : [$0, "." + $0] }.joined(separator: ","))"]
        switch route {
        case .held: args.append("--all-proxy=http://127.0.0.1:\(NetworkRoute.deadPort)")   // every transfer fails until the route is back
        case .proxy(let p): args.append("--all-proxy=http://127.0.0.1:\(p)")
        case .direct: break
        }
        if FileManager.default.fileExists(atPath: session.path) { args.append("--input-file=\(session.path)") }
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: session.path)   // it holds cookies
        let p = Process()
        p.executableURL = bin
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.process === p else { return }
                // Ended on its own: start again shortly while the plugin is on.
                self.process = nil
                self.ready = false
                self.status = "The download helper stopped; starting it again…"
                self.changed()
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { if self.process == nil { self.start() } }
            }
        }
        try p.run()
        return p
    }

    /// Stops the helper; it saves its session first. `then` runs on the main thread once it has ended.
    func stop(then: @escaping () -> Void = {}) {
        guard let p = process else { return then() }
        process = nil
        ready = false
        launched = nil
        queued = []
        pollTimer?.invalidate()
        p.terminate()
        DispatchQueue.global().async {
            let deadline = Date().addingTimeInterval(5)
            while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
            if p.isRunning { kill(p.processIdentifier, SIGKILL) }
            DispatchQueue.main.async(execute: then)
        }
    }
    /// At quit: ends the helper and waits a moment for it to save its session.
    func stopNow() {
        guard let p = process else { return }
        process = nil
        p.terminate()
        let deadline = Date().addingTimeInterval(2)
        while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
    }

    /// The route changed (VPN up or down, another DNS): aria2 starts again on the new one, after the changes settle.
    private var routePending = false
    func routeChanged() {
        guard process != nil, !routePending else { return }
        routePending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            self.routePending = false
            guard self.process != nil, FastDownloads.route() != self.launched || self.parkedWrong else { return }
            self.stop { self.start() }
        }
    }
    /// Torrents parked for Tor while the VPN isn't Tor any more, or the other way round.
    private var parkedWrong: Bool { (VPN.shared.mode == .tor) != (parkedMode == "tor") }
    private var parkedMode = ""

    /// After a start: torrents wait while the VPN is Tor (parked: paused by the browser, not by the user), and go on
    /// when it isn't.
    private func afterLaunch() {
        parkedMode = VPN.shared.mode == .tor ? "tor" : ""
        var parked = Plugins.shared.storage(FastDownloads.id, "parked") as? [String] ?? []
        if parkedMode == "tor" {
            list { all in
                for it in all where it.torrent && (it.state == "active" || it.state == "waiting") {
                    parked.append(it.id)
                    self.rpc("aria2.forcePause", [it.id])
                }
                Plugins.shared.setStorage(FastDownloads.id, "parked", parked)
                self.poll()
            }
        } else {
            parked.forEach { rpc("aria2.unpause", [$0]) }
            Plugins.shared.setStorage(FastDownloads.id, "parked", nil)
            poll()
        }
    }

    // MARK: JSON-RPC

    func rpc(_ method: String, _ params: [Any] = [], _ done: @escaping (Any?) -> Void = { _ in }) {
        guard ready else {
            guard enabled else { return done(nil) }
            queued.append { self.rpc(method, params, done) }
            return start()
        }
        http.dataTask(with: request(method, params)) { d, _, _ in
            let r = d.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["result"]
            DispatchQueue.main.async { done(r) }
        }.resume()
    }

    private func request(_ method: String, _ params: [Any]) -> URLRequest {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/jsonrpc")!)
        req.httpMethod = "POST"
        req.httpBody = try? JSONSerialization.data(withJSONObject: [
            "jsonrpc": "2.0", "id": "sfwb", "method": method,
            "params": method == "system.multicall" ? params : ["token:\(secret)"] + params])
        return req
    }

    /// Every download aria2 knows, oldest first.
    private func list(_ done: @escaping ([Item]) -> Void) {
        let keys = ["gid", "status", "totalLength", "completedLength", "downloadSpeed", "errorMessage", "files", "bittorrent", "dir"]
        let calls: [[String: Any]] = [["aria2.tellActive", [keys]], ["aria2.tellWaiting", [0, 1000, keys]], ["aria2.tellStopped", [0, 1000, keys]]]
            .map { ["methodName": $0[0], "params": ["token:\(secret)"] + ($0[1] as! [Any])] }
        rpc("system.multicall", [calls]) { r in
            let all = (r as? [Any] ?? []).compactMap { ($0 as? [Any])?.first as? [[String: Any]] }.flatMap { $0 }
            let parked = Set(Plugins.shared.storage(FastDownloads.id, "parked") as? [String] ?? [])
            var out: [Item] = []
            for d in all {
                guard let gid = d["gid"] as? String, let s = d["status"] as? String, s != "removed" else { continue }
                let files = d["files"] as? [[String: Any]] ?? []
                let paths = files.compactMap { $0["path"] as? String }.filter { !$0.isEmpty }
                let bt = d["bittorrent"] as? [String: Any]
                let uri = ((files.first?["uris"] as? [[String: Any]])?.first?["uri"] as? String).flatMap(URL.init(string:))
                let name = bt.flatMap { ($0["info"] as? [String: Any])?["name"] as? String }
                    ?? paths.first.map { ($0 as NSString).lastPathComponent } ?? uri?.lastPathComponent ?? "download"
                var state = s
                if (s == "active" || s == "waiting") && self.launched == .held { state = "held" }
                if s == "paused" && parked.contains(gid) { state = "held" }
                if self.order[gid] == nil { self.order[gid] = self.order.count }
                out.append(Item(id: gid, name: name, state: state, done: Int(d["completedLength"] as? String ?? "") ?? 0,
                                total: Int(d["totalLength"] as? String ?? "") ?? 0, speed: Int(d["downloadSpeed"] as? String ?? "") ?? 0,
                                error: d["errorMessage"] as? String ?? "", paths: paths, torrent: bt != nil))
            }
            done(out)
        }
    }

    /// Fetches the list and tells the popups and the Downloads page; again each second while anything is moving.
    func poll(_ done: @escaping () -> Void = {}) {
        guard ready else { return done() }
        pollTimer?.invalidate()
        list { all in
            // Finished downloads aren't in aria2's session: after a restart (another route) they stay listed from here.
            let ids = Set(all.map(\.id))
            self.items = (all + self.items.filter { $0.state == "complete" && !ids.contains($0.id) }).sorted { self.order[$0.id]! < self.order[$1.id]! }
            self.changed()
            done()
            if all.contains(where: { ["active", "waiting", "held"].contains($0.state) }) {
                self.pollTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: false) { _ in self.poll() }
            }
        }
    }

    var snapshot: [String: Any] {
        var s = status
        if s.isEmpty && launched == .held { s = FastDownloads.heldStatus }
        if s.isEmpty && VPN.shared.mode == .tor && items.contains(where: { $0.torrent && $0.state == "held" }) { s = FastDownloads.torStatus }
        return ["status": s, "downloads": enabled ? items.map(\.json) : []]
    }
    private func changed() {
        Plugins.shared.emit(FastDownloads.id, "progress", snapshot)
        NotificationCenter.default.post(name: .sfwbDownloads, object: nil)
    }

    // MARK: adding

    /// A download WebKit started: aria2 takes it over when the plugin is on and it can be fetched again (a GET over
    /// http or https), with the page's cookies, referrer and user agent so signed-in downloads work. `url`: where it
    /// ended up after redirects. False: the built-in downloader keeps it, as it does a private tab's: aria2.session
    /// would have the tab's cookies on the disk.
    func take(_ d: WKDownload, url: URL? = nil) -> Bool {
        guard enabled, let req = d.originalRequest, let u = url ?? req.url, u.scheme == "http" || u.scheme == "https",
              (req.httpMethod ?? "GET") == "GET", d.webView?.configuration.websiteDataStore.isPersistent != false else { return false }
        let web = d.webView
        d.cancel { _ in }
        let referer = req.value(forHTTPHeaderField: "Referer") ?? web?.url.flatMap { FastDownloads.referrer(from: $0, to: u) }
        add(u, referer: referer, userAgent: web?.customUserAgent ?? safariUA, store: web?.configuration.websiteDataStore ?? .default())
        return true
    }

    func add(_ u: URL, referer: String? = nil, userAgent: String = safariUA, store: WKWebsiteDataStore = .default()) {
        store.httpCookieStore.getAllCookies { cookies in
            var o: [String: Any] = ["split": "\(self.split)", "max-connection-per-server": "\(self.split)",
                                    "follow-torrent": self.torrents ? "true" : "false", "user-agent": userAgent]
            if let r = referer { o["referer"] = r }
            if let c = FastDownloads.cookieHeader(cookies, for: u) { o["header"] = ["Cookie: \(c)"] }
            self.rpc("aria2.addUri", [[u.absoluteString], o]) { _ in self.poll() }
        }
    }

    /// A magnet link. With the plugin off WebKit keeps it (nothing happens); on, aria2 opens it when torrents are on
    /// and the VPN isn't Tor, and otherwise nothing happens. True: the link was dealt with here.
    func magnet(_ u: URL) -> Bool {
        guard enabled, u.scheme == "magnet" else { return false }
        if torrents { rpc("aria2.addUri", [[u.absoluteString], ["follow-torrent": "true"]]) { _ in self.poll() } }
        else if VPN.shared.mode == .tor && (Plugins.shared.setting(FastDownloads.id, "torrents") as? Bool) == true { status = FastDownloads.torStatus; changed() }
        return true
    }

    /// The Referer a browser would send: the whole page address to its own site, only its origin to others.
    static func referrer(from page: URL, to target: URL) -> String? {
        guard page.scheme == "http" || page.scheme == "https", let host = page.host else { return nil }
        if page.scheme == "https" && target.scheme == "http" { return nil }
        if page.host == target.host && page.scheme == target.scheme && page.port == target.port { return page.absoluteString }
        return "\(page.scheme!)://\(host)\(page.port.map { ":\($0)" } ?? "")/"
    }

    /// The cookies WebKit would send to `u`: domain, path, Secure and expiry checked; the most specific path first.
    static func cookies(_ cookies: [HTTPCookie], for u: URL) -> [HTTPCookie] {
        guard let host = u.host?.lowercased() else { return [] }
        let path = u.path.isEmpty ? "/" : u.path, now = Date()
        return cookies.filter { c in
            let d = c.domain.lowercased()
            let domainOK = d.hasPrefix(".") ? host == d.dropFirst() || host.hasSuffix(d) : host == d
            let p = c.path.isEmpty ? "/" : c.path
            let pathOK = path == p || path.hasPrefix(p.hasSuffix("/") ? p : p + "/")
            return domainOK && pathOK && (!c.isSecure || u.scheme == "https") && (c.expiresDate.map { $0 > now } ?? true)
        }.sorted { $0.path.count > $1.path.count }
    }
    /// The Cookie header WebKit would send to `u`.
    static func cookieHeader(_ all: [HTTPCookie], for u: URL) -> String? {
        let match = cookies(all, for: u)
        return match.isEmpty ? nil : match.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
    }

    // MARK: sfwb.call and the Downloads page

    func call(_ name: String, _ args: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = args["id"] as? String ?? ""
        let it = items.first { $0.id == id }
        let after: (Any?) -> Void = { _ in self.poll { reply(self.snapshot, nil) } }
        guard ["list", "openFolder", "pause", "resume", "cancel", "reveal"].contains(name) else { return reply(nil, "Unknown call.") }
        switch name {
        case "list": ready ? poll { reply(self.snapshot, nil) } : reply(snapshot, nil)
        case "openFolder": NSWorkspace.shared.open(downloadsFolder); reply(NSNull(), nil)
        case _ where it == nil: reply(nil, "No such download.")
        case "pause": rpc("aria2.pause", [id], after)
        case "resume": it!.state == "error" ? retry(it!, after) : rpc("aria2.unpause", [id], after)
        case "cancel":
            rpc("aria2.forceRemove", [id]) { _ in self.removed(id, tries: 25) {
                // Its partly downloaded files go too (only inside the Downloads folder), as in other browsers, once
                // aria2 has let go of them.
                if it!.state != "complete" {
                    let root = downloadsFolder.standardizedFileURL.path + "/"
                    for p in it!.paths where URL(fileURLWithPath: p).standardizedFileURL.path.hasPrefix(root) {
                        try? FileManager.default.removeItem(atPath: p)
                        try? FileManager.default.removeItem(atPath: p + ".aria2")
                    }
                }
                self.rpc("aria2.removeDownloadResult", [id], after)
            } }
        case "reveal":
            if let p = it!.paths.first, FileManager.default.fileExists(atPath: p) { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) }
            else { NSWorkspace.shared.open(downloadsFolder) }
            reply(NSNull(), nil)
        default: break
        }
    }

    /// Waits (up to `tries` × 0.2 s) until aria2 has stopped a download it was asked to remove.
    private func removed(_ id: String, tries: Int, _ then: @escaping () -> Void) {
        rpc("aria2.tellStatus", [id, ["status"]]) { r in
            let s = (r as? [String: Any])?["status"] as? String
            if s == "active" && tries > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.removed(id, tries: tries - 1, then) } }
            else { then() }
        }
    }

    /// A failed download starts again from where it stopped, with the same address, cookies and options.
    private func retry(_ it: Item, _ done: @escaping (Any?) -> Void) {
        rpc("aria2.getOption", [it.id]) { o in
            self.rpc("aria2.getUris", [it.id]) { u in
                let uris = (u as? [[String: Any]] ?? []).compactMap { $0["uri"] as? String }
                guard !uris.isEmpty, let all = o as? [String: Any] else { return done(nil) }
                var keep = all.filter { ["header", "referer", "user-agent", "split", "max-connection-per-server", "follow-torrent"].contains($0.key) }
                if let p = it.paths.first { keep["out"] = (p as NSString).lastPathComponent }
                self.rpc("aria2.removeDownloadResult", [it.id]) { _ in self.rpc("aria2.addUri", [uris, keep], done) }
            }
        }
    }

    /// Rows for the Downloads page, newest first.
    func rows() -> String {
        guard enabled else { return "" }
        return items.reversed().map { d in
            let pct = d.total > 0 ? Int(Double(d.done) / Double(d.total) * 100) : 0
            let size = ByteCountFormatter.string(fromByteCount: Int64(d.total > 0 ? d.total : d.done), countStyle: .file)
            let text: String
            switch d.state {
            case "active": text = "\(pct)% of \(size), \(ByteCountFormatter.string(fromByteCount: Int64(d.speed), countStyle: .file))/s"
            case "complete": text = size
            case "error": text = d.error.isEmpty ? "Failed" : d.error
            default: text = "\(["waiting": "Queued", "paused": "Paused", "held": "Waiting for the VPN"][d.state] ?? d.state), \(pct)%"
            }
            func b(_ op: String, _ label: String) -> String { "<button onclick='webkit.messageHandlers.sfwb.postMessage({fd:\"\(op)\",id:\"\(d.id)\"})'>\(label)</button>" }
            var acts = ""
            if d.state == "active" || d.state == "waiting" { acts += b("pause", "Pause") }
            if d.state == "paused" || d.state == "error" { acts += b("resume", "Resume") }
            acts += d.state == "complete" ? b("reveal", "Show in Folder") : b("cancel", "Cancel")
            let bar = ["active", "waiting", "paused", "held"].contains(d.state) ? "<progress max=1 value=\(d.total > 0 ? Double(d.done) / Double(d.total) : 0)></progress>" : ""
            return "<div class=fd data-id=\"\(d.id)\" data-state=\"\(d.state)\"><span class=n>\(esc(d.name))</span><span class=s>\(esc(text))</span>\(acts)\(bar)</div>"
        }.joined()
    }
}
