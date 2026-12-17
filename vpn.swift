// Built-in VPN for the browser's traffic only: Cloudflare WARP (free, no account) over WireGuard.
// A bundled wireproxy (userspace WireGuard, ISC licence) runs the tunnel and offers a local SOCKS5 proxy that WebKit uses.
import Foundation
import CryptoKit
import Network
import WebKit

extension Notification.Name { static let sfwbVPN = Notification.Name("sfwbVPN") }

enum VPNMode: String, CaseIterable {
    case warp, tor, off
    var title: String {
        switch self {
        case .warp: return "Cloudflare WARP — free, unlimited, no account"
        case .tor: return "Tor — free, most private, slower"
        case .off: return "Off (secure DNS only)"
        }
    }
}

final class VPN {
    static let shared = VPN()
    private var process: Process?
    private(set) var socksPort: UInt16 = 0
    private(set) var status = "Off"
    private var stopping = false

    var mode: VPNMode {
        get { VPNMode(rawValue: defaults.string(forKey: "vpn") ?? "") ?? .warp }
        set { defaults.set(newValue.rawValue, forKey: "vpn"); restart {} }
    }
    var running: Bool { process?.isRunning == true && socksPort != 0 }

    static let torBinary = ProcessInfo.processInfo.environment["SFWB_TOR"].map(URL.init(fileURLWithPath:)) ?? Bundle.main.url(forAuxiliaryExecutable: "tor")
    static let binary = ProcessInfo.processInfo.environment["SFWB_WIREPROXY"].map(URL.init(fileURLWithPath:)) ?? Bundle.main.url(forAuxiliaryExecutable: "wireproxy")
    private var dir: URL { supportDir }

