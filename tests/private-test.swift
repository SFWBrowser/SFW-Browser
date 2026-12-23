// Checks private tabs with the app's own window (never shown): run-private-test.sh puts this in place of the app's start.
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
func loaded(_ v: WKWebView, _ path: String) { wait { !v.isLoading && v.url?.path == path } }
for (k, v) in ["vpn": "off", "dns": "system"] { defaults.set(v, forKey: k) }
defaults.set(false, forKey: "adblock")
NetworkRoute.apply()

let c = BrowserController(urls: [URL(string: base + "/set?normal")!])
delegate.controllers = [c]
loaded(c.web, "/set")
let normal = c.web
c.newPrivateTab()
let p = c.web
check(p.isPrivate && !normal.isPrivate && c.tabs.count == 2 && c.tabTitle(p) == "Private Tab" && c.urlField.placeholderString?.hasPrefix("Private tab") == true, "a private tab opens next to the others")
c.load(URL(string: base + "/secret")!, in: p)
loaded(p, "/secret")
check(js(p, "return document.body.innerText") == "cookies: none", "it doesn't see the other tabs' cookies")
c.load(URL(string: base + "/set?hidden")!, in: p)
loaded(p, "/set")
c.load(URL(string: base + "/show")!, in: p)
loaded(p, "/show")
check(js(p, "localStorage.setItem('a', '1'); return document.body.innerText") == "cookies: who=hidden", "it keeps its own while it's open")
c.load(URL(string: base + "/show")!, in: normal)
loaded(normal, "/show")
check(js(normal, "return document.body.innerText + ' ' + localStorage.getItem('a')") == "cookies: who=normal <null>" || js(normal, "return document.body.innerText + ' ' + localStorage.getItem('a')") == "cookies: who=normal null", "and the other tabs don't see them")
check(!History.shared.entries.contains { $0.url.contains("secret") } && History.shared.entries.contains { $0.url.contains("/set?normal") }, "nothing in the history")
check(c.sessionTabs.urls == [base + "/show"], "nor among the tabs that open next time: \(c.sessionTabs.urls)")

_ = js(p, "window.open('/popup'); return 1")
wait { c.tabs.count == 3 }
let popup = c.tabs.first { $0 !== p && $0 !== normal }
check(popup?.isPrivate == true, "a page's pop-up is private too")
if let popup { loaded(popup, "/popup"); check(js(popup, "return document.body.innerText") == "cookies: who=hidden", "with the same cookies") }

// The route: the same as the other tabs', from the start and as it changes.
if #available(macOS 14, *) {
    func same() -> Bool { "\(NetworkRoute.privateStore!.proxyConfigurations)" == "\(WKWebsiteDataStore.default().proxyConfigurations)" }
    check(same() && WKWebsiteDataStore.default().proxyConfigurations.isEmpty, "VPN off: direct, like the others")
    defaults.set("warp", forKey: "vpn")   // chosen, not started: pages are held
    NetworkRoute.apply()
    check(NetworkRoute.privateStore!.proxyConfigurations.count == 1 && same(), "VPN down: held at the same dead end")
    c.closePrivateTabs()
    c.newPrivateTab()
    check(NetworkRoute.privateStore!.proxyConfigurations.count == 1 && same(), "a private tab opened then is held from the start")
    defaults.set("off", forKey: "vpn")
    NetworkRoute.apply()
    check(NetworkRoute.privateStore!.proxyConfigurations.isEmpty, "VPN off again: released")
}
let q = c.tabs.first(where: \.isPrivate)!
c.load(URL(string: base + "/show")!, in: q)
loaded(q, "/show")
check(js(q, "return document.body.innerText + ' ' + (localStorage.getItem('a') ?? 'empty')") == "cookies: none empty", "after the last one closed, a new one starts empty")
c.closePrivateTabs()
check(c.tabs == [normal] && NetworkRoute.privateStore == nil && delegate.closedTabs.isEmpty, "closed: nothing to reopen, nothing kept")
c.newPrivateTab()
c.closeTab(0)
check(delegate.closedTabs.count == 1, "a normal tab can still be reopened")
c.closePrivateTabs()
check(c.tabs.count == 1 && !c.web.isPrivate && c.web.url == nil, "with only private tabs, closing them leaves an empty tab")
check(NSApp.windows.allSatisfy { !$0.isVisible }, "no window was shown")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
