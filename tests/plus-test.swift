// Video+ player in the Mac app (videoplus.swift): which media the buttons work on (never another one), the floating
// buttons (click, drag, panic), going on where a video was left, intros, the next episode, speed, silence and noise. The
// same checks as desktop/test/plus.e2e.js. See tests/run-plus-test.sh. Arguments: temporary folder, server port.
import Cocoa
import WebKit

// Stand-ins for what the files under test use from main.swift.
let tmp = URL(fileURLWithPath: CommandLine.arguments[1])
let port = CommandLine.arguments[2]
let supportDir = tmp.appendingPathComponent("data")
let defaults = UserDefaults(suiteName: "sfwb-plus-test")!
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

try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
defaults.removePersistentDomain(forName: "sfwb-plus-test")
defaults.set("off", forKey: "vpn")
defaults.set("system", forKey: "dns")
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
DispatchQueue.main.asyncAfter(deadline: .now() + 150) { print("FAIL took too long"); exit(1) }
final class Off: NSWindow { override func constrainFrameRect(_ r: NSRect, to s: NSScreen?) -> NSRect { r } }
MediaButton.shift = 20000
let P = Plugins.shared, plus = VideoPlus.shared, id = VideoPlus.id
let base = "http://127.0.0.1:\(port)/f/"

