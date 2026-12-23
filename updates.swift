// Automatic updates. The newest release carries update.json: its version, and the name, size and SHA-256 of each file,
// signed (Ed25519) with a key that is on no server, so a file put in a release by someone else is never installed.
// scripts/publish-update.js makes it. The desktop app does the same in desktop/updates.js.
//
// Checked at launch and every 6 hours, over the pages' route (never around the VPN). A version found at launch installs
// at once and the browser opens again with its tabs, unless it's in use by then; any other waits for the next launch.
import Cocoa
import CryptoKit

extension Notification.Name { static let sfwbUpdate = Notification.Name("sfwbUpdate") }

struct UpdateFile: Codable, Equatable { let name: String, size: Int, sha256: String }
struct UpdateManifest: Codable {
    let version: String, files: [String: UpdateFile]

    private struct Signed: Codable { let signed: String, signature: String }
    /// The manifest in an update.json, if `key` signed it and it reads as one.
    static func read(_ data: Data, key: String) -> UpdateManifest? {
        guard data.count < 65_536, let s = try? JSONDecoder().decode(Signed.self, from: data),
              let raw = Data(base64Encoded: key), let pub = try? Curve25519.Signing.PublicKey(rawRepresentation: raw),
              let sig = Data(base64Encoded: s.signature), pub.isValidSignature(sig, for: Data(s.signed.utf8)),
              let m = try? JSONDecoder().decode(UpdateManifest.self, from: Data(s.signed.utf8)),
              m.version.range(of: #"^\d+\.\d+\.\d+$"#, options: .regularExpression) != nil,
              m.files.values.allSatisfy({ $0.name.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]*$"#, options: .regularExpression) != nil && $0.size > 0 }) else { return nil }
        return m
    }
    /// Whether version `a` is newer than `b`. A test build (0.6.1-test) comes before its release.
    static func newer(_ a: String, than b: String) -> Bool {
        func parts(_ v: String) -> [Int] {
            let n = v.split(separator: "-")[0].split(separator: ".").map { Int($0) ?? 0 }
            return (0..<3).map { $0 < n.count ? n[$0] : 0 } + [v.contains("-") ? 0 : 1]
        }
        return parts(b).lexicographicallyPrecedes(parts(a))
    }
}

final class Updates: NSObject {
    static let shared = Updates()
    // Variables for the tests.
    static var base = URL(string: "https://github.com/SFWBrowser/SFW-Browser/releases")!
    static var key = "SsMEjR5NSJhSq9crQEQlZ0LI3TcRw6jvMFWgbEyzNKg="
    static var folder = supportDir.appendingPathComponent("update")
    static var app = Bundle.main.bundleURL
    static var current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"

    static var automatic: Bool {
        get { defaults.object(forKey: "autoUpdate") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "autoUpdate"); shared.changed(); if newValue { shared.check() } }
    }
    /// The version an install was last tried for. It is cleared once that version runs; until then it isn't tried again by
    /// itself, so an install that keeps failing can't keep the browser from opening.
    private static var tried: String? {
        get { defaults.string(forKey: "updateTried") }
        set { defaults.set(newValue, forKey: "updateTried") }
    }

    enum State: Equatable { case idle, held, checking, latest, downloading(String), ready(String), failed(String) }
    private(set) var state = State.idle { didSet { if state != oldValue { changed() } } }
    private(set) var progress = 0.0
    private var busy = false, atLaunch = false, launched = Date(), used = false, declined = false
    private var monitor: Any?, timer: Timer?, watch: NSKeyValueObservation?
    /// Whether the browser may close and open again by itself now.
    var mayRestart: () -> Bool = { true }

    var status: String {
        switch state {
        case .idle: return "Version \(Updates.current)"
        case .held: return "Version \(Updates.current). Waiting for the VPN to connect."
        case .checking: return "Checking for updates…"
        case .latest: return "Version \(Updates.current) is the newest."
        case .downloading(let v): return "Downloading \(v): \(Int(progress * 100))%"
        case .ready(let v): return "\(v) is ready: it installs the next time the browser opens."
        case .failed(let why): return why
        }
    }
    private func changed() { NotificationCenter.default.post(name: .sfwbUpdate, object: nil) }

    // MARK: installing

    private static func version(of app: URL) -> String? {
        NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist"))?["CFBundleShortVersionString"] as? String
    }
    private static var staged: URL { folder.appendingPathComponent("SFW Browser.app") }
    /// The newer version that is downloaded, checked and waiting, if any.
    static var waiting: String? { version(of: staged).flatMap { UpdateManifest.newer($0, than: current) ? $0 : nil } }

    /// At launch, before any window: installs the version that's waiting. True when the browser is about to open again.
    static func installAtLaunch() -> Bool {
        if let t = tried, !UpdateManifest.newer(t, than: current) { tried = nil }
        guard automatic, let v = waiting, tried != v else { return false }
        return (try? install()) != nil
    }
    /// Puts the waiting version in this one's place, and opens it once this process is gone. The caller quits.
    static func install() throws {
        let fm = FileManager.default, old = folder.appendingPathComponent("old.app")
        tried = waiting
        guard !app.path.contains("/AppTranslocation/") else { throw CocoaError(.fileWriteNoPermission) }
        try? fm.removeItem(at: old)
        try fm.moveItem(at: app, to: old)
        do { try fm.moveItem(at: staged, to: app) } catch { try? fm.moveItem(at: old, to: app); throw error }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        // open fails (error -600) for a moment after an app has quit, so it's tried again.
        p.arguments = ["-c", "n=0; while kill -0 $1 2>/dev/null && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done; "
                           + "n=0; until /usr/bin/open \"$2\" 2>/dev/null || [ $n -ge 20 ]; do sleep 0.5; n=$((n+1)); done",
                       "sh", String(getpid()), app.path]
        try p.run()
    }
    @objc func restart() {
        do { try Updates.install(); NSApp.terminate(nil) } catch {
            state = .failed("The update couldn't replace the app (\(error.localizedDescription)). Move SFW Browser to your Applications folder, or download the new version from the website.")
        }
    }
    @objc func decline() { declined = true; changed() }

    // MARK: checking

    func start() {
        try? FileManager.default.removeItem(at: Updates.folder.appendingPathComponent("old.app"))
        if Updates.waiting == nil { try? FileManager.default.removeItem(at: Updates.folder) }
        launched = Date()
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .leftMouseDown, .rightMouseDown]) { [weak self] e in self?.used = true; return e }
        for n in [Notification.Name.sfwbRoute, .sfwbVPN] {
            NotificationCenter.default.addObserver(forName: n, object: nil, queue: .main) { [weak self] _ in if self?.state == .held { self?.check() } }
        }
        timer = Timer.scheduledTimer(withTimeInterval: 6 * 3600, repeats: true) { [weak self] _ in self?.atLaunch = false; if Updates.automatic { self?.check() } }
        timer?.tolerance = 600
        atLaunch = true
        if Updates.automatic { check() }
    }
    /// The note in the window: only for the update at launch, while it may still restart the browser.
    var note: String? {
        guard atLaunch, !declined, Updates.automatic, !used else { return nil }
        if case .downloading(let v) = state { return "Updating to \(v): \(Int(progress * 100))%" }
        return nil
    }

    func check() {
        guard !busy else { return }
        if let v = Updates.waiting { state = .ready(v) }   // a still newer one may replace it below
        guard let proxy = VideoDownloader.proxy(VideoDownloader.route()) else { if Updates.waiting == nil { state = .held }; return }
        let c = URLSessionConfiguration.ephemeral
        c.connectionProxyDictionary = VideoDownloader.proxyDictionary(proxy)
        c.timeoutIntervalForRequest = 30
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        let s = URLSession(configuration: c, delegate: nil, delegateQueue: .main)
        busy = true
        if Updates.waiting == nil { state = .checking }
        s.dataTask(with: Updates.base.appendingPathComponent("latest/download/update.json")) { [self] d, r, e in
            let code = (r as? HTTPURLResponse)?.statusCode ?? 0
            if code == 404 { return done(s, .latest) }   // the newest release's update.json isn't up yet
            guard e == nil, code == 200, let d else { return done(s, .failed("Couldn't check for updates: \(e?.localizedDescription ?? "the server answered \(code)").")) }
            guard let m = UpdateManifest.read(d, key: Updates.key) else { return done(s, .failed("The update isn't signed by SFW Browser, so it was ignored.")) }
            guard UpdateManifest.newer(m.version, than: Updates.waiting ?? Updates.current), let f = m.files["mac"] else { return done(s, .latest) }
            download(m.version, f, s)
        }.resume()
    }
    private func done(_ s: URLSession, _ new: State) {
        s.finishTasksAndInvalidate()
        watch = nil
        busy = false
        if let v = Updates.waiting { state = .ready(v) } else { state = new }
        guard case .ready(let v) = state, Updates.tried != v, Updates.automatic, atLaunch, !declined, !used, launched.timeIntervalSinceNow > -90, mayRestart() else { return }
        restart()
    }

    private func download(_ version: String, _ f: UpdateFile, _ s: URLSession) {
        progress = 0
        state = .downloading(version)
        let t = s.downloadTask(with: Updates.base.appendingPathComponent("download/v\(version)/\(f.name)")) { [self] tmp, r, e in
            let code = (r as? HTTPURLResponse)?.statusCode ?? 0
            guard e == nil, code == 200, let tmp else { return done(s, .failed("The update couldn't be downloaded: \(e?.localizedDescription ?? "the server answered \(code)").")) }
            let fm = FileManager.default, work = Updates.folder.appendingPathComponent("new"), zip = work.appendingPathComponent("update.zip")
            try? fm.removeItem(at: work)
            // The downloaded file is gone when this returns, so it's moved first.
            guard (try? fm.createDirectory(at: work, withIntermediateDirectories: true)) != nil, (try? fm.moveItem(at: tmp, to: zip)) != nil else {
                return done(s, .failed("The update couldn't be saved.")) }
            DispatchQueue.global(qos: .utility).async {
                let ok = Updates.unpack(zip, f, version, in: work)
                DispatchQueue.main.async {
                    if ok {
                        try? fm.removeItem(at: Updates.staged)
                        try? fm.moveItem(at: work.appendingPathComponent("SFW Browser.app"), to: Updates.staged)
                    }
                    try? fm.removeItem(at: work)
                    self.done(s, .failed("The update didn't pass its checks, so it was deleted."))
                }
            }
        }
        watch = t.progress.observe(\.fractionCompleted) { [weak self] p, _ in
            let v = p.fractionCompleted
            DispatchQueue.main.async { if let self, v - self.progress >= 0.01 { self.progress = v; self.changed() } }
        }
        t.resume()
    }
    /// The zip is the signed one, and holds this app, whole, in the version it should be.
    private static func unpack(_ zip: URL, _ f: UpdateFile, _ version: String, in work: URL) -> Bool {
        func run(_ tool: String, _ args: [String]) -> Bool {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: tool)
            p.arguments = args
            p.standardError = FileHandle.nullDevice
            guard (try? p.run()) != nil else { return false }
            p.waitUntilExit()
            return p.terminationStatus == 0
        }
        guard (try? FileManager.default.attributesOfItem(atPath: zip.path))?[.size] as? Int == f.size, VideoDownloader.sha256(zip) == f.sha256,
              run("/usr/bin/ditto", ["-x", "-k", zip.path, work.path]) else { return false }
        let new = work.appendingPathComponent("SFW Browser.app")
        let info = NSDictionary(contentsOf: new.appendingPathComponent("Contents/Info.plist"))
        _ = run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", new.path])
        return info?["CFBundleIdentifier"] as? String == Bundle.main.bundleIdentifier && Updates.version(of: new) == version
            && run("/usr/bin/codesign", ["--verify", "--deep", "--strict", new.path])
    }
}

