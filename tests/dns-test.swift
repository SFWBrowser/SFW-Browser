// Starts the DNS proxy with AdGuard DNS and fetches through it with curl:
// a normal site must load, and an ad server that AdGuard DNS blocks must not.
import Foundation

let defaults = UserDefaults(suiteName: "sfwb-dns-test")!
let supportDir = FileManager.default.temporaryDirectory
defaults.set("adguard", forKey: "dns")
DNSProxy.shared.apply()
let port = DNSProxy.shared.port
print("proxy on port", port)

func fetch(_ url: String) -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    p.arguments = ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "15", "-x", "http://127.0.0.1:\(port)", url]
    let out = Pipe()
    p.standardOutput = out
    try! p.run()
    // Keep serving the proxy while curl runs.
    while p.isRunning { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}

var failures = 0
let ok = fetch("https://example.com/")
print(ok == "200" ? "ok  " : "FAIL", "example.com through the proxy: \(ok)"); if ok != "200" { failures += 1 }
let plain = fetch("http://example.com/")
print(plain == "200" ? "ok  " : "FAIL", "plain http through the proxy: \(plain)"); if plain != "200" { failures += 1 }
let ad = fetch("https://ad.doubleclick.net/")
print(ad == "000" ? "ok  " : "FAIL", "ad.doubleclick.net blocked by AdGuard DNS: \(ad)"); if ad != "000" { failures += 1 }
defaults.removePersistentDomain(forName: "sfwb-dns-test")
exit(failures == 0 ? 0 : 1)
