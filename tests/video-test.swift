// Checks Video Downloader offline, against tests/range-server.py: off by default; turned on, its helpers are downloaded
// first (progress, cancel, a changed archive refused, held while the VPN is down and then fetched through its proxy, a new
// pinned version fetched again) and run from Application Support; then the button over a playing video (only in its own script
// world), the quality menu from yt-dlp (a plain <video src> file, an HLS stream with two renditions), saving, pause,
// resume and cancel, the popup and the offline library (sfwb://offline/<id> plays from the disk), protected videos
// refused, holding while the VPN is down and going through its proxy when it's up, and turning the plugin off.
// Headless: the app may not become active, and its window stays off screen, never ordered to the front.
// See tests/run-video-test.sh. Arguments: temporary folder, server port.
import Cocoa
import WebKit

// Stand-ins for what the files under test use from main.swift.
let tmp = URL(fileURLWithPath: CommandLine.arguments[1])
let port = CommandLine.arguments[2]
let supportDir = tmp.appendingPathComponent("data")
let defaults = UserDefaults(suiteName: "sfwb-video-test")!
let safariUA = "SFWB-Test-UA"
let downloadsTitle = "Downloads"
func esc(_ s: String) -> String {
    s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: "\"", with: "&quot;")
}
extension Notification.Name { static let sfwbDownloads = Notification.Name("sfwbDownloads") }
final class SettingsController: NSWindowController { static let shared = SettingsController() }

setvbuf(stdout, nil, _IONBF, 0)
var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
@discardableResult
func wait(_ timeout: Double = 10, _ cond: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(timeout)
    while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    return cond()
}
func js(_ web: WKWebView, _ code: String, in world: WKContentWorld = .page) -> Any? {
    var out: Any?, done = false
    web.callAsyncJavaScript(code, arguments: [:], in: nil, in: world) { r in
        if case .success(let v) = r { out = v }
        done = true
    }
    wait { done }
    return out
}
final class Loaded: NSObject, WKNavigationDelegate {
    var done = false
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { done = true }
}
func load(_ web: WKWebView, _ u: URL) {
    let l = Loaded()
    web.navigationDelegate = l
    web.load(URLRequest(url: u))
    wait(15) { l.done }
    web.navigationDelegate = nil
}
func serverLog() -> [String] {
    ((try? String(contentsOf: tmp.appendingPathComponent("server.log"), encoding: .utf8)) ?? "").components(separatedBy: "\n").filter { !$0.isEmpty }
}
func sha(_ u: URL) -> Data? { try? Data(contentsOf: u) }
func front() -> String { NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "" }

try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
defaults.removePersistentDomain(forName: "sfwb-video-test")
defaults.set("off", forKey: "vpn")
defaults.set("system", forKey: "dns")
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
let frontBefore = front()
var prepared = false
Plugins.prepare { prepared = true }
wait { prepared }
let P = Plugins.shared
let V = VideoDownloader.shared
let id = VideoDownloader.id
let base = "http://127.0.0.1:\(port)/f/"
P.setEnabled(FastDownloads.id, false)

let fm = FileManager.default
check(P.all.map(\.id).contains(id) && !P.enabled(id) && !V.enabled, "Video Downloader is there and off by default")
check(VideoDownloader.helpersRoot.path.hasPrefix(supportDir.path) && !fm.fileExists(atPath: VideoDownloader.helpersRoot.path), "nothing of it is downloaded")

