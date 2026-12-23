// Video Downloader, the official plugin in plugins/video-downloader. Its page.js puts a "Download video" button over
// playing videos; asked here, yt-dlp -J finds the qualities, and the one picked is saved with yt-dlp and ffmpeg into
// Movies/SFW Browser, the offline library the popup lists and sfwb://offline/<id> plays. Transfers take the pages' route
// (the one Fast Downloads takes: the secure-DNS proxy or the tunnel's HTTP proxy); while the VPN is chosen but down
// nothing starts, and running downloads stop until it's back. Protected (DRM) videos are refused, never worked around.
// yt-dlp and ffmpeg aren't in the app: turned on, the plugin first downloads them on that same route, checks them against
// the checksums here, and unpacks them into Application Support/SFW Browser/helpers/video/<version>/; only then does it run.
import Cocoa
import CryptoKit
import WebKit

final class VideoDownloader: NSObject, PluginModule, WKScriptMessageHandlerWithReply, URLSessionDownloadDelegate {
    static let shared = VideoDownloader()
    static let id = "video-downloader"
    /// page.js runs here, out of the pages' reach.
    static let world = WKContentWorld.world(name: "sfwb-video")
    static let protectedText = "This video is protected and can't be saved."
    static let heldText = "Waiting for the VPN to connect: downloads start when it is up."
    static let nothingText = "No video to save was found on this page."
    private static let env = ProcessInfo.processInfo.environment

    struct Archive { let name: String, file: String, size: Int, sha256: String, exe: String }
    /// The helpers for macOS (universal builds), from the GitHub release scripts/video-helpers.sh makes: each archive is
    /// checked against the size and SHA-256 here (never against anything fetched) before it's unpacked. The same table as
    /// VIDEO_HELPERS in desktop/lib.js (desktop/test/plugins.test.js compares them). The tests point these elsewhere.
    static var helpersVersion = "2026.12.12-9.1"
    static var helpersBase = URL(string: "https://github.com/SFWBrowser/SFW-Browser/releases/download/helpers-video-1/")!
    static var archives = [
        Archive(name: "yt-dlp", file: "yt-dlp-2026.12.12-mac.tar.gz", size: 54685436,
                sha256: "cd7c4b2712051edd220fb3ee08f01c3dca0782f0830d5e725e458f28fc5c5ef1", exe: "yt-dlp/yt-dlp_macos"),
        Archive(name: "ffmpeg", file: "ffmpeg-9.1-mac-universal.tar.gz", size: 21740854,
                sha256: "dd957c665d9135f1062e2c9b94b7f982490ceb8ba6b44c758d365ecd6dba9c93", exe: "ffmpeg"),
    ]
    static var helpersRoot: URL { supportDir.appendingPathComponent("helpers/video") }
    static var helpersDir: URL { helpersRoot.appendingPathComponent(helpersVersion) }
    static func helper(_ name: String) -> URL? { archives.first { $0.name == name }.map { helpersDir.appendingPathComponent($0.exe) } }
    static var ytdlp: URL? { helper("yt-dlp") }
    static var ffmpeg: URL? { helper("ffmpeg") }
    /// Written last into the helpers' folder: which archives were unpacked there.
    static var stamp: String { archives.map(\.sha256).joined(separator: "\n") }
    static var folder: URL = env["SFWB_VIDEOS"].map(URL.init(fileURLWithPath:))
        ?? FileManager.default.urls(for: .moviesDirectory, in: .userDomainMask)[0].appendingPathComponent("SFW Browser")
    /// The pages' route (Fast Downloads' own), replaced by the tests.
    static var route: () -> FastDownloads.Route = { FastDownloads.route() }
    /// Opens a saved video in a tab (set by the app).
    static var openTab: (URL) -> Void = { _ in }
    /// Sites whose videos are all protected: the button says so without asking yt-dlp.
    static let drmSites = ["netflix.com", "disneyplus.com", "primevideo.com", "hulu.com", "max.com", "hbomax.com", "tv.apple.com",
                           "peacocktv.com", "paramountplus.com", "crunchyroll.com", "blutv.com", "exxen.com", "gain.tv", "tod.tv"]
    static let progressTemplate = "download:SFWB %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s"
    static let offlineCSP = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'"

    final class Job {
        let id: String, title: String, name: String?, site: String, url: URL, referer: String?, key: String, quality: String
        let store: WKWebsiteDataStore, userAgent: String
        var state = "waiting", error = "", proxy = ""
        var done: Int = 0, total: Int = 0, speed: Int = 0
        var process: Process?
        var want: String?
        init(_ p: Probe, key: String, quality: String) {
            id = VideoDownloader.randomID(); title = p.title; name = p.name; site = p.site; url = p.url; referer = p.referer
            self.key = key; self.quality = quality; store = p.store; userAgent = p.userAgent
        }
        var json: [String: Any] {
            ["id": id, "title": title, "site": site, "quality": quality, "state": state, "done": done, "total": total, "speed": speed, "error": error]
        }
    }
    struct Probe {
        let url: URL, referer: String?, title: String, name: String?, site: String, options: [[String: String]], store: WKWebsiteDataStore, userAgent: String
    }
    struct Saved: Codable {
        let id: String, title: String, site: String, file: String, thumb: String?, added: Double, url: String
    }

