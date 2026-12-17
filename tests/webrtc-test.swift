// With the VPN on, a page's WebRTC must not learn the real public address through STUN (WebRTCGuard in vpn.swift).
// Runs a page that gathers ICE candidates against Cloudflare's STUN server, without and with the guard.
import AppKit
import Network
import WebKit

let defaults = UserDefaults(suiteName: "sfwb-webrtc-test")!
let supportDir = URL(fileURLWithPath: CommandLine.arguments[1])
defaults.set("warp", forKey: "vpn")
_ = NSApplication.shared
var up = false
VPN.shared.restart { up = true }
while !up { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
print("status:", VPN.shared.status)

let page = """
<script>
const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] });
const seen = [];
pc.onicecandidate = e => e.candidate ? seen.push(e.candidate.candidate) : webkit.messageHandlers.done.postMessage(seen.join('\\n'));
pc.createDataChannel('x');
pc.createOffer().then(o => pc.setLocalDescription(o));
</script>
"""
final class Catch: NSObject, WKScriptMessageHandler {
    var result: String?
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { result = m.body as? String ?? "" }
}
func candidates(guarded: Bool) -> String {
    let store = WKWebsiteDataStore.nonPersistent()
    var proxy = ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: UInt16(VPN.shared.socksPort))!))
    proxy.excludedDomains = ["localhost", "127.0.0.1"]
    store.proxyConfigurations = [proxy]
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = store
    let h = Catch()
    cfg.userContentController.add(h, name: "done")
    if guarded { WebRTCGuard.apply(to: cfg.userContentController) }
    let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 100, height: 100), configuration: cfg)
    v.loadHTMLString(page, baseURL: URL(string: "http://localhost/"))
    let end = Date().addingTimeInterval(15)
    while h.result == nil && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
    return h.result ?? "(no answer)"
}
var failures = 0
let open = candidates(guarded: false), closed = candidates(guarded: true)
let check = { (ok: Bool, what: String) in print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
check(open.contains("typ srflx"), "without the guard, STUN finds the public address (the leak is real)")
check(!closed.contains("typ srflx") && !closed.contains("typ relay") && closed != "(no answer)", "with the guard, no public address: \(closed.split(separator: "\n").count) local candidate(s)")
VPN.shared.stop()
defaults.removePersistentDomain(forName: "sfwb-webrtc-test")
exit(failures == 0 ? 0 : 1)