// A tab: off screen, never in front.
let win = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 820, height: 560), styleMask: [.borderless], backing: .buffered, defer: false)
win.isReleasedWhenClosed = false
let cfg = WKWebViewConfiguration()
cfg.mediaTypesRequiringUserActionForPlayback = []
cfg.setURLSchemeHandler(InternalPages.shared, forURLScheme: "sfwb")
let web = WKWebView(frame: win.contentView!.bounds, configuration: cfg)
web.customUserAgent = safariUA
V.attach(web)
win.contentView = web
win.orderBack(nil)
VideoDownloader.openTab = { u in load(web, u) }
let W = VideoDownloader.world
func iso(_ code: String) -> Any? { js(web, code, in: W) }
func menu() -> String { iso("return [...__sfwbVideo.root.getElementById('m').children].map(e => e.textContent).join('|')") as? String ?? "" }
func options() -> String {
    wait(30) { let m = menu(); return !m.isEmpty && !m.contains("Finding") }
    return menu()
}
func choose(_ label: String) { _ = iso("[...__sfwbVideo.root.querySelectorAll('.o')].find(b => b.textContent === '\(label)').click()") }
/// Loads a page, waits for its video to play, points at it and clicks the button.
func openMenu(_ page: String) {
    load(web, URL(string: base + page)!)
    // Started: an off-screen web view doesn't move an HLS stream's clock on, though it plays.
    check(wait(20) { js(web, "return !v.paused && (v.currentTime > 0.2 || v.readyState >= 3)") as? Bool == true },
          "\(page): the video plays \(js(web, "return JSON.stringify({ p: v.paused, t: v.currentTime, s: v.currentSrc, e: v.error && v.error.code, r: v.readyState })") ?? "")")
    _ = iso("__sfwbVideo.at(340, 240)")
    check(iso("return !!__sfwbVideo.root && __sfwbVideo.root.host.style.display === 'block'") as? Bool == true, "\(page): pointing at it shows the button")
    let r = iso("const r = __sfwbVideo.root.getElementById('b').getBoundingClientRect(); return [r.right, r.top]") as? [Double] ?? []
    check(r.count == 2 && abs(r[0] - 650) < 4 && abs(r[1] - 70) < 4, "in the video's top-right corner: \(r)")
    _ = iso("__sfwbVideo.root.getElementById('b').click()")
}
func ytdlpRunning() -> Bool {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    p.arguments = ["-f", "yt-dlp_macos.*" + supportDir.path]
    p.standardOutput = FileHandle.nullDevice
    try? p.run(); p.waitUntilExit()
    return p.terminationStatus == 0
}
let library = VideoDownloader.folder

// MARK: turned on, its helpers are downloaded first
let pinned = VideoDownloader.archives
VideoDownloader.helpersBase = URL(string: base)!
func fetched(_ from: Int) -> [String] { serverLog()[from...].filter { $0.hasPrefix("GET") && $0.contains(".tar.gz") } }
func leftovers() -> [String] { ((try? fm.contentsOfDirectory(atPath: VideoDownloader.helpersRoot.path)) ?? []).filter { $0.hasPrefix(".download-") } }
func setupState() -> String { V.setupState?["state"] as? String ?? "" }
func setupText() -> String { V.setupState?["text"] as? String ?? "" }
// The Plugins page, open in a tab while it happens.
let pagesCfg = WKWebViewConfiguration()
pagesCfg.userContentController.add(P, name: "sfwbPlugins")
pagesCfg.setURLSchemeHandler(InternalPages.shared, forURLScheme: "sfwb")
let pluginsPage = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: pagesCfg)
V.attach(pluginsPage)
let loadedPage = Loaded()
pluginsPage.navigationDelegate = loadedPage
pluginsPage.loadHTMLString(P.html(), baseURL: pluginsURL)
wait { loadedPage.done }
let row = "document.querySelector('.card[data-id=\"video-downloader\"] .setup')"
func pageRow() -> String { js(pluginsPage, "const r = \(row); return r.hidden ? 'hidden' : r.querySelector('p').textContent + '|' + (r.querySelector('.act').hidden ? '' : r.querySelector('.act').textContent)") as? String ?? "" }
check(js(pluginsPage, "return document.querySelector('.card[data-id=\"video-downloader\"] .desc').textContent") as? String == P.plugin(id)?.summary
      && P.plugin(id)!.summary.contains("yt-dlp (Unlicense) and FFmpeg (LGPL)"), "the Plugins page says what it downloads and under which licences")

