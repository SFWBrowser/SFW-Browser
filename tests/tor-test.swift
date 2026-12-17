// Starts Tor and checks with the Tor Project's own service that traffic leaves through Tor,
// directly and through the secure-DNS proxy. SFWB_TOR=<path to tor> (see tests/run-vpn-test.sh)
import Foundation

let defaults = UserDefaults(suiteName: "sfwb-tor-test")!
let supportDir = URL(fileURLWithPath: CommandLine.arguments[1])
defaults.set("tor", forKey: "vpn")
defaults.set("adguard", forKey: "dns")

var finished = false
VPN.shared.restart { finished = true }
while !finished { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
print("status:", VPN.shared.status)

func curl(_ args: [String]) -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    p.arguments = ["-s", "-m", "30"] + args
    let out = Pipe()
    p.standardOutput = out
    try! p.run()
    while p.isRunning { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}
var failures = 0
let direct = curl(["--socks5-hostname", "127.0.0.1:\(VPN.shared.socksPort)", "https://check.torproject.org/api/ip"])
print(direct.contains("\"IsTor\":true") ? "ok  " : "FAIL", "through Tor: \(direct)"); if !direct.contains("\"IsTor\":true") { failures += 1 }
DNSProxy.shared.apply()
let chained = curl(["-x", "http://127.0.0.1:\(DNSProxy.shared.port)", "https://check.torproject.org/api/ip"])
print(chained.contains("\"IsTor\":true") ? "ok  " : "FAIL", "through the DNS proxy, still Tor: \(chained)"); if !chained.contains("\"IsTor\":true") { failures += 1 }
VPN.shared.stop()
defaults.removePersistentDomain(forName: "sfwb-tor-test")
exit(failures == 0 ? 0 : 1)