/// The note at the bottom of the window while an update found at launch is on its way.
final class UpdateNote: NSVisualEffectView {
    private let label = NSTextField(labelWithString: "")
    init() {
        super.init(frame: .zero)
        material = .hudWindow
        state = .active
        wantsLayer = true
        layer?.cornerRadius = 8
        label.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        let later = NSButton(title: "Not Now", target: Updates.shared, action: #selector(Updates.decline))
        later.controlSize = .small
        later.toolTip = "It installs the next time the browser opens"
        let row = NSStackView(views: [label, later])
        row.edgeInsets = NSEdgeInsets(top: 6, left: 12, bottom: 6, right: 8)
        for v in [self, row] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false }
        addSubview(row)
        NSLayoutConstraint.activate([row.leadingAnchor.constraint(equalTo: leadingAnchor), row.trailingAnchor.constraint(equalTo: trailingAnchor),
                                     row.topAnchor.constraint(equalTo: topAnchor), row.bottomAnchor.constraint(equalTo: bottomAnchor)])
    }
    required init?(coder: NSCoder) { fatalError() }
    /// Shows the note over `root`, or takes it away.
    func update(in root: NSView?) {
        guard let text = Updates.shared.note, let root else { return removeFromSuperview() }
        label.stringValue = text
        guard superview !== root else { return }
        root.addSubview(self)
        NSLayoutConstraint.activate([centerXAnchor.constraint(equalTo: root.centerXAnchor), bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -14)])
    }
}