// An archive changed on the way: refused and deleted.
var n = serverLog().count
VideoDownloader.archives = [pinned[0], VideoDownloader.Archive(name: "ffmpeg", file: "bad-ffmpeg.tar.gz", size: pinned[1].size, sha256: pinned[1].sha256, exe: "ffmpeg")]
_ = js(pluginsPage, "document.querySelector('.card[data-id=\"video-downloader\"] .onoff').click()")
check(wait { P.enabled(id) }, "the Plugins page turns it on")
check(wait(60) { setupState() == "error" }, "an archive that doesn't match its checksum fails the download: \(setupState())")
check(setupText() == "The download didn't match its checksum, so it was deleted. Try again later.", "with a clear message: \(setupText())")
check(fetched(n).count == 2 && leftovers().isEmpty && !fm.fileExists(atPath: VideoDownloader.helpersDir.path), "both were fetched, and nothing of them is kept")
check(!V.enabled, "it isn't active")
load(web, URL(string: base + "plain.html")!)
check(iso("return typeof window.__sfwbVideo") as? String == "undefined", "pages get no button")
check(wait { pageRow() == setupText() + "|Try Again" }, "the Plugins page shows the error with Try Again: \(pageRow())")
let popup = PluginPopup(P.plugin(id)!)
func pop(_ code: String) -> Any? { js(popup.web, code) }
check(wait { pop("return !document.getElementById('setup').hidden && document.getElementById('lists').hidden && !document.getElementById('setupRetry').hidden && document.getElementById('setupCancel').hidden && document.getElementById('setupText').textContent") as? String == setupText() },
      "so does the popup, instead of the library")

