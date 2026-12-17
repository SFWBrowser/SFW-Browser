// Registers with Cloudflare WARP, starts the tunnel and checks through its SOCKS proxy that traffic leaves via WARP.
// SFWB_WIREPROXY=<path to wireproxy> (see tests/run-vpn-test.sh)
import Foundation

let defaults = UserDefaults(suiteName: "sfwb-vpn-test")!
let supportDir = URL(fileURLWithPath: CommandLine.arguments[1])
defaults.set("warp", forKey: "vpn")
defaults.set("adguard", forKey: "dns")

var finished = false
VPN.shared.restart { finished = true }
while !finished { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
print("status:", VPN.shared.status)

func curl(_ args: [String]) -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    p.arguments = ["-s", "-m", "20"] + args
    let out = Pipe()
    p.standardOutput = out
    try! p.run()
    p.waitUntilExit()
    return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}
var failures = 0
let trace = curl(["--socks5-hostname", "127.0.0.1:\(VPN.shared.socksPort)", "https://www.cloudflare.com/cdn-cgi/trace"])
let warp = trace.split(separator: "\n").first { $0.hasPrefix("warp=") } ?? "warp=?"
print(warp == "warp=on" ? "ok  " : "FAIL", "traffic goes through WARP: \(warp)"); if warp != "warp=on" { failures += 1 }
let ad = curl(["-o", "/dev/null", "-w", "%{http_code}", "--socks5-hostname", "127.0.0.1:\(VPN.shared.socksPort)", "https://ad.doubleclick.net/"])
print(ad == "000" ? "ok  " : "FAIL", "ad server blocked by AdGuard DNS inside the tunnel: \(ad)"); if ad != "000" { failures += 1 }
// The full chain the browser uses: secure-DNS proxy (looks names up, refuses blocked ones at once) then the tunnel.
DNSProxy.shared.apply()
let via = ["-x", "http://127.0.0.1:\(DNSProxy.shared.port)"]
let trace2 = curl(via + ["https://www.cloudflare.com/cdn-cgi/trace"])
let warp2 = trace2.split(separator: "\n").first { $0.hasPrefix("warp=") } ?? "warp=?"
print(warp2 == "warp=on" ? "ok  " : "FAIL", "through the DNS proxy, still via WARP: \(warp2)"); if warp2 != "warp=on" { failures += 1 }
let t0 = Date()
let ad2 = curl(via + ["-o", "/dev/null", "-w", "%{http_code}", "https://ad.doubleclick.net/"])
let secs = Date().timeIntervalSince(t0)
print(ad2 == "000" && secs < 5 ? "ok  " : "FAIL", "blocked ad server fails at once: \(ad2) in \(String(format: "%.1f", secs))s"); if ad2 != "000" || secs >= 5 { failures += 1 }
// A network that blocks WARP's usual port: the remembered endpoint doesn't answer, so it tries the others.
let wfile = supportDir.appendingPathComponent("warp.json")
var acct = try! JSONDecoder().decode(VPN.Account.self, from: Data(contentsOf: wfile))
acct.endpoint = acct.endpoint.split(separator: ":")[0] + ":9"
try! JSONEncoder().encode(acct).write(to: wfile)
finished = false
VPN.shared.restart { finished = true }
while !finished { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
let now = try! JSONDecoder().decode(VPN.Account.self, from: Data(contentsOf: wfile)).endpoint
let fellBack = VPN.shared.status.hasPrefix("Connected") && !now.hasSuffix(":9")
print(fellBack ? "ok  " : "FAIL", "a blocked endpoint falls back to another: \(VPN.shared.status), \(now)"); if !fellBack { failures += 1 }
VPN.shared.stop()
defaults.removePersistentDomain(forName: "sfwb-vpn-test")
exit(failures == 0 ? 0 : 1)