/// A tab: a web view in a window of its own, off the screen and muted (the pages don't know).
var tabs: [WKWebView] = [], windows: [NSWindow] = [], muted = true
let privateStore = WKWebsiteDataStore.nonPersistent()
/// Off the screen, a page still counts as shown (WebKit stops the animations of one that isn't).
func counted(_ v: WKWebView) {
    let see = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
    typealias See = @convention(c) (AnyObject, Selector, Bool) -> Void
    unsafeBitCast(v.method(for: see), to: See.self)(v, see, false)
}
func tab(_ page: String, secret: Bool = false) -> WKWebView {
    let c = WKWebViewConfiguration()
    c.mediaTypesRequiringUserActionForPlayback = []
    c.websiteDataStore = secret ? privateStore : .default()
    let w = Off(contentRect: NSRect(x: -9000, y: -9000 + windows.count * 700, width: 800, height: 600), styleMask: .borderless, backing: .buffered, defer: false)
    w.isReleasedWhenClosed = false
    w.alphaValue = 0
    let v = WKWebView(frame: w.contentView!.bounds, configuration: c)
    let sel = NSSelectorFromString("_setPageMuted:")
    typealias Mute = @convention(c) (AnyObject, Selector, UInt) -> Void
    if muted { unsafeBitCast(v.method(for: sel), to: Mute.self)(v, sel, 1) }
    counted(v)
    w.contentView!.addSubview(v)
    w.orderFrontRegardless()
    guard !NSScreen.screens.contains(where: { $0.frame.intersects(w.frame) }) else { print("FAIL a window is on the screen"); exit(1) }
    plus.attach(v)
    tabs.append(v); windows.append(w)
    open(v, page)
    return v
}
func open(_ v: WKWebView, _ page: String) { load(v) { v.load(URLRequest(url: URL(string: base + page)!)) } }
func close(_ v: WKWebView) { v.pauseAllMediaPlayback(completionHandler: nil); plus.closed(v); v.removeFromSuperview(); tabs.removeAll { $0 === v } }
func num(_ v: WKWebView, _ code: String) -> Double { (js(v, "return " + code) as? NSNumber)?.doubleValue ?? .nan }
func yes(_ v: WKWebView, _ code: String) -> Bool { (js(v, "return !!(" + code + ")") as? Bool) == true }
func until(_ t: Double = 8, _ f: () -> Bool) -> Bool { wait(t, f) }
func click(_ v: WKWebView, _ x: CGFloat, _ y: CGFloat) {   // a real press, as far as the page can tell
    let p = NSPoint(x: x, y: v.bounds.height - y)
    for (t, f) in [(NSEvent.EventType.leftMouseDown, v.mouseDown), (.leftMouseUp, v.mouseUp)] {
        f(NSEvent.mouseEvent(with: t, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: v.window!.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!)
    }
}
func start(_ v: WKWebView) { _ = js(v, "v.onclick = () => { v.play() }; await new Promise(r => v.readyState > 2 ? r() : v.addEventListener('canplay', r, { once: true })); return 0"); click(v, 200, 100) }
func ask(_ name: String, _ args: [String: Any] = [:]) { var done = false; plus.call(name, args) { _, e in if let e { print("     call error:", e) }; done = true }; wait { done } }
func set(_ key: String, _ value: Any) { ask("set", ["key": key, "value": value]) }
var title: String? { plus.media?.web?.title }
let event = NSEvent.mouseEvent(with: .leftMouseDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
var pointer = NSPoint(x: 500, y: 400)
MediaButton.pointer = { pointer }
func press(_ b: String) { guard let x = plus.buttons[b] else { return check(false, "no button " + b) }; x.mouseDown(with: event); x.mouseUp(with: event) }
func pause(_ s: Double) { wait(s) { false } }

check(P.enabled(id), "on by default")
let film = tab("film.html")
VideoPlus.frontTab = { tabs.last }
check(!yes(film, "document.hidden"), "(the page counts as shown)")
check(until { num(film, "v.readyState") > 2 } && plus.media == nil, "a video that was not started is not in use")
check(plus.buttons.isEmpty, "no button until one is picked")

// MARK: the buttons
set("buttons", ["play", "back", "forward", "mute", "up", "down", "nonsense"])
check(plus.buttons.count == 6 && plus.buttons.values.allSatisfy { $0.panel.isVisible && $0.panel.level == .screenSaver && !$0.panel.canBecomeKey && $0.panel.styleMask.contains(.nonactivatingPanel) },
      "six buttons, each a panel of its own, on top and never taking the focus")
check(Set(plus.buttons.values.map { "\($0.panel.frame.origin)" }).count == 6, "side by side")
check(!NSScreen.screens.contains { s in plus.buttons.values.contains { $0.panel.frame.intersects(s.frame) } }, "(off the screen in this test)")
press("play"); pause(0.4)
check(yes(film, "v.paused"), "with no video in use, Play starts nothing")
start(film)
check(until { plus.media?.playing == true && title == "The film" }, "started by a click: now it is the one in use")
press("play")
check(until { yes(film, "v.paused") && plus.media?.playing == false }, "the button pauses it")
check(plus.buttons["play"]?.toolTip == "Play" || until { plus.buttons["play"]?.toolTip == "Play" }, "and offers to play")
press("play")
check(until { yes(film, "!v.paused") }, "and plays it")
_ = js(film, "v.currentTime = 100")
pause(0.3)
press("forward")
check(until { abs(num(film, "v.currentTime") - 110) < 2 }, "forward 10 seconds")
press("back")
check(until { abs(num(film, "v.currentTime") - 100) < 2.5 }, "back 10 seconds")
press("mute")
check(until { yes(film, "v.muted") && plus.buttons["mute"]?.toolTip == "Sound on" }, "mute, and the button says so")
press("mute"); press("down"); press("down"); press("up")
check(until { yes(film, "!v.muted") && abs(num(film, "v.volume") - 0.9) < 0.01 }, "sound on, two steps down, one up")

// MARK: never another media
let clip = tab("clip.html")
check(until { yes(clip, "!ad.paused && !silent.paused") }, "another tab, with an ad and a silent clip playing by themselves")
pause(0.5)
check(title == "The film", "the film stays the one in use")
press("play")
check(until { yes(film, "v.paused") } && yes(clip, "!ad.paused && !silent.paused"), "the button pauses the film, nothing else")
pause(0.3)
check(title == "The film", "and paused, it still is the one")
press("play")
check(until { yes(film, "!v.paused") }, "so Play plays the film")
let auto = tab("auto.html")
check(until { title == "Opened after" }, "a page opened for its video: that is the one now")
press("play")
check(until { yes(auto, "v.paused") } && yes(film, "!v.paused"), "only it is paused")
close(auto)
check(until { title == "The film" }, "its tab is closed: the film, still playing, is the one again")
press("play")
check(until { yes(film, "v.paused") } && yes(clip, "!ad.paused && !silent.paused"), "and it is what the button pauses")
let auto2 = tab("auto.html")
check(until { title == "Opened after" }, "(another page opened for its video)")
close(auto2); pause(0.5)
check(plus.media == nil, "closed with the film paused: none is in use")
press("play"); pause(0.4)
check(yes(film, "v.paused") && yes(clip, "!ad.paused && !silent.paused"), "and Play starts nothing")
close(clip)

// MARK: drag and panic
func at() -> NSPoint { let f = plus.buttons["play"]!.panel.frame.origin; return NSPoint(x: f.x + MediaButton.shift, y: f.y + MediaButton.shift) }
start(film)
check(until { plus.media?.playing == true }, "(the film again)")
let from = at()
plus.buttons["play"]!.mouseDown(with: event)
pointer.x -= 120; pointer.y += 80
plus.buttons["play"]!.mouseDragged(with: event)
plus.buttons["play"]!.mouseUp(with: event)
check(at() == NSPoint(x: from.x - 120, y: from.y + 80), "a button is dragged where wanted")
pause(0.3)
check(yes(film, "!v.paused"), "and dragging it presses nothing")
let placed = at()
VideoPlus.mayFloat = { false }
plus.hideButtons()
check(plus.buttons.isEmpty && !NSApp.windows.contains { $0.isVisible && $0 is NSPanel }, "the panic key takes the buttons away at once")
plus.showButtons()
check(plus.buttons.isEmpty, "and none comes back meanwhile")
VideoPlus.mayFloat = { true }
plus.showButtons()
check(plus.buttons.count == 6 && at() == placed, "after it they are back where they were")
P.setStorage(id, "places", ["play": ["x": 99999.0, "y": -99999.0]])
plus.hideButtons(); plus.showButtons()
let far = NSRect(origin: at(), size: NSSize(width: MediaButton.size, height: MediaButton.size))
check(NSScreen.screens.contains { $0.frame.contains(far) }, "one kept on a screen that is gone comes back on one")
set("opacity", 0.3); set("hover", 0.8)
let b = plus.buttons["back"]!
check(until { abs(b.panel.alphaValue - 0.3) < 0.01 }, "their opacity")
b.mouseEntered(with: event)
check(abs(b.panel.alphaValue - 0.8) < 0.01, "and the one under the pointer")
b.mouseExited(with: event)
if let shots {
    for (k, x) in plus.buttons { let v = x.panel.contentView!, r = v.bitmapImageRepForCachingDisplay(in: v.bounds)!; v.cacheDisplay(in: v.bounds, to: r); try? r.representation(using: .png, properties: [:])?.write(to: shots.appendingPathComponent("mac-plus-\(k).png")) }
}
set("buttons", ["play"])
check(plus.buttons.count == 1, "one left when the others are unpicked")

// MARK: going on where it was left
func left(_ v: WKWebView, _ t: Int) { _ = js(v, "v.currentTime = \(t)"); pause(0.4); _ = js(v, "v.pause()"); pause(0.3) }
left(film, 250)
open(film, "film.html?utm_source=x")
check(until { abs(num(film, "v.currentTime") - 248) < 1.5 }, "the same video goes on where it was left: \(num(film, "v.currentTime"))")
open(film, "film.html?t=5"); pause(0.6)
check(num(film, "v.currentTime") < 1, "not when the address names a time")
open(film, "film.html?e=2"); pause(0.6)
check(num(film, "v.currentTime") < 1, "nor for another address")
plus.save()
let kept = (try? String(contentsOf: supportDir.appendingPathComponent("watched.json"), encoding: .utf8)) ?? ""
check(kept.count > 20 && !kept.contains("127.0.0.1") && !kept.contains("film"), "the file names no site")
open(film, "film.html")
check(until { num(film, "v.currentTime") > 200 }, "(and again)")
start(film); check(until { plus.media?.playing == true }, "(playing)")
left(film, 595)
open(film, "film.html"); pause(0.6)
check(num(film, "v.currentTime") < 1, "a video seen to the end starts again")
start(film); _ = until { plus.media?.playing == true }
left(film, 300)
check(plus.watched.count == 1, "(kept)")
plus.forget()
open(film, "film.html"); pause(0.6)
check(num(film, "v.currentTime") < 1 && plus.watched.isEmpty, "Clear History forgets it")
let secret = tab("film.html", secret: true)
start(secret); check(until { plus.media?.web === secret }, "(a private tab)")
left(secret, 200)
check(plus.watched.isEmpty, "a private tab leaves nothing")
close(secret)
let N = { (s: String) in VideoPlus.nameOf(URL(string: s)) }
check(N("https://www.youtube.com/watch?v=a&t=5s&list=b") == N("https://m.youtube.com/watch?v=a") && N("https://youtube.com/watch?v=a") != N("https://youtube.com/watch?v=b"), "a YouTube video by its id")
check(N("https://x.test//a") != N("https://x.test//b") && N("https://x.test/a#x") == N("https://x.test/a") && N("https://x.test/#/a") != N("https://x.test/#/b") && N("file:///a") == nil, "addresses told apart")

// MARK: intros and episodes
open(film, "intro.html"); start(film)
check(until { yes(film, "window.n === 1 && v.currentTime > 89") }, "the site's Skip Intro button is pressed")
check(yes(film, "!window.wrong"), "only the one over the video")
open(film, "frame.html"); pause(0.5)
func inFrame(_ code: String) { plus.eachFrame { v, f in if !f.isMainFrame { v.evaluateJavaScript(code + ";0", in: f, in: VideoPlus.world) { _ in } } } }
inFrame("document.querySelector('video').play()")
check(until { title == "Player inside" && plus.media?.playing == true }, "a player in a frame from another site counts too")
press("play")
check(until { plus.media?.playing == false }, "and the button works on it")
press("play"); _ = until { plus.media?.playing == true }
inFrame("document.querySelector('video').currentTime = 599.5")
check(until { plus.media?.playing == false }, "it plays to its end")
pause(3)
check(film.title == "Player inside", "then the page stays: next episode is off by default")
set("next", true)
inFrame("{ const v = document.querySelector('video'); v.currentTime = 599; v.play() }")
check(until(9) { film.title == "Episode 2" }, "turned on, it goes to the next episode")

// MARK: speed
open(film, "film.html"); start(film); _ = until { plus.media?.playing == true }
ask("rate", ["rate": 1.5])
check(until { num(film, "v.playbackRate") == 1.5 }, "speed 1.5")
open(film, "auto.html")
check(until { num(film, "v.playbackRate") == 1.5 }, "kept for the next video in the tab")
pause(1.7); _ = js(film, "v.playbackRate = 2")
check(until { (plus.state["rate"] as? Double) == 2 }, "the site's own speed menu counts too")
ask("rate", ["rate": 1])
close(film)

// MARK: noise. WebKit hands over nothing of a muted page: this one is as good as silent by its volume. Silent parts are
// not skipped on the Mac (see VideoPlus.forPage).
muted = false
let talk = tab("gaps.html")
_ = js(talk, "v.volume = .0005")
set("silence", true)
start(talk)
check(until { plus.media?.playing == true }, "(a page with sound)")
pause(1)
check(plus.media?.sound == nil && num(talk, "v.playbackRate") == 1, "silent parts stay as they are on the Mac")
set("silence", false)
set("noise", 3)
check(until { plus.media?.sound == "ok" }, "noise removal: the sound can be worked on: \(plus.media?.sound ?? "nil")")
pause(1.5)   // WebKit stops for half a second when the sound is taken over, once
let t0 = num(talk, "v.currentTime"), at0 = Date(); pause(4)
let went = (num(talk, "v.currentTime") - t0) / Date().timeIntervalSince(at0)
check(abs(went - 1) < 0.05, String(format: "and it plays on evenly: %.2f", went))

// MARK: the panel
let popup = PluginPopup(P.plugin(id)!)
counted(popup.web)
let home = Off(contentRect: NSRect(x: -9000, y: 9000, width: 400, height: 600), styleMask: .borderless, backing: .buffered, defer: false)
home.isReleasedWhenClosed = false; home.alphaValue = 0
home.contentView = popup.view
home.setContentSize(popup.preferredContentSize)
home.orderFrontRegardless()
check(until { js(popup.web, "return document.getElementById('now')?.textContent") as? String == "Playing: Lecture" }, "the panel says what is in use")
let fit = js(popup.web, "return [document.documentElement.scrollHeight, innerHeight, document.documentElement.scrollWidth, innerWidth].join()") as? String ?? ""
let f = fit.split(separator: ",").compactMap { Int($0) }
check(f.count == 4 && f[0] <= f[1] && f[2] <= f[3], "all of it in view: \(fit)")
for (look, name) in [(NSAppearance.Name.darkAqua, "dark"), (.aqua, "light")] where shots != nil {
    popup.web.appearance = NSAppearance(named: look); pause(0.5)
    shoot(popup.web, "mac-plus-panel-" + name)
}
check(until { (js(popup.web, "return getComputedStyle(document.querySelector('[data-key=resume]')).backgroundColor") as? String) == "rgb(58, 142, 230)" }, "a switch that is on looks on")
check(js(popup.web, "const i = document.querySelector('[data-key=silence]'); return i.disabled && !i.checked && !document.getElementById('notYet').hidden") as? Bool == true, "skipping silent parts is off, and says why")
_ = js(popup.web, "document.querySelector('[data-id=forward]').click()")
check(until { plus.buttons.count == 2 }, "a button is picked in it")
_ = js(popup.web, "document.querySelector('#noise [data-value=\"2\"]').click(); document.querySelector('[data-key=next]').click()")
check(until { plus.prefs.noise == 2 && !plus.prefs.next }, "and the rest set")
check(VideoPlus.Prefs(P.storage(id, "prefs") as? [String: Any] ?? [:]) == plus.prefs, "all of it kept")

// MARK: off and on
P.setEnabled(id, false)
check(until { plus.buttons.isEmpty && plus.media == nil } && yes(talk, "!v.paused"), "turned off: the buttons go, the video plays on")
P.setEnabled(id, true)
check(until { title == "Lecture" && plus.prefs.noise == 2 && plus.buttons.count == 2 }, "on again, with the page open: as before")
_ = js(talk, "v.pause()")
close(talk)
check(plus.media == nil, "and gone with its tab")

defaults.removePersistentDomain(forName: "sfwb-plus-test")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