// Try Again, slowly: progress with the size, then Cancel.
VideoDownloader.archives = pinned
VideoDownloader.helpersBase = URL(string: "http://127.0.0.1:\(port)/s4000000/")!
n = serverLog().count
_ = pop("document.getElementById('setupRetry').click()")
check(wait { setupState() == "downloading" }, "Try Again in the popup downloads again")
check(wait(20) { (pop("return document.getElementById('setupText').textContent") as? String ?? "").range(of: #"^Downloading yt-dlp and FFmpeg: [1-9][\d.]* MB of 72\.9 MB$"#, options: .regularExpression) != nil
    && pop("return !document.getElementById('setupBar').hidden && document.getElementById('setupBar').value > 0") as? Bool == true },
      "the popup shows the size and the progress: \(pop("return document.getElementById('setupText').textContent") ?? "")")
check(wait { pageRow().hasPrefix("Downloading yt-dlp and FFmpeg: ") && pageRow().hasSuffix("|Cancel")
    && js(pluginsPage, "return \(row).querySelector('progress').value > 0") as? Bool == true }, "so does the Plugins page, with Cancel: \(pageRow())")
_ = pop("document.getElementById('setupCancel').click()")
check(wait { !P.enabled(id) && setupState() == "idle" }, "Cancel stops it and turns the plugin back off")
check(wait { leftovers().isEmpty } && !fm.fileExists(atPath: VideoDownloader.helpersDir.path), "and deletes what it fetched")
check(wait { pageRow() == "hidden" && js(pluginsPage, "return document.querySelector('.card[data-id=\"video-downloader\"] .onoff').checked") as? Bool == false },
      "the Plugins page shows it off")
wait(1) { false }
let sent = serverLog().filter { $0.hasPrefix("SENT /f/yt-dlp") }.last ?? ""
check(fetched(n).count == 1 && sent.split(separator: " ").last.flatMap { Int($0) }.map { $0 < pinned[0].size } == true, "the transfer stopped part way: \(sent)")

// The VPN on but down: it waits, fetching nothing; up, the download goes through its proxy (dl.test is known only there).
VideoDownloader.helpersBase = URL(string: "http://dl.test:\(port)/f/")!
VideoDownloader.route = { .held }
n = serverLog().count
P.setEnabled(id, true)
check(wait { setupState() == "held" } && setupText() == "Waiting for the VPN to connect: the download (72.9 MB) starts when it is up.", "with the VPN down it waits: \(setupText())")
check(wait { pageRow() == setupText() + "|Cancel" }, "the Plugins page says so")
wait(1.5) { false }
check(serverLog().count == n, "and fetches nothing, not even directly")
VideoDownloader.route = { .proxy(UInt16(port)!) }
NotificationCenter.default.post(name: .sfwbRoute, object: nil)
check(wait(60) { V.enabled }, "when the VPN is up it downloads, checks and installs them, and the plugin is active: \(setupState()) \(setupText())")
check(serverLog()[n...].filter { $0.hasPrefix("PROXY GET http://dl.test:\(port)/f/") && $0.contains(".tar.gz") }.count == 2, "through the VPN's proxy")
let dir = VideoDownloader.helpersDir
check(dir.path == supportDir.appendingPathComponent("helpers/video/2026.12.12-9.1").path, "into Application Support/SFW Browser/helpers/video/<version>: \(dir.path)")
check(["yt-dlp-LICENSE.txt", "ffmpeg-LICENSE.txt", "ffmpeg-SOURCE.txt"].allSatisfy { fm.fileExists(atPath: dir.appendingPathComponent($0).path) }, "with their licences")
check(fm.isExecutableFile(atPath: VideoDownloader.ytdlp!.path) && fm.isExecutableFile(atPath: VideoDownloader.ffmpeg!.path), "executable")
check(((try? fm.subpathsOfDirectory(atPath: dir.path)) ?? []).allSatisfy { getxattr(dir.appendingPathComponent($0).path, "com.apple.quarantine", nil, 0, 0, XATTR_NOFOLLOW) < 0 },
      "with no quarantine flag on anything")
check(leftovers().isEmpty, "and nothing left of the download")
func runs(_ u: URL, _ args: [String]) -> String {
    let p = Process(), out = Pipe()
    p.executableURL = u
    p.arguments = args
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    try? p.run()
    let text = String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    p.waitUntilExit()
    return p.terminationStatus == 0 ? text : ""
}
check(runs(VideoDownloader.ytdlp!, ["--version"]).hasPrefix("2026.12.12") && runs(VideoDownloader.ffmpeg!, ["-hide_banner", "-version"]).hasPrefix("ffmpeg version 9.1"),
      "both run from there on this Mac")
check(wait { pageRow() == "hidden" } && wait { pop("return document.getElementById('setup').hidden && !document.getElementById('lists').hidden") as? Bool == true },
      "the Plugins page and the popup show it ready")
VideoDownloader.route = { .direct }

// A new pinned version: downloaded again when it's turned on, and the old one goes.
P.setEnabled(id, false)
VideoDownloader.helpersVersion = "2026.12.13-9.1"
VideoDownloader.helpersBase = URL(string: base)!
n = serverLog().count
P.setEnabled(id, true)
check(wait(60) { V.enabled } && fetched(n).count == 2, "a new pinned version is downloaded again")
check(((try? fm.contentsOfDirectory(atPath: VideoDownloader.helpersRoot.path)) ?? []) == ["2026.12.13-9.1"], "and replaces the old one")

// MARK: the button and a plain video file
load(web, URL(string: base + "plain.html")!)
check(js(web, "return typeof window.__sfwbVideo === 'undefined' && typeof window.webkit?.messageHandlers?.sfwbVideo === 'undefined'") as? Bool == true,
      "the page itself sees nothing of the button script")
openMenu("plain.html")
check(js(web, "const h = document.querySelector('sfwb-video'); return !!h && h.shadowRoot === null") as? Bool == true, "the button is in a closed shadow root")
check(options() == "Best quality", "a plain video file: one choice, \(menu())")
choose("Best quality")
check(wait(30) { V.library().count == 1 }, "it is saved in the library")
let v1 = V.library().first
check(v1?.title.hasPrefix("Plain") == true && v1?.site == "127.0.0.1" && v1.map { URL(fileURLWithPath: $0.file).deletingLastPathComponent().standardizedFileURL.path == library.standardizedFileURL.path } == true,
      "with its title and site, in Movies/SFW Browser: \(v1?.file ?? "")")
check(v1.flatMap { sha(URL(fileURLWithPath: $0.file)) } == sha(tmp.appendingPathComponent("www/test.mp4")), "byte for byte")
check(serverLog().contains { $0.hasPrefix("GET /f/test.mp4") && $0.contains("ua=SFWB-Test-UA") }, "yt-dlp asked with the tab's user agent")

// MARK: HLS with two renditions
openMenu("hls.html")
check(options() == "Best (360p)|360p|180p", "an HLS stream: its qualities from yt-dlp, \(menu())")
choose("180p")
check(wait(40) { V.library().count == 2 }, "the chosen quality is saved")
let hlsFile = V.library().last?.file ?? ""
let probe = Process()
probe.executableURL = VideoDownloader.ffmpeg
probe.arguments = ["-hide_banner", "-i", hlsFile]
let errPipe = Pipe()
probe.standardError = errPipe
try? probe.run()
let info = String(decoding: errPipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
check(info.range(of: #"Video: h264.*320x180"#, options: .regularExpression) != nil && info.contains("Audio: aac") && hlsFile.hasSuffix(".mp4"),
      "as an MP4 at 320x180 with its sound")

// MARK: pause, resume, cancel from the popup
check(wait { js(popup.web, "return typeof sfwb === 'object' && !!document.getElementById('videos')") as? Bool == true }, "the popup loads")
openMenu("slow.html")
_ = options()
choose("360p")
check(wait(20) { js(popup.web, "return !!document.querySelector('li.job[data-state=active] progress')") as? Bool == true }, "the popup shows the download with a progress bar")
check(wait(20) { (js(popup.web, "return document.querySelector('li.job .meta')?.textContent") as? String ?? "").range(of: #"^360p, \d+% of [\d.]+ KB, [\d.]+ [KM]?B/s$"#, options: .regularExpression) != nil },
      "with quality, share, size and speed: \(js(popup.web, "return document.querySelector('li.job .meta')?.textContent") ?? "")")
_ = js(popup.web, "document.querySelector('li.job button[data-kind=pause]').click()")
check(wait { V.jobs.first?.state == "paused" && !ytdlpRunning() }, "pause from the popup stops yt-dlp")
func segments() -> Int { serverLog().filter { $0.hasPrefix("GET") && $0.contains(".ts") }.count }   // the page itself plays the MP4
let at = segments()
wait(1.5) { false }
check(segments() == at, "nothing is fetched while paused")
_ = js(popup.web, "document.querySelector('li.job button[data-kind=resume]').click()")
check(wait { V.jobs.first?.state == "active" && ytdlpRunning() }, "resume from the popup")
_ = js(popup.web, "document.querySelector('li.job button[data-kind=cancel]').click()")
check(wait { V.jobs.isEmpty && !ytdlpRunning() }, "cancel removes it and stops yt-dlp")
let partial = library.appendingPathComponent(".partial")
check(wait { ((try? FileManager.default.contentsOfDirectory(atPath: partial.path)) ?? []).isEmpty }, "and its parts")

// MARK: the library
check(wait { (js(popup.web, "return [...document.querySelectorAll('li.video .name')].map(n => n.textContent).join('|')") as? String ?? "").hasPrefix("HLS test") },
      "the popup lists the saved videos, newest first")
let before = serverLog().count
_ = js(popup.web, "document.querySelector('li.video[data-id=\"\(v1!.id)\"] button[data-kind=play]').click()")
check(wait { web.url?.absoluteString == "sfwb://offline/\(v1!.id)" }, "Play opens it at sfwb://offline/<id>")
check(wait(10) { js(web, "const o = document.querySelector('video'); o.muted = true; return o.currentTime > 0.3 && Math.abs(o.duration - 4) < 0.2") as? Bool == true },
      "where it plays from the disk: \(js(web, "const o = document.querySelector('video'); return JSON.stringify({ t: o.currentTime, d: o.duration, e: o.error && o.error.code })") ?? "")")
check(js(web, "const o = document.querySelector('video'); o.currentTime = 3.5; await new Promise(r => o.addEventListener('seeked', r, { once: true })); return true") as? Bool == true, "and seeks")
check(serverLog().count == before, "without the network")
_ = js(popup.web, "document.querySelector('li.video[data-id=\"\(v1!.id)\"] button[data-kind=delete]').click()")
wait(0.3) { false }
check(FileManager.default.fileExists(atPath: v1!.file) && js(popup.web, "return !!document.querySelector('button[data-armed]')") as? Bool == true, "Delete asks for a second click")
_ = js(popup.web, "document.querySelector('li.video[data-id=\"\(v1!.id)\"] button[data-kind=delete]').click()")
check(wait { !FileManager.default.fileExists(atPath: v1!.file) && V.library().count == 1 }, "and then deletes the file")

// MARK: protected videos
n = serverLog().count
openMenu("eme.html")
check(wait { menu() == VideoDownloader.protectedText }, "a video using Encrypted Media Extensions: \(menu())")
wait(1) { false }
check(!ytdlpRunning() && serverLog()[n...].filter { $0.hasPrefix("GET /f/eme.html") }.count == 1,
      "yt-dlp is never asked: only the browser fetched the page: \(serverLog()[n...].filter { $0.contains("eme.html") })")
func ask(_ url: String) -> [String: Any] {
    var out: [String: Any]?
    V.probe(URL(string: url)!, src: "", store: web.configuration.websiteDataStore, userAgent: safariUA) { out = $0 }
    wait(30) { out != nil }
    return out ?? [:]
}
check(ask(base + "drm.html")["protected"] as? Bool == true, "a stream yt-dlp reports as DRM is refused")
n = serverLog().count
check(ask("https://www.netflix.com/watch/1")["protected"] as? Bool == true && serverLog().count == n, "a known DRM site is refused at once")

// MARK: the VPN's route
VideoDownloader.route = { .held }
check(ask(base + "plain.html")["error"] as? String == VideoDownloader.heldText, "with the VPN on but down, the button finds nothing")
VideoDownloader.route = { .direct }
openMenu("plain.html")
_ = options()
_ = js(web, "v.removeAttribute('src'); v.load()")   // the page's own video stops fetching
VideoDownloader.route = { .held }
n = serverLog().count
choose("Best quality")
check(wait { V.jobs.first?.state == "held" }, "a new download is held")
check(V.snapshot["status"] as? String == VideoDownloader.heldText, "and the popup says why")
wait(1.5) { false }
check(serverLog().count == n && !ytdlpRunning(), "nothing is fetched, not even directly")
VideoDownloader.route = { .proxy(UInt16(port)!) }
NotificationCenter.default.post(name: .sfwbRoute, object: nil)
check(wait(30) { V.jobs.isEmpty && V.library().count == 2 }, "when the VPN is up it goes on and is saved")
check(serverLog()[n...].contains { $0.hasPrefix("PROXY GET http://127.0.0.1:\(port)/f/test.mp4") }, "through the VPN's proxy")
// A host only the proxy knows: reachable only through it.
let viaProxy = ask("http://dl.test:\(port)/f/plain.html")
check((viaProxy["options"] as? [[String: String]])?.first?["label"] == "Best quality" && serverLog().contains { $0.hasPrefix("PROXY GET http://dl.test:") },
      "yt-dlp looks pages up through it too")
VideoDownloader.route = { .direct }

// MARK: a player's own address
var own: [String: Any]?
V.probe(URL(string: base + "player.html")!, src: base + "player.txt", pageTitle: "Show: 11/12", store: web.configuration.websiteDataStore,
        userAgent: safariUA) { own = $0 }
wait(30) { own != nil }
let ownLabels = (own?["options"] as? [[String: String]] ?? []).compactMap { $0["label"] }
check(ownLabels == ["Best (360p)", "360p", "180p"], "a playlist refused to page visits is asked for as a player does: \(own ?? [:])")
_ = V.get(own?["token"] as? String ?? "", "180")
check(wait(40) { V.jobs.isEmpty && V.library().count == 3 }, "and saved")
let ownFile = V.library().last?.file ?? ""
check(ownFile.hasSuffix("/Show 11 12.mp4") && ((try? Data(contentsOf: URL(fileURLWithPath: ownFile)).count) ?? 0) > 10_000, "named after the page: \(ownFile)")
check(VideoDownloader.fileName(" ../A: \"B\"/C?\n | \u{DC}nl\u{FC} 11. B\u{F6}l\u{FC}m. ") == "A B C \u{DC}nl\u{FC} 11. B\u{F6}l\u{FC}m" && VideoDownloader.fileName("...") == nil, "a title makes a safe file name")

// MARK: turned off
openMenu("plain.html")
P.setEnabled(id, false)
check(wait { js(web, "return !document.querySelector('sfwb-video')") as? Bool == true }, "turned off, the button leaves the open page")
load(web, URL(string: base + "plain.html")!)
check(iso("return typeof window.__sfwbVideo") as? String == "undefined" && iso("return typeof window.webkit?.messageHandlers?.sfwbVideo") as? String == "undefined",
      "a page loaded now gets no button and no handler")
check(wait(3) { !ytdlpRunning() }, "no yt-dlp runs, not even a lookup that was under way")
let offline = "sfwb://offline/\(V.library().first!.id)"
load(web, URL(string: offline)!)
check(js(web, "return location.href") as? String != offline, "and the library isn't served")
n = serverLog().count
load(web, URL(string: base + "csp.html")!)
P.setEnabled(id, true)
check(wait { iso("return typeof window.__sfwbVideo") as? String == "object" }, "turned on again, a page already open gets the button")
_ = iso("__sfwbVideo.at(340, 240)")
check(iso("return getComputedStyle(__sfwbVideo.root.getElementById('b')).width") as? String == "34px", "drawn as it should where the page forbids inline styles")
P.setEnabled(id, false)
_ = wait { js(web, "return !document.querySelector('sfwb-video')") as? Bool == true }
P.setEnabled(id, true)
check(wait { iso("__sfwbVideo.at(340, 240); return __sfwbVideo.root?.host.style.display === 'block' && __sfwbVideo.root.host.isConnected") as? Bool == true },
      "off and on again without loading the page: it comes back")
_ = iso("__sfwbVideo.off(); __sfwbVideo.on()")
check(iso("return !document.querySelector('sfwb-video')") as? Bool == true, "a silent video doesn't bring it up by itself")
_ = js(web, "document.querySelector('video').muted = false")
check(wait { iso("return document.querySelector('sfwb-video')?.style.display === 'block'") as? Bool == true }, "one with sound does, with no pointer over it")
_ = js(web, "document.querySelector('video').muted = true")
load(web, URL(string: base + "plain.html")!)
check(iso("return typeof window.__sfwbVideo") as? String == "object" && fetched(n).isEmpty, "turned on again, pages get it back at once, with no download")

check(front() == frontBefore && !NSApp.isActive, "nothing came to the front: \(front())")
defaults.removePersistentDomain(forName: "sfwb-video-test")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