    /// Starts the tunnel for the chosen mode, then points the browser at it (or back at secure DNS).
    func restart(_ ready: @escaping () -> Void) {
        stop()
        let mode = self.mode
        guard mode != .off else { status = "Off"; NetworkRoute.apply(); changed(); return ready() }
        status = mode == .tor ? "Connecting to Tor (can take up to a minute)…" : "Connecting…"
        changed()
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { mode == .tor ? try self.startTor() : try self.startWARP() }
            DispatchQueue.main.async {
                switch result {
                case .success: self.status = mode == .tor ? "Connected through Tor" : "Connected through Cloudflare WARP"
                case .failure(let e): self.status = "Not connected: \(e.localizedDescription) Using secure DNS instead."; self.stop()
                }
                NetworkRoute.apply()
                self.changed()
                ready()
            }
        }
    }

    func stop() {
        stopping = true
        process?.terminate()
        process = nil
        socksPort = 0
        stopping = false
    }

    private func changed() { NotificationCenter.default.post(name: .sfwbVPN, object: nil) }

    // MARK: WARP

    struct Account: Codable { var privateKey: String; var address4: String; var address6: String; var peerKey: String; var endpoint: String }

    /// Where to reach WARP: the address it gave, then the other ports and addresses its apps fall back to (some networks
    /// block UDP 2408). The one that worked is remembered.
    static let warpPorts = [2408, 500, 1701, 4500, 854]
    static let warpHosts = ["162.159.192.1", "162.159.193.1", "188.114.97.1"]

    private func startWARP() throws {
        guard let bin = VPN.binary, FileManager.default.isExecutableFile(atPath: bin.path) else { throw VPNError("the VPN component is missing.") }
        var account = try warpAccount()
        let host = account.endpoint.split(separator: ":").first.map(String.init) ?? "162.159.192.1"
        var tries = [account.endpoint]
        for e in VPN.warpPorts.map({ "\(host):\($0)" }) + VPN.warpHosts.map({ "\($0):2408" }) where !tries.contains(e) { tries.append(e) }
        for endpoint in tries {
            guard let port = try tryWARP(bin, account, endpoint) else { continue }
            if endpoint != account.endpoint {
                account.endpoint = endpoint
                let file = dir.appendingPathComponent("warp.json")
                try? JSONEncoder().encode(account).write(to: file, options: .atomic)
                try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            }
            socksPort = port
            return
        }
        throw VPNError("Cloudflare WARP didn't answer (this network may block it).")
    }

    /// One endpoint: ready once a ping to 1.1.1.1 comes back through the tunnel (wireproxy's /readyz with CheckAlive;
    /// without CheckAlive it always says ready). Returns the SOCKS port, or nil after 4 seconds.
    private func tryWARP(_ bin: URL, _ account: Account, _ endpoint: String) throws -> UInt16? {
        let port = try VPN.freePort(), info = try VPN.freePort()
        let dns = DNSChoice.current.addresses.first ?? "1.1.1.1"
        let conf = """
        [Interface]
        PrivateKey = \(account.privateKey)
        Address = \(account.address4)/32
        Address = \(account.address6)/128
        DNS = \(dns)
        MTU = 1280
        CheckAlive = 1.1.1.1
        CheckAliveInterval = 3

        [Peer]
        PublicKey = \(account.peerKey)
        AllowedIPs = 0.0.0.0/0, ::/0
        Endpoint = \(endpoint)
        PersistentKeepalive = 25

        [Socks5]
        BindAddress = 127.0.0.1:\(port)
        """
        let file = dir.appendingPathComponent("warp.conf")
        try conf.write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)

        let p = try launch(bin, ["-s", "-c", file.path, "-i", "127.0.0.1:\(info)"])
        let deadline = Date().addingTimeInterval(4)
        while Date() < deadline {
            if !p.isRunning { throw VPNError("the tunnel stopped.") }
            if VPN.httpStatus("http://127.0.0.1:\(info)/readyz") == 200 { watch(p, info: info); return port }
            Thread.sleep(forTimeInterval: 0.25)
        }
        if process === p { process = nil }   // so its end isn't taken for a dropped tunnel
        p.terminate()
        return nil
    }

    /// While connected: when pings through the tunnel stop for about 30 seconds, connect again.
    private func watch(_ p: Process, info: UInt16) {
        DispatchQueue.main.async {
            var misses = 0
            Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { t in
                guard self.process === p else { return t.invalidate() }
                DispatchQueue.global().async {
                    let ok = VPN.httpStatus("http://127.0.0.1:\(info)/readyz") == 200
                    DispatchQueue.main.async {
                        misses = ok ? 0 : misses + 1
                        if misses >= 3, self.process === p { t.invalidate(); self.status = "Reconnecting…"; self.changed(); self.restart {} }
                    }
                }
            }
        }
    }

    // MARK: Tor

    private func startTor() throws {
        guard let bin = VPN.torBinary, FileManager.default.isExecutableFile(atPath: bin.path) else { throw VPNError("the Tor component is missing.") }
        let port = try VPN.freePort()
        let data = dir.appendingPathComponent("Tor")
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let log = dir.appendingPathComponent("tor.log")
        try? FileManager.default.removeItem(at: log)
        let p = try launch(bin, ["--SocksPort", "127.0.0.1:\(port)", "--DataDirectory", data.path, "--ClientOnly", "1",
                                 "--Log", "notice file \(log.path)", "--AvoidDiskWrites", "1"])
        // Ready when Tor reports "Bootstrapped 100%"; the first start builds its circuits, so allow a minute.
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            if !p.isRunning { throw VPNError("Tor stopped.") }
            if let t = try? String(contentsOf: log, encoding: .utf8), t.contains("Bootstrapped 100%") { socksPort = port; return }
            Thread.sleep(forTimeInterval: 0.5)
        }
        throw VPNError("Tor couldn't connect (it may be blocked on this network).")
    }

    /// Starts a helper through a small shell watchdog, so it ends with the app even if the app is killed.
    private func launch(_ bin: URL, _ args: [String]) throws -> Process {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        p.arguments = ["-c", "\"$0\" \"$@\" & W=$!; trap 'kill $W 2>/dev/null' EXIT INT TERM; "
                       + "while kill -0 $PPID 2>/dev/null && kill -0 $W 2>/dev/null; do sleep 1; done",
                       bin.path] + args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.stopping, self.process === p else { return }
                // The tunnel died on its own: say so, fall back to secure DNS, and try again shortly.
                self.process = nil
                self.socksPort = 0
                self.status = "Reconnecting…"
                NetworkRoute.apply()
                self.changed()
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { if self.mode != .off && self.process == nil { self.restart {} } }
            }
        }
        try p.run()
        process = p
        return p
    }

    /// The device registered with WARP on first use; kept in Application Support.
    private func warpAccount() throws -> Account {
        let file = dir.appendingPathComponent("warp.json")
        if let d = try? Data(contentsOf: file), let a = try? JSONDecoder().decode(Account.self, from: d) { return a }
        let key = Curve25519.KeyAgreement.PrivateKey()
        let body: [String: Any] = [
            "key": key.publicKey.rawRepresentation.base64EncodedString(), "install_id": "", "fcm_token": "",
            "tos": ISO8601DateFormatter().string(from: Date()), "model": "PC", "type": "Android", "locale": "en_US",
        ]
        var req = URLRequest(url: URL(string: "https://api.cloudflareclient.com/v0a2158/reg")!)
        req.httpMethod = "POST"
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        req.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        req.setValue("okhttp/3.12.1", forHTTPHeaderField: "User-Agent")
        req.setValue("a-6.30-3596", forHTTPHeaderField: "CF-Client-Version")
        let data = try VPN.send(req)
        guard let j = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let config = j["config"] as? [String: Any],
              let peer = (config["peers"] as? [[String: Any]])?.first, let peerKey = peer["public_key"] as? String,
              let addrs = (config["interface"] as? [String: Any])?["addresses"] as? [String: Any],
              let v4 = addrs["v4"] as? String, let v6 = addrs["v6"] as? String else {
            throw VPNError("Cloudflare WARP refused the registration.")
        }
        // The endpoint by address, so a network that blocks the name can't stop the tunnel.
        let ep = (peer["endpoint"] as? [String: Any])?["v4"] as? String
        let endpoint = ep.map { ($0.split(separator: ":").first.map(String.init) ?? "162.159.192.1") + ":2408" } ?? "162.159.192.1:2408"
        let a = Account(privateKey: key.rawRepresentation.base64EncodedString(), address4: v4, address6: v6, peerKey: peerKey, endpoint: endpoint)
        try JSONEncoder().encode(a).write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        return a
    }

    // MARK: helpers

    static func freePort() throws -> UInt16 {
        let s = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(s) }
        var a = sockaddr_in()
        a.sin_family = sa_family_t(AF_INET)
        a.sin_addr.s_addr = inet_addr("127.0.0.1")
        a.sin_port = 0
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        let ok = withUnsafeMutablePointer(to: &a) { p in
            p.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(s, $0, len) == 0 && getsockname(s, $0, &len) == 0 }
        }
        guard ok else { throw VPNError("no free port.") }
        return UInt16(bigEndian: a.sin_port)
    }

    static func send(_ req: URLRequest) throws -> Data {
        var out: Result<Data, Error> = .failure(VPNError("no answer."))
        let done = DispatchSemaphore(value: 0)
        let s = URLSession(configuration: .ephemeral)
        s.dataTask(with: req) { d, r, e in
            if let d, let code = (r as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) { out = .success(d) }
            else if let e { out = .failure(e) }
            else { out = .failure(VPNError("Cloudflare answered \((r as? HTTPURLResponse)?.statusCode ?? 0).")) }
            done.signal()
        }.resume()
        _ = done.wait(timeout: .now() + 20)
        return try out.get()
    }

    static func httpStatus(_ url: String) -> Int {
        var req = URLRequest(url: URL(string: url)!)
        req.timeoutInterval = 1
        var code = 0
        let done = DispatchSemaphore(value: 0)
        URLSession(configuration: .ephemeral).dataTask(with: req) { _, r, _ in code = (r as? HTTPURLResponse)?.statusCode ?? 0; done.signal() }.resume()
        _ = done.wait(timeout: .now() + 2)
        return code
    }
}