    private(set) var jobs: [Job] = []
    private var probes: [String: Probe] = [:]
    private var probeOrder: [String] = []
    private let libraryFile = supportDir.appendingPathComponent("videos.json")
    private let handled = NSHashTable<WKUserContentController>.weakObjects(), scripted = NSHashTable<WKUserContentController>.weakObjects()
    private let pages = NSHashTable<WKWebView>.weakObjects()
    private var emitPending = false, routePending = false
    private var running: [Process] = []   // every yt-dlp, downloads and lookups alike
    private var serving: Set<ObjectIdentifier> = []

    override init() {
        super.init()
        Plugins.shared.modules[VideoDownloader.id] = self
        try? FileManager.default.removeItem(at: VideoDownloader.folder.appendingPathComponent(".partial"))   // left by a quit mid-download
        NotificationCenter.default.addObserver(forName: .sfwbPlugins, object: nil, queue: .main) { [weak self] _ in self?.pluginChanged() }
        NotificationCenter.default.addObserver(forName: .sfwbRoute, object: nil, queue: .main) { [weak self] _ in self?.routeChanged() }
        NotificationCenter.default.addObserver(forName: .sfwbVPN, object: nil, queue: .main) { [weak self] _ in self?.routeChanged() }
        DispatchQueue.main.async { self.pluginChanged() }   // on at launch: its helpers are checked (and fetched if they aren't there)
    }

    /// On, and its helpers are there.
    var enabled: Bool { Plugins.shared.enabled(VideoDownloader.id) && ready }

    // MARK: the helpers, downloaded when it's turned on

    private(set) var ready = false
    private var wasOn = false, shown = false   // shown: the open pages have the button
    /// state: idle (off) | held | downloading | installing | error | ready
    private(set) var setup = (state: "idle", done: 0, total: 0, error: "")
    /// The download under way: its session (on the route's proxy), the archive it's at, and its temporary folder.
    private final class Install {
        let session: URLSession, proxy: String, tmp: URL
        var index = 0
        init(_ s: URLSession, _ p: String, _ t: URL) { session = s; proxy = p; tmp = t }
    }
    private var install: Install?

    private static func isReady() -> Bool {
        (try? String(contentsOf: helpersDir.appendingPathComponent(".verified"), encoding: .utf8)) == stamp
            && archives.allSatisfy { FileManager.default.isExecutableFile(atPath: helpersDir.appendingPathComponent($0.exe).path) }
    }
    private var total: Int { VideoDownloader.archives.reduce(0) { $0 + $1.size } }
    private func setSetup(_ state: String, done: Int = 0, error: String = "") {
        setup = (state, done, total, error)
        setupChanged()
    }

