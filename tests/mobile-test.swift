// Checks mobile sites with the app's own window (never shown): run-mobile-test.sh puts this in place of the app's start.
app.setActivationPolicy(.prohibited)
app.delegate = delegate   // it never runs, so it never launches
setvbuf(stdout, nil, _IONBF, 0)
guard supportDir.path.contains(CommandLine.arguments[1]) else { print("FAIL not in the test's folder: \(supportDir.path)"); exit(1) }
let base = CommandLine.arguments[2]
var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
@discardableResult
func wait(_ s: Double = 10, _ ok: () -> Bool) -> Bool { let end = Date().addingTimeInterval(s); while !ok() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }; return ok() }
func js(_ v: WKWebView, _ code: String) -> String {
    var r: String?
    v.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { r = (try? $0.get()).map { "\($0)" } ?? "error" }
    wait { r != nil }
    return r ?? "timeout"
}
/// What the site answered with: the page says which address it is and who asked.
func shows(_ v: WKWebView, _ what: String) -> Bool { wait { !v.isLoading && v.url != nil && js(v, "return document.body.innerText.trim()") == what } }
for (k, v) in ["vpn": "off", "dns": "system"] { defaults.set(v, forKey: k) }
defaults.set(false, forKey: "adblock")
NetworkRoute.apply()

let c = BrowserController(urls: [URL(string: base + "/site")!]), w = c.window!
delegate.controllers = [c]
w.setFrame(NSRect(x: 60, y: 100, width: 960, height: 620), display: false)
let first = c.web, key = NSMenuItem(title: "", action: #selector(BrowserController.toggleMobile), keyEquivalent: "")
func ticked() -> Bool { _ = c.validateMenuItem(key); return key.state == .on }
check(shows(first, "/site computer") && !first.isMobile && !ticked() && c.mobileButton.toolTip?.hasPrefix("Show the mobile site") == true, "a tab starts with the usual site")
c.mobileButton.performClick(nil)
check(shows(first, "/m/site phone"), "the button: the site sends its version for phones: \(js(first, "return document.body.innerText"))")
check(js(first, "return /iPhone.*Mobile/.test(navigator.userAgent)") == "1" && ticked() && c.mobileButton.toolTip?.hasPrefix("Show the desktop site") == true, "the page, the menu and the button say so")
check(w.frame.width == 430 && w.frame.minX == 60, "the window is as wide as a phone, and its left side stayed: \(w.frame)")
c.load(URL(string: base + "/other")!, in: first)
check(shows(first, "/other phone"), "it holds on the next page")

_ = js(first, "window.open('/popup'); return 1")
wait { c.tabs.count == 2 }
check(c.tabs.count == 2 && c.tabs[1].isMobile && shows(c.tabs[1], "/popup phone"), "a page's pop-up shows mobile sites too")
c.newTab()
c.load(URL(string: base + "/new")!, in: c.web)
check(shows(c.web, "/new computer") && !ticked(), "a new tab doesn't")

let kept = c.sessionTabs
delegate.saveSession()
check(Set(kept.mobile.map { kept.urls[$0] }) == [base + "/other", base + "/popup"] && defaults.array(forKey: "lastMobile") as? [Int] == kept.mobile, "which tabs are mobile is kept for the next launch: \(kept)")
let again = BrowserController(urls: kept.urls.compactMap(URL.init(string:)), selected: kept.selected ?? 0, mobile: Set(kept.mobile))
delegate.controllers.append(again)
check(zip(again.tabs, kept.urls).allSatisfy { v, u in shows(v, URL(string: u)!.path + (u.hasSuffix("/new") ? " computer" : " phone")) }, "and comes back, from the first request")
delegate.controllers.removeLast()

c.select(c.tabs.firstIndex(of: first)!)
check(ticked(), "back on the first tab, the button is on again")
c.load(URL(string: base + "/m/site")!, in: first)
_ = shows(first, "/m/site phone")
c.toggleMobile()
check(shows(first, "/site computer") && w.frame.width == 960 && w.frame.minX == 60, "off: the usual site and the old width: \(w.frame)")
c.toggleMobile(); _ = shows(first, "/m/site phone")
w.setFrame(NSRect(x: 60, y: 100, width: 520, height: 620), display: false)
c.toggleMobile(); _ = shows(first, "/site computer")
check(w.frame.width == 520, "a window resized meanwhile stays as it is")
c.toggleMobile(); _ = shows(first, "/m/site phone")
check(w.frame.width == 520, "and a small one keeps its width")
c.toggleMobile(); _ = shows(first, "/site computer")
if let s = NSScreen.main?.visibleFrame {
    w.setFrame(NSRect(x: s.maxX - 900, y: 100, width: 900, height: 500), display: false)
    c.toggleMobile()
    check(abs(w.frame.maxX - s.maxX) < 1 && w.frame.width == 430, "in the right corner of the screen, the right side stays")
    c.toggleMobile()
    check(abs(w.frame.maxX - s.maxX) < 1 && w.frame.width == 900, "also on the way back")
}
c.newPrivateTab(); c.toggleMobile()
c.load(URL(string: base + "/secret")!, in: c.web)
check(c.web.isPrivate && shows(c.web, "/secret phone"), "private tabs can show them too")
func plain(_ s: String) -> String { BrowserController.withoutDesktopMark(URL(string: s)!).absoluteString }
check(plain("https://www.youtube.com/watch?app=desktop&v=abc") == "https://www.youtube.com/watch?v=abc" && plain("https://www.youtube.com/?app=desktop") == "https://www.youtube.com/"
      && plain("https://notyoutube.com/?app=desktop") == "https://notyoutube.com/?app=desktop", "YouTube's desktop mark leaves the address, others' don't")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