struct VPNError: LocalizedError {
    let errorDescription: String?
    init(_ s: String) { errorDescription = s }
}

/// Where the browser's traffic goes: through the VPN when it's up, else through the secure-DNS proxy, else straight out.
enum NetworkRoute {
    static func apply() {
        guard #available(macOS 14, *) else { return }
        let store = WKWebsiteDataStore.default()
        var c: ProxyConfiguration
        // Secure DNS on: the DNS proxy looks names up (blocked ones fail at once) and hands connections to the VPN when it's up.
        DNSProxy.shared.upstreamSOCKS = VPN.shared.running ? VPN.shared.socksPort : 0
        DNSProxy.shared.upstreamByName = VPN.shared.mode == .tor   // Tor looks names up at the exit, and reaches .onion sites
        if DNSProxy.shared.port != 0 {
            c = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: DNSProxy.shared.port)!))
        } else if VPN.shared.running {
            c = ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: VPN.shared.socksPort)!))
        } else {
            store.proxyConfigurations = []
            return
        }
        // This Mac's own servers and the local network stay direct.
        c.excludedDomains = ["localhost", "127.0.0.1", "::1", "local", "lan", "home.arpa"]
        store.proxyConfigurations = [c]
    }
}

/// WebRTC sends UDP straight out, around the proxy, and its STUN answer shows sites the real address. With the VPN on,
/// pages get no STUN or TURN servers: only local (mDNS-hidden) candidates are left.
/// ponytail: a page script, so a frame created without a document (about:blank) could reach the original; a WebKit
/// setting that turns UDP off would close that, if WebKit ever offers one publicly.
enum WebRTCGuard {
    static let source = """
    (() => {
      const P = window.RTCPeerConnection;
      if (!P) return;
      const strip = c => Object.assign({}, c, { iceServers: [] });
      class RTCPeerConnection extends P {
        constructor(c, ...rest) { super(strip(c), ...rest); }
        setConfiguration(c) { return super.setConfiguration(strip(c)); }
      }
      for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
        if (name in window) Object.defineProperty(window, name, { value: RTCPeerConnection, writable: false, configurable: false });
      }
    })();
    """
    /// Adds or removes the guard to match the VPN setting; for pages loaded from now on.
    static func apply(to c: WKUserContentController) {
        let on = VPN.shared.mode != .off
        let has = c.userScripts.contains { $0.source == source }
        guard on != has else { return }
        let others = c.userScripts.filter { $0.source != source }
        c.removeAllUserScripts()
        others.forEach(c.addUserScript)
        if on { c.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false)) }
    }
}