    /// Downloads the archives one by one on the pages' route (none while it's held), checks each against its pinned size
    /// and SHA-256, then unpacks them with the system's tar into a new folder that becomes the helpers' one. A bad
    /// download is deleted; anything cut short is too.
    private func download() {
        guard Plugins.shared.enabled(VideoDownloader.id), !ready, install == nil else { return }
        guard let proxy = VideoDownloader.proxy(VideoDownloader.route()) else { return setSetup("held") }
        let c = URLSessionConfiguration.ephemeral
        c.connectionProxyDictionary = VideoDownloader.proxyDictionary(proxy)
        c.timeoutIntervalForRequest = 30
        let tmp = VideoDownloader.helpersRoot.appendingPathComponent(".download-" + VideoDownloader.randomID())
        try? FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        install = Install(URLSession(configuration: c, delegate: self, delegateQueue: .main), proxy, tmp)
        setSetup("downloading")
        next()
    }
    /// URLSession's proxy settings for the route: its local HTTP proxy for every scheme, or none at all (direct).
    static func proxyDictionary(_ proxy: String) -> [AnyHashable: Any] {
        guard let u = URL(string: proxy), let host = u.host, let port = u.port else { return [:] }
        return [kCFNetworkProxiesHTTPEnable: 1, kCFNetworkProxiesHTTPProxy: host, kCFNetworkProxiesHTTPPort: port,
                kCFNetworkProxiesHTTPSEnable: 1, kCFNetworkProxiesHTTPSProxy: host, kCFNetworkProxiesHTTPSPort: port]
    }
    private func next() {
        guard let i = install else { return }
        if i.index == VideoDownloader.archives.count { return unpack(i) }
        i.session.downloadTask(with: VideoDownloader.helpersBase.appendingPathComponent(VideoDownloader.archives[i.index].file)).resume()
    }
    func urlSession(_ s: URLSession, downloadTask t: URLSessionDownloadTask, didWriteData _: Int64, totalBytesWritten w: Int64, totalBytesExpectedToWrite _: Int64) {
        guard let i = install, i.session === s else { return }
        setup.done = VideoDownloader.archives[..<i.index].reduce(0) { $0 + $1.size } + Int(w)
        setupChanged()
    }
    func urlSession(_ s: URLSession, downloadTask t: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let i = install, i.session === s else { return }
        let a = VideoDownloader.archives[i.index], file = i.tmp.appendingPathComponent(a.file)
        if let code = (t.response as? HTTPURLResponse)?.statusCode, code != 200 { return fail("The download failed: the server answered \(code).") }
        do { try FileManager.default.moveItem(at: location, to: file) } catch { return fail("The download failed: \(error.localizedDescription)") }
        DispatchQueue.global(qos: .utility).async {
            let ok = VideoDownloader.sha256(file) == a.sha256 && ((try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? NSNumber)?.intValue == a.size
            if !ok { try? FileManager.default.removeItem(at: file) }
            DispatchQueue.main.async {
                guard self.install === i else { return }
                guard ok else { return self.fail("The download didn't match its checksum, so it was deleted. Try again later.") }
                i.index += 1
                self.next()
            }
        }
    }
    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError e: Error?) {
        guard let e, let i = install, i.session === s, (e as? URLError)?.code != .cancelled else { return }
        fail("The download failed: \(e.localizedDescription)")
    }
    static func sha256(_ file: URL) -> String? {
        guard let h = try? FileHandle(forReadingFrom: file) else { return nil }
        defer { try? h.close() }
        var hash = SHA256()
        while let d = try? h.read(upToCount: 1 << 20), !d.isEmpty { hash.update(data: d) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
    private func unpack(_ i: Install) {
        setSetup("installing")
        DispatchQueue.global(qos: .utility).async {
            let fm = FileManager.default, into = i.tmp.appendingPathComponent("helpers")
            var ok = (try? fm.createDirectory(at: into, withIntermediateDirectories: true)) != nil
            for a in VideoDownloader.archives where ok {
                let tar = Process()
                tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
                tar.arguments = ["-xzf", i.tmp.appendingPathComponent(a.file).path, "-C", into.path]
                ok = (try? tar.run()) != nil
                tar.waitUntilExit()
                ok = ok && tar.terminationStatus == 0 && (try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: into.appendingPathComponent(a.exe).path)) != nil
            }
            // Gatekeeper stops quarantined programs that aren't notarized (these are signed ad hoc): nothing here may carry
            // the flag, which URLSession doesn't set but an archive could pass on to what it holds.
            for case let u as URL in fm.enumerator(at: into, includingPropertiesForKeys: nil) ?? FileManager.DirectoryEnumerator() {
                removexattr(u.path, "com.apple.quarantine", XATTR_NOFOLLOW)
            }
            ok = ok && fm.createFile(atPath: into.appendingPathComponent(".verified").path, contents: Data(VideoDownloader.stamp.utf8))
            DispatchQueue.main.async {
                guard self.install === i else { return }
                guard ok else { return self.fail("The download couldn't be unpacked.") }
                try? fm.removeItem(at: VideoDownloader.helpersDir)
                guard (try? fm.moveItem(at: into, to: VideoDownloader.helpersDir)) != nil else { return self.fail("The download couldn't be unpacked.") }
                for d in (try? fm.contentsOfDirectory(atPath: VideoDownloader.helpersRoot.path)) ?? [] where d != VideoDownloader.helpersVersion {
                    try? fm.removeItem(at: VideoDownloader.helpersRoot.appendingPathComponent(d))   // other versions, and this download's folder
                }
                i.session.finishTasksAndInvalidate()
                self.install = nil
                self.ready = true
                self.setSetup("ready")
                self.apply()
            }
        }
    }
    private func fail(_ message: String) {
        stopDownload()
        setSetup("error", error: message)
    }
    /// Stops the download under way and deletes what it fetched.
    private func stopDownload() {
        guard let i = install else { return }
        install = nil
        i.session.invalidateAndCancel()
        try? FileManager.default.removeItem(at: i.tmp)
    }
    /// For the popup and the Plugins page: state, a line to show, bytes done and in all.
    var setupState: [String: Any]? {
        let mb = { (n: Int) in String(format: "%.1f MB", Double(n) / 1_048_576) }
        let text = ["held": "Waiting for the VPN to connect: the download (\(mb(setup.total))) starts when it is up.",
                    "downloading": "Downloading yt-dlp and FFmpeg: \(mb(setup.done)) of \(mb(setup.total))",
                    "installing": "Installing yt-dlp and FFmpeg"][setup.state] ?? setup.error
        return ["state": setup.state, "text": text, "done": setup.done, "total": setup.total]
    }
    /// From the Plugins page or the popup: again after an error; cancelled, the plugin goes back off.
    func setupAction(_ action: String) {
        if action == "retry", setup.state == "error" { download() }
        if action == "cancel" { stopDownload(); Plugins.shared.setEnabled(VideoDownloader.id, false) }
    }
    private var setupPending = false
    /// Tells the popup and the open Plugins pages, at most four times a second.
    private func setupChanged() {
        changed()
        guard !setupPending else { return }
        setupPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
            self.setupPending = false
            let on = Plugins.shared.enabled(VideoDownloader.id), state: Any = self.setupState ?? NSNull()
            for w in self.pages.allObjects where w.url == pluginsURL {
                w.callAsyncJavaScript("window.setupChanged && setupChanged(id, state, on)", arguments: ["id": VideoDownloader.id, "state": state, "on": on],
                                      in: nil, in: .page)
            }
        }
    }

    // MARK: the button in the pages

