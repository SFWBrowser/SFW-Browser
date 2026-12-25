// Checks plugins and Fast Downloads offline, against tests/range-server.py: manifests, plugins.json, the Plugins page,
// window.sfwb, aria2 (split, pause, resume, cancel, resume after a restart, cookies, holding for the VPN), falling back
// to the built-in downloader, the toolbar popup, and hiding every kind of window from screen sharing.
// Headless: the app may not become active, and its windows stay off screen, never ordered to the front.
// See tests/run-plugins-test.sh. Arguments: temporary folder, server port.
import Cocoa
import WebKit

// Stand-ins for what the files under test use from main.swift.
let tmp = URL(fileURLWithPath: CommandLine.arguments[1])
let port = CommandLine.arguments[2]
let supportDir = tmp.appendingPathComponent("data")
let defaults = UserDefaults(suiteName: "sfwb-plugins-test")!
let safariUA = "SFWB-Test-Default-UA"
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
        if case .success(let v) = r { out = v } else if case .failure(let e) = r { print("     js error:", e) }
        done = true
    }
    wait { done }
    return out
}
final class Loaded: NSObject, WKNavigationDelegate {
    var done = false
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { done = true }
}
func load(_ web: WKWebView, _ f: () -> Void) {
    let l = Loaded()
    web.navigationDelegate = l
    f()
    wait { l.done }
    web.navigationDelegate = nil
}
let shots = ProcessInfo.processInfo.environment["SHOTS"].map { URL(fileURLWithPath: $0) }
/// A picture of a web view of the test's own (its snapshot over the popover's background colour, as WebKit draws
/// the transparent popup without it).
func shoot(_ web: WKWebView, _ name: String) {
    guard let shots else { return }
    var done = false
    web.takeSnapshot(with: nil) { img, _ in
        defer { done = true }
        guard let img else { return }
        let out = NSImage(size: img.size, flipped: false) { r in
            web.effectiveAppearance.performAsCurrentDrawingAppearance { NSColor.windowBackgroundColor.setFill() }
            r.fill(); img.draw(in: r); return true
        }
        if let t = out.tiffRepresentation, let png = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]) {
            try? png.write(to: shots.appendingPathComponent(name + ".png"))
        }
    }
    wait { done }
}
func serverLog() -> [String] { ((try? String(contentsOf: tmp.appendingPathComponent("server.log"), encoding: .utf8)) ?? "").components(separatedBy: "\n") }
func file(_ name: String) -> Data? { try? Data(contentsOf: tmp.appendingPathComponent("www/" + name)) }
func downloaded(_ name: String) -> Data? { try? Data(contentsOf: downloadsFolder.appendingPathComponent(name)) }