    static let source: String? = Plugins.shared.plugin(id)?.file("page.js").flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    /// A tab's web view: page.js in its pages while the plugin is on, and the handler it talks to. Scripts can't be taken
    /// out of a web view one by one, so turned off, its handler goes instead: page.js then stops at its first line.
    func attach(_ web: WKWebView) {
        pages.add(web)
        sync(web.configuration.userContentController)   // a window a page opened shares its opener's controller
    }
    private func sync(_ c: WKUserContentController) {
        if !enabled {
            if handled.contains(c) { c.removeScriptMessageHandler(forName: "sfwbVideo", contentWorld: VideoDownloader.world) }
            handled.remove(c)
            return
        }
        if !handled.contains(c) { c.addScriptMessageHandler(self, contentWorld: VideoDownloader.world, name: "sfwbVideo"); handled.add(c) }
        if !scripted.contains(c), let js = VideoDownloader.source {
            c.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: VideoDownloader.world))
            scripted.add(c)
        }
    }

    /// Turned on: the helpers are checked, and downloaded if they aren't there. Turned off: the download stops.
    private func pluginChanged() {
        let on = Plugins.shared.enabled(VideoDownloader.id)
        if on && !wasOn {
            try? FileManager.default.contentsOfDirectory(atPath: VideoDownloader.helpersRoot.path).filter { $0.hasPrefix(".download-") }
                .forEach { try? FileManager.default.removeItem(at: VideoDownloader.helpersRoot.appendingPathComponent($0)) }   // left by a quit
            ready = VideoDownloader.isReady()
            if ready { setup = ("ready", 0, 0, "") } else { download() }
        } else if !on && wasOn {
            stopDownload()
            setSetup("idle")
        }
        wasOn = on
        apply()
    }
    private func apply() {
        for w in pages.allObjects { sync(w.configuration.userContentController) }
        guard !enabled else {
            // The pages already open get the button too (their main frame: WebKit offers no way into the others until they load).
            if !shown, let js = VideoDownloader.source { for w in pages.allObjects { w.evaluateJavaScript(js + "\n;0", in: nil, in: VideoDownloader.world) { _ in } } }
            shown = true
            return changed()
        }
        shown = false
        // Off: downloads stop and their parts go, and the buttons leave the open pages (frames' ones at their next click).
        for j in jobs { try? FileManager.default.removeItem(at: partial(j.id)) }
        jobs = []
        running.forEach { $0.terminate() }
        probes = [:]
        for w in pages.allObjects { w.evaluateJavaScript("window.__sfwbVideo && __sfwbVideo.off()", in: nil, in: VideoDownloader.world) { _ in } }
    }

    /// page.js asks: { op: 'probe', src } or { op: 'get', token, key }. The page's address is the frame's own.
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard enabled else { return replyHandler(["off": true], nil) }
        guard let web = m.webView, let url = m.frameInfo.request.url, url.scheme == "http" || url.scheme == "https",
              let body = m.body as? [String: Any] else { return replyHandler(nil, "Not allowed.") }
        switch body["op"] as? String {
        case "probe":
            let src = body["src"] as? String ?? ""
            probe(url, src: src, pageTitle: web.title ?? "", store: web.configuration.websiteDataStore, userAgent: web.customUserAgent ?? safariUA) { replyHandler($0, nil) }
        case "get": replyHandler(get(body["token"] as? String ?? "", body["key"] as? String ?? ""), nil)
        default: replyHandler(nil, "Unknown request.")
        }
    }

    /// What can be saved from the frame at `url`: yt-dlp asks the page, then (when it knows nothing of it) the video's own address.
    func probe(_ url: URL, src: String, pageTitle: String = "", store: WKWebsiteDataStore, userAgent: String, reply: @escaping ([String: Any]) -> Void) {
        if VideoDownloader.drmSite(url) { return reply(["protected": true]) }
        guard VideoDownloader.proxy(VideoDownloader.route()) != nil else { return reply(["error": VideoDownloader.heldText]) }
        var tries: [URL] = [url]
        if let s = URL(string: src), s.scheme == "http" || s.scheme == "https", s != url { tries.append(s) }
        attempt(tries, page: url, pageTitle: pageTitle, store: store, userAgent: userAgent, reply: reply)
    }
    private func attempt(_ tries: [URL], page: URL, pageTitle: String, store: WKWebsiteDataStore, userAgent: String, reply: @escaping ([String: Any]) -> Void) {
        guard let u = tries.first, let proxy = VideoDownloader.proxy(VideoDownloader.route()) else { return reply(["error": VideoDownloader.nothingText]) }
        let referer = u == page ? nil : page.absoluteString
        cookieFile(store, u) { cookies in
            let args = VideoDownloader.args(url: u.absoluteString, proxy: proxy, cookies: cookies, userAgent: userAgent, referer: referer)
            _ = self.ytdlp(args) { status, out, err in
                VideoDownloader.dropCookies(cookies)
                if err.range(of: #"\bDRM\b"#, options: .regularExpression) != nil { return reply(["protected": true]) }
                let info = status == 0 ? (try? JSONSerialization.jsonObject(with: Data(out.utf8))) as? [String: Any] : nil
                guard let info, let options = VideoDownloader.options(info) else {
                    let formats = info?["formats"] as? [[String: Any]] ?? []
                    if formats.contains(where: { ($0["has_drm"] as? Bool) == true }) { return reply(["protected": true]) }
                    return self.attempt(Array(tries.dropFirst()), page: page, pageTitle: pageTitle, store: store, userAgent: userAgent, reply: reply)
                }
                let token = VideoDownloader.randomID()
                // A stream's own address is named after its playlist ("master"): the page's title says more.
                let named: String? = referer != nil && VideoDownloader.isStream(info) ? VideoDownloader.fileName(pageTitle) : nil
                let title = named ?? info["title"] as? String ?? "Video"
                self.probes[token] = Probe(url: u, referer: referer, title: title, name: named, site: VideoDownloader.site(page), options: options,
                                           store: store, userAgent: userAgent)
                self.probeOrder.append(token)
                if self.probeOrder.count > 30 { self.probes[self.probeOrder.removeFirst()] = nil }
                reply(["token": token, "options": options])
            }
        }
    }

    /// The quality picked: a download starts.
    func get(_ token: String, _ key: String) -> [String: Any] {
        guard let p = probes[token], let o = p.options.first(where: { $0["key"] == key }) else {
            return ["error": "Open the menu again: this choice is no longer there."]
        }
        let job = Job(p, key: key, quality: o["label"] ?? key)
        jobs.append(job)
        run(job)
        return ["ok": true]
    }

    // MARK: yt-dlp

    /// Runs yt-dlp with no proxy from the environment; `line` gets each line it prints, `done` its exit status, everything
    /// it printed and its last error, on the main thread.
    private func ytdlp(_ args: [String], line: @escaping (String) -> Void = { _ in }, done: @escaping (Int32, String, String) -> Void) -> Process? {
        guard let bin = VideoDownloader.ytdlp else { done(-1, "", "The video component is missing."); return nil }
        let p = Process()
        p.executableURL = bin
        p.arguments = args
        var env = ProcessInfo.processInfo.environment
        for k in ["http_proxy", "https_proxy", "all_proxy", "no_proxy"] { env[k] = nil; env[k.uppercased()] = nil }
        p.environment = env
        let out = Pipe(), err = Pipe()
        p.standardOutput = out
        p.standardError = err
        p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { done(-1, "", "The video component couldn't start."); return nil }
        running.append(p)
        let group = DispatchGroup()
        var all = Data(), lastError = ""
        group.enter()
        DispatchQueue.global().async {
            var pending = Data()
            while true {
                let d = out.fileHandleForReading.availableData
                if d.isEmpty { break }
                all.append(d)
                pending.append(d)
                while let nl = pending.firstIndex(of: 10) {
                    let l = String(decoding: pending[pending.startIndex..<nl], as: UTF8.self)
                    pending.removeSubrange(pending.startIndex...nl)
                    if l.hasPrefix("SFWB ") { DispatchQueue.main.async { line(l) } }
                }
            }
            group.leave()
        }
        group.enter()
        DispatchQueue.global().async {
            let text = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            for l in text.components(separatedBy: "\n") where l.hasPrefix("ERROR:") {
                lastError = l.replacingOccurrences(of: #"^ERROR:\s*(\[[^\]]*\]\s*)?([^:]*: )?"#, with: "", options: .regularExpression)
            }
            group.leave()
        }
        group.notify(queue: .global()) {
            p.waitUntilExit()
            let status = p.terminationStatus, text = String(decoding: all, as: UTF8.self)
            DispatchQueue.main.async {
                self.running.removeAll { $0 === p }
                done(status, text, lastError)
            }
        }
        return p
    }

    /// yt-dlp's command line: no config, plugins or playlists of the user's; always an explicit proxy ("" is direct, so
    /// none comes from the environment); HLS by yt-dlp itself, through that proxy. With `dir`, a download into it (four parts of a stream at a time) with
    /// progress lines, else -J (the video's details).
    static func args(url: String, proxy: String, cookies: URL?, userAgent: String, referer: String?, key: String = "best", dir: URL? = nil) -> [String] {
        var a: [String] = ["--ignore-config", "--no-plugin-dirs", "--no-playlist", "--color", "never",
                           "--ffmpeg-location", ffmpeg?.path ?? "", "--cache-dir", supportDir.appendingPathComponent("yt-dlp-cache").path,
                           "--downloader", "m3u8:native", "--proxy", proxy, "--user-agent", userAgent]
        // The video's own address: asked for as a player does. yt-dlp's default Accept is a page visit's (text/html), and
        // some sites answer that with a short refusal instead of the video.
        if let referer { a += ["--referer", referer, "--add-headers", "Accept:*/*"] }
        if let cookies { a += ["--cookies", cookies.path] }
        if let dir {
            a += ["-N", "4", "-f", format(key), "-S", "res,ext:mp4:m4a", "--merge-output-format", "mp4", "--write-thumbnail", "--newline", "--progress",
                  "--progress-template", progressTemplate, "-P", dir.path, "-o", "%(title).120B.%(ext)s"]
        } else { a.append("-J") }
        return a + ["--", url]
    }
    static func isStream(_ info: [String: Any]) -> Bool {
        let formats = info["formats"] as? [[String: Any]] ?? []
        return formats.contains { f in
            let p = f["protocol"] as? String ?? ""
            return p.hasPrefix("m3u8") || p.contains("dash")
        }
    }
    /// A page's title as a file name for any system, without the extension; nil when nothing is left of it.
    static func fileName(_ title: String) -> String? {
        let bad = CharacterSet(charactersIn: "/\\:*?\"<>|").union(.controlCharacters)
        let words = title.components(separatedBy: bad).joined(separator: " ").split(whereSeparator: \.isWhitespace)
        var s = words.joined(separator: " ")
        while s.utf8.count > 120 { s.removeLast() }
        s = s.trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        return s.isEmpty ? nil : s
    }
    static func format(_ key: String) -> String {
        if key == "audio" { return "ba" }
        guard !key.isEmpty, key.allSatisfy(\.isNumber) else { return "bv*+ba/b" }
        return "bv*[height<=\(key)]+ba/b[height<=\(key)]"
    }
    /// The menu for what yt-dlp -J found: the best, each height when there are several, audio only when offered apart.
    /// Formats marked as protected don't count. nil: nothing that can be saved.
    static func options(_ info: [String: Any]) -> [[String: String]]? {
        let raw: [[String: Any]] = info["formats"] as? [[String: Any]] ?? (info["url"] is String ? [info] : [])
        // "unknown_video" is yt-dlp's guess for an address that answered with something it can't tell is media (a
        // site refusing the request answers with a short text page): offering it saves that text as a video.
        let formats = raw.filter { ($0["has_drm"] as? Bool) != true && ($0["ext"] as? String) != "unknown_video" }
        let video = formats.filter { ($0["vcodec"] as? String) != "none" }
        let heights: [Int] = Set(video.compactMap { ($0["height"] as? NSNumber)?.intValue }.filter { $0 > 0 }).sorted(by: >)
        var out: [[String: String]] = []
        if !video.isEmpty { out.append(["key": "best", "label": heights.first.map { "Best (\($0)p)" } ?? "Best quality"]) }
        if heights.count > 1 { out += heights.map { ["key": String($0), "label": "\($0)p"] } }
        let audio = formats.contains { f in (f["vcodec"] as? String) == "none" && ![nil, "none"].contains(f["acodec"] as? String) }
        if audio { out.append(["key": "audio", "label": "Audio only"]) }
        return out.isEmpty ? nil : out
    }
    /// A progress line: bytes done, total (or the estimate; 0 while unknown), speed.
    static func progress(_ line: String) -> (done: Int, total: Int, speed: Int)? {
        let f = line.split(separator: " ").map(String.init)
        guard f.count >= 5, f[0] == "SFWB" else { return nil }
        func n(_ s: String) -> Int { Double(s).map { Int($0.rounded()) } ?? 0 }
        let total: Int = n(f[2]) > 0 ? n(f[2]) : n(f[3])
        return (n(f[1]), total, n(f[4]))
    }
    static func drmSite(_ u: URL) -> Bool {
        guard let h = u.host?.lowercased() else { return false }
        return drmSites.contains { h == $0 || h.hasSuffix("." + $0) }
    }
    /// The route as yt-dlp's --proxy: nil while held, "" for direct.
    static func proxy(_ r: FastDownloads.Route) -> String? {
        switch r {
        case .held: return nil
        case .direct: return ""
        case .proxy(let p): return "http://127.0.0.1:\(p)"
        }
    }
    static func site(_ u: URL) -> String {
        let h = u.host ?? ""
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }
    static func randomID() -> String {
        var b = [UInt8](repeating: 0, count: 8)
        _ = SecRandomCopyBytes(kSecRandomDefault, b.count, &b)
        return b.map { String(format: "%02x", $0) }.joined()
    }

    /// Cookies in the Netscape format yt-dlp reads.
    static func netscape(_ cookies: [HTTPCookie]) -> String {
        let ok = cookies.filter { c in ![c.domain, c.path, c.name, c.value].contains { $0.rangeOfCharacter(from: CharacterSet(charactersIn: "\t\r\n")) != nil } }
        let lines = ok.map { c -> String in
            let expires: Int = Int(c.expiresDate?.timeIntervalSince1970 ?? 0)
            let f: [String] = [c.domain, c.domain.hasPrefix(".") ? "TRUE" : "FALSE", c.path.isEmpty ? "/" : c.path, c.isSecure ? "TRUE" : "FALSE",
                               String(expires), c.name, c.value]
            return f.joined(separator: "\t") + "\n"
        }
        return "# Netscape HTTP Cookie File\n" + lines.joined()
    }
    /// The page's cookies for `u` in a file only this user can read, in a folder of its own; deleted after (dropCookies).
    private func cookieFile(_ store: WKWebsiteDataStore, _ u: URL, _ then: @escaping (URL?) -> Void) {
        store.httpCookieStore.getAllCookies { all in
            let match = FastDownloads.cookies(all, for: u)
            guard !match.isEmpty else { return then(nil) }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("sfwb-v-" + VideoDownloader.randomID())
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let f = dir.appendingPathComponent("cookies.txt")
            let ok = FileManager.default.createFile(atPath: f.path, contents: Data(VideoDownloader.netscape(match).utf8), attributes: [.posixPermissions: 0o600])
            then(ok ? f : nil)
        }
    }
    static func dropCookies(_ f: URL?) { if let f { try? FileManager.default.removeItem(at: f.deletingLastPathComponent()) } }

    // MARK: downloads

    private func partial(_ id: String) -> URL { VideoDownloader.folder.appendingPathComponent(".partial/" + id) }

    private func run(_ job: Job) {
        guard enabled, job.process == nil, jobs.contains(where: { $0 === job }) else { return }
        guard let proxy = VideoDownloader.proxy(VideoDownloader.route()) else { job.state = "held"; job.speed = 0; return changed() }
        job.state = "active"
        job.error = ""
        job.proxy = proxy
        job.want = nil
        let dir = partial(job.id)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        cookieFile(job.store, job.url) { cookies in
            guard job.process == nil, job.state == "active", self.jobs.contains(where: { $0 === job }) else { return VideoDownloader.dropCookies(cookies) }
            var base = 0, last = (done: 0, total: 0)
            var proc: Process?
            let args = VideoDownloader.args(url: job.url.absoluteString, proxy: proxy, cookies: cookies, userAgent: job.userAgent,
                                            referer: job.referer, key: job.key, dir: dir)
            proc = self.ytdlp(args, line: { l in
                guard let p = VideoDownloader.progress(l), job.process === proc else { return }
                // Video and audio come one after the other: their sizes add up.
                if p.done < last.done { base += last.total > 0 ? last.total : last.done }
                last = (p.done, p.total)
                job.done = base + p.done
                job.total = p.total > 0 ? base + p.total : 0
                job.speed = p.speed
                self.changed()
            }) { status, _, err in
                VideoDownloader.dropCookies(cookies)
                guard job.process === proc else { return }
                self.ended(job, status, err)
            }
            job.process = proc
            if proc == nil { job.state = "error"; job.error = "The video component couldn't start." }
            self.changed()
        }
    }

    private func ended(_ job: Job, _ status: Int32, _ err: String) {
        job.process = nil
        job.speed = 0
        guard jobs.contains(where: { $0 === job }) else {   // cancelled
            try? FileManager.default.removeItem(at: partial(job.id))
            return changed()
        }
        if job.want == "paused" { job.state = "paused" }
        else if job.want == "restart" { return run(job) }
        else if status == 0 { return finish(job) }
        else {
            job.state = "error"
            let drm = err.range(of: #"\bDRM\b"#, options: .regularExpression) != nil
            job.error = drm ? VideoDownloader.protectedText : err.isEmpty ? "The download failed." : err
        }
        changed()
    }

    /// Done: the video goes into the library folder, its thumbnail (if the site has one) into the app's data folder.
    private func finish(_ job: Job) {
        let fm = FileManager.default, dir = partial(job.id)
        let files = ((try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey])) ?? [])
            .filter { !["part", "ytdl", "tmp"].contains($0.pathExtension) && !$0.lastPathComponent.contains(".part-Frag") }
        func size(_ u: URL) -> Int { (try? u.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
        let images = ["jpg", "jpeg", "png", "webp"]
        guard let media = files.filter({ !images.contains($0.pathExtension.lowercased()) }).max(by: { size($0) < size($1) }) else {
            job.state = "error"; job.error = "The download failed."
            return changed()
        }
        let file = VideoDownloader.unique(VideoDownloader.folder, job.name.map { $0 + "." + media.pathExtension } ?? media.lastPathComponent)
        do { try fm.moveItem(at: media, to: file) } catch {
            job.state = "error"; job.error = "Couldn't save the video: \(error.localizedDescription)"
            return changed()
        }
        var thumb: String?
        if let image = files.first(where: { images.contains($0.pathExtension.lowercased()) && size($0) < 400_000 }) {
            let thumbs = supportDir.appendingPathComponent("video-thumbs")
            try? fm.createDirectory(at: thumbs, withIntermediateDirectories: true)
            let to = thumbs.appendingPathComponent(job.id + "." + image.pathExtension.lowercased())
            if (try? fm.moveItem(at: image, to: to)) != nil { thumb = to.path }
        }
        try? fm.removeItem(at: dir)
        let saved = Saved(id: job.id, title: job.title, site: job.site, file: file.path, thumb: thumb, added: Date().timeIntervalSince1970, url: job.url.absoluteString)
        saveLibrary(library() + [saved])
        jobs.removeAll { $0 === job }
        changed()
    }
    /// A free name in `dir`: "name (1).ext" and so on.
    static func unique(_ dir: URL, _ name: String) -> URL {
        let ext = (name as NSString).pathExtension, base = (name as NSString).deletingPathExtension
        var u = dir.appendingPathComponent(name)
        var n = 1
        while FileManager.default.fileExists(atPath: u.path) {
            u = dir.appendingPathComponent(ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)")
            n += 1
        }
        return u
    }

    /// The route changed: running downloads start again on the new one (or wait while it's held), held ones go on.
    func routeChanged() {
        if let i = install, VideoDownloader.proxy(VideoDownloader.route()) != i.proxy { stopDownload(); download() }
        else if setup.state == "held" { download() }
        guard !routePending, !jobs.isEmpty else { return }
        routePending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            self.routePending = false
            let proxy = VideoDownloader.proxy(VideoDownloader.route())
            for j in self.jobs {
                if let p = j.process, proxy != j.proxy { j.want = "restart"; p.terminate() }
                else if j.state == "held" && proxy != nil { self.run(j) }
            }
            self.changed()
        }
    }
    /// At quit: yt-dlp stops; what it left goes at the next start.
    func stopAll() { for j in jobs { j.want = "paused"; j.process?.terminate() } }

    // MARK: the library and the popup

    func library() -> [Saved] {
        guard let d = try? Data(contentsOf: libraryFile), let all = try? JSONDecoder().decode([Saved].self, from: d) else { return [] }
        return all.filter { FileManager.default.fileExists(atPath: $0.file) }
    }
    private func saveLibrary(_ all: [Saved]) {
        if let d = try? JSONEncoder().encode(all) { try? d.write(to: libraryFile, options: .atomic) }
    }
    private var thumbs: [String: String] = [:]
    private func thumbData(_ path: String?) -> String {
        guard let path else { return "" }
        if let t = thumbs[path] { return t }
        let type = ["jpg": "jpeg", "jpeg": "jpeg", "png": "png", "webp": "webp"][(path as NSString).pathExtension.lowercased()]
        guard let type, let d = try? Data(contentsOf: URL(fileURLWithPath: path)) else { return "" }
        let t = "data:image/\(type);base64," + d.base64EncodedString()
        thumbs[path] = t
        return t
    }

    var snapshot: [String: Any] {
        let held = VideoDownloader.route() == .held && jobs.contains { $0.state == "held" }
        let videos = library().reversed().map { v -> [String: Any] in
            let size: Int = ((try? FileManager.default.attributesOfItem(atPath: v.file))?[.size] as? NSNumber)?.intValue ?? 0
            return ["id": v.id, "title": v.title, "site": v.site, "size": size, "thumb": thumbData(v.thumb), "added": v.added]
        }
        return ["setup": setupState ?? NSNull(), "status": held ? VideoDownloader.heldText : "", "jobs": enabled ? jobs.map(\.json) : [], "videos": videos]
    }
    /// Tells the popup, at most four times a second.
    private func changed() {
        guard !emitPending else { return }
        emitPending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
            self.emitPending = false
            Plugins.shared.emit(VideoDownloader.id, "progress", self.snapshot)
        }
    }

    func call(_ name: String, _ args: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        let id = args["id"] as? String ?? ""
        let job = jobs.first { $0.id == id }
        let all = library()
        let video = all.first { $0.id == id }
        switch name {
        case "list": break
        case "retrySetup": setupAction("retry")
        case "cancelSetup": setupAction("cancel")
        case "pause":
            if let j = job, j.state != "error" {
                if let p = j.process { j.want = "paused"; p.terminate() } else { j.state = "paused" }
            }
        case "resume": if let j = job, j.process == nil { run(j) }
        case "cancel":
            if let j = job {
                jobs.removeAll { $0 === j }
                if let p = j.process { p.terminate() } else { try? FileManager.default.removeItem(at: partial(j.id)) }
            }
        case "play": if video != nil, let u = URL(string: "sfwb://offline/" + id) { VideoDownloader.openTab(u) }
        case "reveal": if let v = video { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: v.file)]) }
        case "delete":
            if let v = video {
                try? FileManager.default.removeItem(atPath: v.file)
                if let t = v.thumb { try? FileManager.default.removeItem(atPath: t) }
                saveLibrary(all.filter { $0.id != id })
            }
        case "openFolder":
            try? FileManager.default.createDirectory(at: VideoDownloader.folder, withIntermediateDirectories: true)
            NSWorkspace.shared.open(VideoDownloader.folder)
        default: return reply(nil, "Unknown call.")
        }
        changed()
        reply(snapshot, nil)
    }

    // MARK: sfwb://offline/<id>

    static func offlinePage(_ title: String, _ id: String) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8"><title>\(esc(title))</title><style>
        html, body { margin: 0; height: 100%; background: #000; } video { display: block; width: 100%; height: 100%; }
        </style></head><body><video src="/\(id)/video" controls autoplay></video></body></html>
        """
    }
    /// A Range header against `size` bytes: first and last byte, or nil for the whole file.
    static func byteRange(_ header: String?, _ size: Int) -> (Int, Int)? {
        guard let h = header?.trimmingCharacters(in: .whitespaces), h.hasPrefix("bytes="), size > 0 else { return nil }
        let parts = h.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, !(parts[0].isEmpty && parts[1].isEmpty) else { return nil }
        let a = Int(parts[0]), b = Int(parts[1])
        if !parts[0].isEmpty && a == nil || !parts[1].isEmpty && b == nil { return nil }
        let start: Int = a ?? max(0, size - (b ?? 0))
        let end: Int = a != nil && b != nil ? min(b!, size - 1) : size - 1
        return start <= end ? (start, end) : nil
    }
    static let types = ["mp4": "video/mp4", "m4v": "video/mp4", "m4a": "audio/mp4", "webm": "video/webm", "mkv": "video/x-matroska",
                        "mp3": "audio/mpeg", "ogg": "audio/ogg", "opus": "audio/ogg", "mov": "video/quicktime"]

    /// The page of a saved video, or (/<id>/video) the file, read from the disk in the range asked for. No network.
    func serve(_ t: WKURLSchemeTask) {
        guard let u = t.request.url else { return t.didFailWithError(URLError(.badURL)) }
        let parts = u.path.split(separator: "/").map(String.init)
        guard let v = library().first(where: { $0.id == parts.first }) else { return t.didFailWithError(URLError(.fileDoesNotExist)) }
        if parts.count < 2 || parts[1] != "video" {
            let headers = ["Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": VideoDownloader.offlineCSP]
            t.didReceive(HTTPURLResponse(url: u, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
            t.didReceive(Data(VideoDownloader.offlinePage(v.title, v.id).utf8))
            return t.didFinish()
        }
        let file = URL(fileURLWithPath: v.file)
        let size: Int = ((try? FileManager.default.attributesOfItem(atPath: v.file))?[.size] as? NSNumber)?.intValue ?? 0
        let range = VideoDownloader.byteRange(t.request.value(forHTTPHeaderField: "Range"), size)
        let start: Int = range?.0 ?? 0, end: Int = range?.1 ?? size - 1
        var headers = ["Content-Type": VideoDownloader.types[file.pathExtension.lowercased()] ?? "application/octet-stream",
                       "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1)]
        if range != nil { headers["Content-Range"] = "bytes \(start)-\(end)/\(size)" }
        t.didReceive(HTTPURLResponse(url: u, statusCode: range == nil ? 200 : 206, httpVersion: "HTTP/1.1", headerFields: headers)!)
        let key = ObjectIdentifier(t)
        serving.insert(key)
        DispatchQueue.global(qos: .userInitiated).async {
            let h = try? FileHandle(forReadingFrom: file)
            try? h?.seek(toOffset: UInt64(start))
            var left: Int = end - start + 1
            while left > 0, let chunk = h?.readData(ofLength: min(left, 1 << 20)), !chunk.isEmpty {
                left -= chunk.count
                var going = false
                DispatchQueue.main.sync {
                    going = self.serving.contains(key)
                    if going { t.didReceive(chunk) }
                }
                if !going { break }
            }
            try? h?.close()
            DispatchQueue.main.async { if self.serving.remove(key) != nil { t.didFinish() } }
        }
    }
    func stop(_ t: WKURLSchemeTask) { serving.remove(ObjectIdentifier(t)) }
}