try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
downloadsFolder = tmp.appendingPathComponent("Downloads")
try? FileManager.default.createDirectory(at: downloadsFolder, withIntermediateDirectories: true)
defaults.removePersistentDomain(forName: "sfwb-plugins-test")
defaults.set("off", forKey: "vpn")
defaults.set("system", forKey: "dns")
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
ScreenShare.install
// Headless: a window NSPopover puts on screen (it keeps them there) is fully transparent.
extension NSWindow {
    @objc func testOrder(_ place: NSWindow.OrderingMode, relativeTo other: Int) {
        if place != .out { alphaValue = 0 }
        testOrder(place, relativeTo: other)
    }
}
method_exchangeImplementations(class_getInstanceMethod(NSWindow.self, #selector(NSWindow.order(_:relativeTo:)))!,
                               class_getInstanceMethod(NSWindow.self, #selector(NSWindow.testOrder(_:relativeTo:)))!)
var prepared = false
Plugins.prepare { prepared = true }
wait { prepared }
let P = Plugins.shared
let fd = FastDownloads.shared
let base = "http://127.0.0.1:\(port)/f/"

// MARK: manifests
check(P.all.map(\.id).contains("fast-downloads"), "loads the bundled plugins: \(P.all.map(\.id))")
let bad = tmp.appendingPathComponent("bad")
func fake(_ folder: String, _ manifest: String) -> Plugin? {
    let d = bad.appendingPathComponent(folder)
    try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    try? manifest.write(to: d.appendingPathComponent("plugin.json"), atomically: true, encoding: .utf8)
    return Plugins.load(d)
}
check(fake("Upper", #"{"id":"Upper","name":"x"}"#) == nil, "refuses an id with capitals")
check(fake("one", #"{"id":"two","name":"x"}"#) == nil, "refuses an id that isn't the folder's name")
check(fake("third", #"{"id":"third","permissions":["downloads"]}"#) == nil, "refuses a third-party plugin asking for downloads")
check(fake("helper", #"{"id":"helper","helpers":{"x":{"mac":"x"}}}"#) == nil, "refuses a third-party plugin with a helper")
let ok = fake("ok", #"{"id":"ok","permissions":["storage"],"popup":"../ok/plugin.json"}"#)
check(ok != nil && ok?.file("../../data/plugins.json") == nil && ok?.file("/etc/hosts") == nil, "a plugin's files stay inside its folder")

// MARK: state
let id = FastDownloads.id
check(P.enabled(id), "Fast Downloads is on by default")
check(P.setting(id, "split") as? Int == 8 && P.setting(id, "torrents") as? Bool == false, "settings start at their defaults")
check(P.set(id, "split", "99") && P.setting(id, "split") as? Int == 16, "a number is held to its maximum")
check(P.set(id, "split", -3) && P.setting(id, "split") as? Int == 1, "and its minimum")
check(!P.set(id, "split", "abc") && !P.set(id, "nope", 1) && !P.set(id, "torrents", "yes"), "refuses bad values and unknown settings")
P.set(id, "split", 8)
let saved = (try? JSONSerialization.jsonObject(with: Data(contentsOf: supportDir.appendingPathComponent("plugins.json")))) as? [String: [String: Any]]
check((saved?[id]?["settings"] as? [String: Any])?["split"] as? Int == 8, "saved in plugins.json")
check(Plugins().setting(id, "split") as? Int == 8, "read back at the next launch")

// MARK: the Plugins page
let win = NSWindow(contentRect: NSRect(x: -10000, y: -10000, width: 820, height: 640), styleMask: [.titled, .closable], backing: .buffered, defer: false)
win.isReleasedWhenClosed = false
let cfg = WKWebViewConfiguration()
cfg.userContentController.add(P, name: "sfwbPlugins")
cfg.setURLSchemeHandler(InternalPages.shared, forURLScheme: "sfwb")
let page = WKWebView(frame: win.contentView!.bounds, configuration: cfg)
win.contentView = page
win.orderBack(nil)
load(page) { page.loadHTMLString(P.html(), baseURL: pluginsURL) }
let card = "document.querySelector('.card[data-id=\"fast-downloads\"]')"
check(js(page, "return \(card).querySelector('h2').textContent") as? String == "Fast Downloads", "the page shows a card per plugin")
check(js(page, "return \(card).querySelectorAll('.settings input').length") as? Int == 2, "with its settings")
shoot(page, "plugins-page")
fd.start()
check(wait { fd.running }, "aria2 starts with the plugin on \(fd.status)")
_ = js(page, "\(card).querySelector('.onoff').click()")
check(wait { !P.enabled(id) } && wait { !fd.running }, "the switch turns it off and stops aria2")
_ = js(page, "document.getElementById('only').click()")
check(wait { defaults.bool(forKey: "pluginsOnlyEnabled") } && js(page, "return getComputedStyle(\(card)).display") as? String == "none", "Show only enabled hides it")
_ = js(page, "document.getElementById('only').click(); \(card).querySelector('.onoff').click()")
check(wait { P.enabled(id) } && wait { fd.running }, "and on again starts aria2")
_ = js(page, "const i = document.getElementById('fast-downloads.split'); i.value = 4; i.dispatchEvent(new Event('change'))")
check(wait { P.setting(id, "split") as? Int == 4 }, "a number setting saves")
_ = js(page, "document.getElementById('fast-downloads.torrents').click()")
check(wait { win.attachedSheet != nil }, "turning torrents on warns first")
check((win.attachedSheet?.contentView?.subviews.compactMap { ($0 as? NSTextField)?.stringValue } ?? []).contains { $0.contains("see your real address") },
      "with the warning from the manifest")
if let s = win.attachedSheet { win.endSheet(s, returnCode: .alertSecondButtonReturn) }
wait(1) { false }
check(P.setting(id, "torrents") as? Bool == false && js(page, "return document.getElementById('fast-downloads.torrents').checked") as? Bool == false,
      "Cancel leaves it off")
_ = js(page, "document.getElementById('fast-downloads.torrents').click()")
wait { win.attachedSheet != nil }
if let s = win.attachedSheet { win.endSheet(s, returnCode: .alertFirstButtonReturn) }
check(wait { P.setting(id, "torrents") as? Bool == true }, "Turn On saves it")
P.set(id, "torrents", false)
P.set(id, "split", 8)
load(page) { page.loadHTMLString(P.html(), baseURL: URL(string: "https://example.test/")!) }
_ = js(page, "\(card).querySelector('.onoff').click()")
wait(1) { false }
check(P.enabled(id), "a website can't change plugins")

// MARK: aria2
check(wait { fd.running }, "aria2 runs")
func item(_ name: String) -> FastDownloads.Item? { fd.items.first { $0.name == name } }
func refresh() { var done = false; fd.poll { done = true }; wait { done } }
func until(_ name: String, _ timeout: Double = 20, _ cond: @escaping (FastDownloads.Item) -> Bool) -> Bool {
    wait(timeout) { refresh(); return item(name).map(cond) ?? false }
}
func call(_ name: String, _ gid: String) { var done = false; fd.call(name, ["id": gid]) { _, _ in done = true }; wait { done } }

fd.add(URL(string: base + "big.bin?rate=1500000")!)
check(until("big.bin") { $0.state == "complete" }, "a download completes")
check(downloaded("big.bin") == file("big.bin"), "with the right bytes")
let ranges = Set(serverLog().filter { $0.hasPrefix("GET /f/big.bin aria2") }.compactMap { $0.components(separatedBy: "range=bytes=").last?.split(separator: "-").first })
check(ranges.count >= 4, "split into parts: \(ranges.count) ranges")

fd.add(URL(string: base + "slow.bin?rate=60000")!)
check(until("slow.bin") { $0.state == "active" && $0.done > 0 }, "a slow download runs")
call("pause", item("slow.bin")!.id)
check(until("slow.bin") { $0.state == "paused" }, "pause")
let at = item("slow.bin")!.done
wait(1.5) { false }
check(until("slow.bin", 2) { $0.done == at }, "nothing moves while paused")
call("resume", item("slow.bin")!.id)
check(until("slow.bin") { $0.state == "active" && $0.done > at }, "resume")
let slowPath = item("slow.bin")!.paths.first ?? ""
call("cancel", item("slow.bin")!.id)
check(wait { refresh(); return item("slow.bin") == nil }, "cancel removes it")
check(!FileManager.default.fileExists(atPath: slowPath) && !FileManager.default.fileExists(atPath: slowPath + ".aria2"), "and its partial file")

fd.add(URL(string: base + "restart.bin?rate=150000")!)
check(until("restart.bin") { $0.done > 600_000 }, "another download runs")
fd.stopNow()
check(!fd.running && ((try? String(contentsOf: supportDir.appendingPathComponent("aria2.session"), encoding: .utf8)) ?? "").contains("restart.bin"),
      "quitting saves it in the session")
let before = serverLog().count
fd.start()
check(until("restart.bin", 40) { $0.state == "complete" }, "after a restart it carries on")
check(downloaded("restart.bin") == file("restart.bin"), "with the right bytes")
let again = serverLog()[before...].filter { $0.hasPrefix("GET /f/restart.bin aria2") }
check(!again.isEmpty && !again.contains { $0.contains("range=None") || $0.contains("range=bytes=0-") }, "fetching only what was missing: \(again)")

// A download WebKit starts goes to aria2 with the page's cookies, referrer and user agent.
let store = WKWebsiteDataStore.default().httpCookieStore
var set = 0
for p: [HTTPCookiePropertyKey: Any] in [[.domain: "127.0.0.1", .path: "/", .name: "session", .value: "yes"],
                                        [.domain: "other.test", .path: "/", .name: "other", .value: "1"],
                                        [.domain: "127.0.0.1", .path: "/", .name: "secure", .value: "1", .secure: "TRUE"]] {
    store.setCookie(HTTPCookie(properties: p)!) { set += 1 }
}
wait { set == 3 }
let dlWeb = WKWebView()
dlWeb.customUserAgent = "SFWB-Test-UA"
func webDownload(_ u: String, referer: String? = nil) {
    var r = URLRequest(url: URL(string: u)!)
    if let referer { r.setValue(referer, forHTTPHeaderField: "Referer") }
    var started = false
    dlWeb.startDownload(using: r) { d in Downloads.shared.track(d); started = true }
    wait { started }
}
let builtinBefore = Downloads.shared.items.count
webDownload(base + "signed.bin?need=cookie", referer: "http://127.0.0.1:\(port)/page")
check(until("signed.bin") { $0.state == "complete" } && downloaded("signed.bin") == file("signed.bin"), "a signed-in download through aria2")
let hit = serverLog().first { $0.hasPrefix("GET /f/signed.bin aria2") } ?? ""
check(hit.contains("cookie=session=yes ") && !hit.contains("other") && !hit.contains("secure"), "only the site's own cookies: \(hit)")
check(hit.contains("referer=http://127.0.0.1:\(port)/page") && hit.contains("ua=SFWB-Test-UA"), "with the referrer and user agent")
check(Downloads.shared.items.count == builtinBefore, "the built-in downloader didn't take it")
check(FastDownloads.referrer(from: URL(string: "https://a.test/x/y?q")!, to: URL(string: "https://b.test/f")!) == "https://a.test/"
      && FastDownloads.referrer(from: URL(string: "https://a.test/x")!, to: URL(string: "http://a.test/f")!) == nil,
      "a referrer to another site is only the origin, and none from https to http")

// Held while the VPN is chosen but down: nothing leaves; when it's up, through its proxy.
FastDownloads.route = { .held }
fd.routeChanged()
check(wait { fd.launched == .held && fd.running }, "aria2 restarts held")
fd.add(URL(string: "http://dl.test:\(port)/f/held.bin")!)
check(until("held.bin") { $0.state == "held" }, "a new download waits")
check(fd.snapshot["status"] as? String == FastDownloads.heldStatus, "and the popup says why")
wait(2) { false }
check(!serverLog().contains { $0.contains("held.bin") || $0.contains("dl.test") }, "nothing reached the network")
FastDownloads.route = { .proxy(UInt16(port)!) }
fd.routeChanged()
check(until("held.bin", 30) { $0.state == "complete" } && downloaded("held.bin") == file("held.bin"), "when the route is back it completes")
check(serverLog().contains { $0.hasPrefix("CONNECT dl.test:") }, "through the route's proxy")
FastDownloads.route = { .direct }
fd.routeChanged()
wait { fd.launched == .direct && fd.running }

// Magnet links and Tor.
let magnet = URL(string: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test")!
refresh()
let count = fd.items.count
check(fd.magnet(magnet), "a magnet link is taken while the plugin is on")
wait(1) { false }; refresh()
check(fd.items.count == count, "but does nothing with torrents off")
P.set(id, "torrents", true)
defaults.set("tor", forKey: "vpn")
check(fd.magnet(magnet) && fd.snapshot["status"] as? String == FastDownloads.torStatus, "never over Tor")
wait(1) { false }; refresh()
check(fd.items.count == count, "nothing added")
defaults.set("off", forKey: "vpn")
P.set(id, "torrents", false)

// Off: back to the built-in downloader.
P.setEnabled(id, false)
check(wait { !fd.running }, "off: aria2 stops")
webDownload(base + "builtin.bin")
check(Downloads.shared.items.count == builtinBefore + 1, "the built-in downloader takes downloads")
check(wait { Downloads.shared.items.last?.state == "Done" } && downloaded("builtin.bin") == file("builtin.bin"), "and finishes them")
check(!fd.magnet(magnet), "magnet links aren't taken")
check(!Downloads.shared.rows().contains("class=fd"), "the Downloads page lists no aria2 downloads")
P.setEnabled(id, true)

// A private tab's download stays with the built-in downloader: aria2.session would have the tab's cookies on the disk.
check(wait { fd.running }, "on again")
let hiddenCfg = WKWebViewConfiguration()
hiddenCfg.websiteDataStore = .nonPersistent()
let hiddenWeb = WKWebView(frame: .zero, configuration: hiddenCfg)
let fdBefore = fd.items.count, builtinNow = Downloads.shared.items.count
var hiddenStarted = false
hiddenWeb.startDownload(using: URLRequest(url: URL(string: base + "builtin.bin?private")!)) { d in Downloads.shared.track(d); hiddenStarted = true }
wait { hiddenStarted }
check(wait { Downloads.shared.items.count == builtinNow + 1 && Downloads.shared.items.last?.state == "Done" } && fd.items.count == fdBefore,
      "a private tab's download isn't Fast Downloads'")
check(wait { fd.running }, "on again")

// MARK: toolbar popup
P.setEnabled("video-plus", false)   // on by default; it has its own test (run-plus-test.sh)
let barWin = NSWindow(contentRect: NSRect(x: -10000, y: -9000, width: 420, height: 60), styleMask: [.titled], backing: .buffered, defer: false)
barWin.isReleasedWhenClosed = false
let bar = PluginBar()
bar.translatesAutoresizingMaskIntoConstraints = false
barWin.contentView!.addSubview(bar)
NSLayoutConstraint.activate([bar.trailingAnchor.constraint(equalTo: barWin.contentView!.trailingAnchor, constant: -20),
                             bar.centerYAnchor.constraint(equalTo: barWin.contentView!.centerYAnchor), bar.heightAnchor.constraint(equalToConstant: 22)])
barWin.orderBack(nil)
check(bar.buttons.map { $0.identifier?.rawValue } == [id], "the toolbar shows the plugin's icon")
fd.add(URL(string: base + "popup.bin?rate=100000")!)
until("popup.bin") { $0.state == "active" }
bar.buttons[0].performClick(nil)
let pop = { bar.popover(id) }
check(wait { pop()?.isShown == true }, "clicking it opens the popup")
let popup = pop()!.contentViewController as! PluginPopup
check(popup.view.window?.alphaValue == 0, "(the popup can't be seen)")
let keys = popup.web.layer?.animationKeys() ?? []
check(pop()!.animates && keys.contains("fade") && keys.contains("drop"), "growing out of the icon, its content dropping in: \(keys)")
check(js(popup.web, "return typeof webkit === 'undefined' || !webkit.messageHandlers || !webkit.messageHandlers.sfwbPlugin") as? Bool == true,
      "the popup page can't reach the host's handler")
check(js(popup.web, "return typeof sfwb.call") as? String == "function", "window.sfwb is there")
check((js(popup.web, "return await sfwb.settings.get()") as? [String: Any])?["split"] as? Int == 8, "sfwb.settings.get")
check((js(popup.web, "await sfwb.storage.set('k', {a: [1, 2]}); return await sfwb.storage.get('k')") as? [String: Any])?["a"] as? [Int] == [1, 2],
      "sfwb.storage keeps JSON")
check(js(popup.web, "try { await sfwb.call('nope'); return 'no' } catch (e) { return e.message }") as? String == "Unknown call.", "unknown calls fail")
let progress = "const p = document.querySelector('li[data-state=\"active\"] progress'); return p ? p.value : -1"
let p1 = js(popup.web, progress) as? Double ?? -1
check(p1 > 0, "the popup shows progress: \(p1)")
wait(2) { false }
let p2 = js(popup.web, progress) as? Double ?? -1
check(p2 > p1, "and it moves with the host's events: \(p2)")
wait(0.6) { false }
shoot(popup.web, "popup")
call("pause", item("popup.bin")!.id)
check(wait(5) { js(popup.web, "return !!document.querySelector('li[data-state=\"paused\"] button[data-kind=resume]')") as? Bool == true },
      "a paused download offers Resume")
_ = js(popup.web, "document.querySelector('li[data-state=\"paused\"] button[data-kind=resume]').click()")
check(until("popup.bin") { $0.state == "active" }, "and its button resumes it")
let rows = Downloads.shared.rows()
check(rows.contains("class=fd") && rows.contains("popup.bin") && rows.contains("Pause"), "the Downloads page lists aria2 downloads with their buttons")
call("cancel", item("popup.bin")!.id)
bar.closeAll()
check(pop()?.isShown == false, "panic closes the popup at once")
P.setEnabled(id, false)
check(bar.buttons.isEmpty && bar.isHidden, "turning the plugin off removes its icon")
P.setEnabled(id, true)
check(bar.buttons.count == 1, "and on brings it back")

// MARK: hiding from screen sharing
func mine() -> [NSWindow] { NSApp.windows.filter { $0.isVisible } }
ScreenShare.hidden = false
check(mine().allSatisfy { $0.sharingType == .readOnly }, "off: windows are shared as usual")
bar.buttons[0].performClick(nil)
wait { pop()?.isShown == true }
ScreenShare.hidden = true
check(mine().allSatisfy { $0.sharingType == .none } && popup.view.window?.sharingType == NSWindow.SharingType.none, "on: every open window and popover, at once")
let panel = NSPanel(contentRect: NSRect(x: -10000, y: -8500, width: 100, height: 60), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
win.addChildWindow(panel, ordered: .above)
panel.order(.above, relativeTo: win.windowNumber)
let later = NSWindow(contentRect: NSRect(x: -10000, y: -9500, width: 200, height: 100), styleMask: [.titled], backing: .buffered, defer: false)
later.isReleasedWhenClosed = false
later.orderBack(nil)
check(panel.sharingType == .none && later.sharingType == .none, "windows and panels opened later too")
let alert = NSAlert()
alert.messageText = "Sheet"
alert.beginSheetModal(for: later) { _ in }
check(wait { later.attachedSheet != nil } && later.attachedSheet?.sharingType == NSWindow.SharingType.none, "sheets")
later.endSheet(later.attachedSheet!)
// A modal alert would show (runModal always puts its window up): instead, runModal(for:) must be the app's own, which
// hides the window before running the original.
var where_ = Dl_info()
let imp = method_getImplementation(class_getInstanceMethod(NSApplication.self, #selector(NSApplication.runModal(for:)))!)
_ = dladdr(unsafeBitCast(imp, to: UnsafeRawPointer.self), &where_)
check(where_.dli_fname.map { String(cString: $0) } == CommandLine.arguments[0] || where_.dli_fname.map { String(cString: $0).hasSuffix("/plugins-test") } == true,
      "modal alerts go through the app's own runModal(for:)")
let info = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [])
    .filter { ($0[kCGWindowOwnerPID as String] as? Int32) == getpid() }
check(!info.isEmpty && info.allSatisfy { ($0[kCGWindowSharingState as String] as? Int) == 0 }, "the window server shares none of them (\(info.count) windows)")
/// How many of the app's windows a screenshot really shows. Neither the windows nor the window list can be asked: on macOS
/// 27.2 both keep an old answer once a window was hidden and shared again.
typealias Shoot = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
let shoot = unsafeBitCast(dlsym(dlopen(nil, RTLD_LAZY), "CGWindowListCreateImage"), to: Shoot.self)   // of the app's own windows: needs no permission
func seen() -> Int {
    let far = mine().filter { w in !NSScreen.screens.contains { $0.frame.intersects(w.frame) } }   // the others stay transparent and aren't asked
    far.forEach { $0.alphaValue = 1 }
    wait(0.4) { false }
    return far.filter { w in
        guard let i = shoot(.null, 8, UInt32(w.windowNumber), 1)?.takeRetainedValue() else { return false }
        let r = NSBitmapImageRep(cgImage: i)
        return stride(from: 4, to: i.width, by: 9).contains { (r.colorAt(x: $0, y: i.height / 2)?.alphaComponent ?? 0) > 0.05 }
    }.count
}
check(seen() == 0, "no screenshot shows one")
for round in 1...2 {
    ScreenShare.hidden = false
    check(seen() > 0, "off again: shared again (\(round))")
    ScreenShare.hidden = true
    check(seen() == 0, "on again: hidden again (\(round))")
}
ScreenShare.hidden = false

fd.stopNow()
defaults.removePersistentDomain(forName: "sfwb-plugins-test")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
