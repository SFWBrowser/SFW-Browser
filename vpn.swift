// Built-in VPN for the browser's traffic only: Cloudflare WARP (free, no account) over WireGuard.
// A bundled wireproxy (userspace WireGuard, ISC licence) runs the tunnel and offers a local SOCKS5 proxy that WebKit uses.
import Foundation
import CryptoKit
import Network
import WebKit

extension Notification.Name {
    static let sfwbVPN = Notification.Name("sfwbVPN")
    /// The pages' route changed: the VPN came up or went down, or the secure-DNS proxy moved.
    static let sfwbRoute = Notification.Name("sfwbRoute")
}

enum VPNMode: String, CaseIterable {
    case warp, tor, off
    var title: String {
        switch self {
        case .warp: return "Cloudflare WARP: free, unlimited, no account"
        case .tor: return "Tor: free, most private, slower"
        case .off: return "Off: no VPN"
        }
    }
}

final class VPN {
    static let shared = VPN()
    /// The running tunnel and its SOCKS port: set and cleared on the main thread only.
    private var process: Process?
    private(set) var socksPort: UInt16 = 0
    /// The tunnel's HTTP proxy, for helpers that speak only HTTP proxies (aria2): wireproxy's, or Tor's HTTPTunnelPort.
    private(set) var httpPort: UInt16 = 0
    private(set) var status = "Off"
    /// Each start gets a number; a start that a newer one has replaced drops its result and ends only its own helper.
    private var generation = 0
    private let lock = NSLock()
    private func isCurrent(_ g: Int) -> Bool { lock.lock(); defer { lock.unlock() }; return g == generation }

    var mode: VPNMode {
        get { VPNMode(rawValue: defaults.string(forKey: "vpn") ?? "") ?? .warp }
        set { defaults.set(newValue.rawValue, forKey: "vpn"); restart {} }
    }
    var running: Bool { process?.isRunning == true && socksPort != 0 }

    static let torBinary = ProcessInfo.processInfo.environment["SFWB_TOR"].map(URL.init(fileURLWithPath:)) ?? Bundle.main.url(forAuxiliaryExecutable: "tor")
    static let binary = ProcessInfo.processInfo.environment["SFWB_WIREPROXY"].map(URL.init(fileURLWithPath:)) ?? Bundle.main.url(forAuxiliaryExecutable: "wireproxy")
    private var dir: URL { supportDir }
    static let held = "Pages wait until it's connected; choose Off to browse without the VPN."

    /// Starts the tunnel for the chosen mode, then points the browser at it (or back at secure DNS when the mode is Off).
    /// While the mode isn't Off and the tunnel isn't up, pages are held: they fail rather than go out directly.
    func restart(_ ready: @escaping () -> Void) {
        lock.lock(); generation += 1; let gen = generation; lock.unlock()
        stop()
        let mode = self.mode
        guard NetworkRoute.supported else { status = mode == .off ? "Off" : NetworkRoute.needs; changed(); return ready() }
        guard mode != .off else { status = "Off"; NetworkRoute.apply(); changed(); return ready() }
        status = (mode == .tor ? "Connecting to Tor (can take up to a minute)… " : "Connecting… ") + VPN.held
        NetworkRoute.apply()
        changed()
        starting = true
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { mode == .tor ? try self.startTor(gen) : try self.startWARP(gen) }
            DispatchQueue.main.async {
                guard gen == self.generation else {
                    // Replaced by a newer start: that one owns the state now.
                    if case .success(let t) = result { t.process.terminate() }
                    return ready()
                }
                self.starting = false
                switch result {
                case .success(let t):
                    self.process = t.process
                    self.socksPort = t.port
                    self.httpPort = t.http
                    if let info = t.info { self.watch(t.process, info: info) }
                    self.status = mode == .tor ? "Connected through Tor" : "Connected through Cloudflare WARP"
                case .failure(let e):
                    self.status = "Not connected: \(e.localizedDescription) \(VPN.held) Trying again shortly."
                    self.retry(gen)
                }
                NetworkRoute.apply()
                self.changed()
                ready()
            }
        }
    }

    /// Tries again after a while, unless the mode or the tunnel changed meanwhile.
    private func retry(_ gen: Int, after s: Double = 15) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s) {
            if gen == self.generation && self.mode != .off && self.process == nil { self.restart {} }
        }
    }

    func stop() {
        let p = process
        process = nil   // first, so its end isn't taken for a dropped tunnel
        socksPort = 0
        httpPort = 0
        watched = 0
        starting = false
        p?.terminate()
    }

    private func changed() { NotificationCenter.default.post(name: .sfwbVPN, object: nil) }

    /// A started helper: its process, SOCKS and HTTP proxy ports, and (WARP) the address of its health check.
    struct Tunnel { let process: Process; let port: UInt16; let http: UInt16; var info: UInt16? }

    // MARK: WARP

    struct Account: Codable { var privateKey: String; var address4: String; var address6: String; var peerKey: String; var endpoint: String }

    /// Where to reach WARP: the address it gave, then the other ports and addresses its apps fall back to (some networks
    /// block UDP 2408). The one that worked is remembered.
    static let warpPorts = [2408, 500, 1701, 4500, 854]
    static let warpHosts = ["162.159.192.1", "162.159.193.1", "188.114.97.1"]

    private func startWARP(_ gen: Int) throws -> Tunnel {
        guard let bin = VPN.binary, FileManager.default.isExecutableFile(atPath: bin.path) else { throw VPNError("the VPN component is missing.") }
        var account = try warpAccount()
        let host = account.endpoint.split(separator: ":").first.map(String.init) ?? "162.159.192.1"
        var tries = [account.endpoint]
        for e in VPN.warpPorts.map({ "\(host):\($0)" }) + VPN.warpHosts.map({ "\($0):2408" }) where !tries.contains(e) { tries.append(e) }
        // All at once: the first endpoint that answers wins and the others stop, so a blocked network costs 4 seconds, not 30.
        var won: (endpoint: String, tunnel: Tunnel)?, failure: Error?
        let lock = NSLock(), group = DispatchGroup()
        let settled = { lock.lock(); defer { lock.unlock() }; return won != nil }
        for (i, endpoint) in tries.enumerated() {
            DispatchQueue.global(qos: .userInitiated).async(group: group) {
                let r = Result { try self.tryWARP(bin, account, endpoint, gen, i, stop: settled) }
                lock.lock(); defer { lock.unlock() }
                switch r {
                case .success(let t?) where won == nil: won = (endpoint, t)
                case .success(let t): t?.process.terminate()
                case .failure(let e): failure = failure ?? e
                }
            }
        }
        group.wait()
        guard isCurrent(gen) else { won?.tunnel.process.terminate(); throw VPNError("replaced.") }
        guard let won else { throw failure ?? VPNError("Cloudflare WARP didn't answer (this network may block it).") }
        if won.endpoint != account.endpoint {
            account.endpoint = won.endpoint
            let file = dir.appendingPathComponent("warp.json")
            try? JSONEncoder().encode(account).write(to: file, options: .atomic)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        }
        return won.tunnel
    }

    /// One endpoint: ready once a ping to 1.1.1.1 comes back through the tunnel (wireproxy's /readyz with CheckAlive;
    /// without CheckAlive it always says ready). Returns the tunnel, or nil after 4 seconds or once `stop` says another won.
    private func tryWARP(_ bin: URL, _ account: Account, _ endpoint: String, _ gen: Int, _ n: Int, stop: () -> Bool) throws -> Tunnel? {
        let port = try VPN.freePort(), info = try VPN.freePort(), http = try VPN.freePort()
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

        [http]
        BindAddress = 127.0.0.1:\(http)
        """
        // Each start and endpoint its own file, so a replaced start still being set up can't overwrite the newer one's.
        let file = dir.appendingPathComponent("warp-\(gen)-\(n).conf")
        try conf.write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        defer { try? FileManager.default.removeItem(at: file) }   // wireproxy has read it once ready, or has stopped

        let p = try launch(bin, ["-s", "-c", file.path, "-i", "127.0.0.1:\(info)"])
        let deadline = Date().addingTimeInterval(4)
        while Date() < deadline && isCurrent(gen) && !stop() {
            if !p.isRunning { throw VPNError("the tunnel stopped.") }
            if VPN.httpStatus("http://127.0.0.1:\(info)/readyz") == 200 { return Tunnel(process: p, port: port, http: http, info: info) }
            Thread.sleep(forTimeInterval: 0.25)
        }
        p.terminate()
        return nil
    }

    /// While connected: when pings through the tunnel stop for about 30 seconds, connect again.
    private func watch(_ p: Process, info: UInt16) {
        misses = 0
        watched = info
        Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { t in
            guard self.process === p else { return t.invalidate() }
            self.check(p, info)
        }
    }
    private var misses = 0
    /// The health-check address of the running WARP tunnel.
    private var watched: UInt16 = 0
    private func check(_ p: Process, _ info: UInt16) {
        DispatchQueue.global().async {
            let ok = VPN.httpStatus("http://127.0.0.1:\(info)/readyz") == 200
            DispatchQueue.main.async {
                guard self.process === p else { return }
                self.misses = ok ? 0 : self.misses + 1
                if self.misses >= 3 { self.restart {}; self.status = "Reconnecting… " + VPN.held; self.changed() }
            }
        }
    }
    /// Set while a start is under way, so a wake doesn't start another over it.
    private var starting = false

    /// The Mac woke up: the tunnel may have died while it slept. Check it now, three times two seconds apart, rather than
    /// wait for the regular checks to miss for 30 seconds; a tunnel that is down and waiting to retry starts now.
    func wake() {
        guard NetworkRoute.supported, mode != .off, !starting else { return }
        guard let p = process else { return restart {} }
        guard watched != 0 else { return }   // Tor: it rebuilds its circuits by itself
        misses = 0
        for s in [0.0, 2, 4] { DispatchQueue.main.asyncAfter(deadline: .now() + s) { if self.process === p { self.check(p, self.watched) } } }
    }

    // MARK: Tor

    private func startTor(_ gen: Int) throws -> Tunnel {
        guard let bin = VPN.torBinary, FileManager.default.isExecutableFile(atPath: bin.path) else { throw VPNError("the Tor component is missing.") }
        let port = try VPN.freePort(), http = try VPN.freePort()
        let data = dir.appendingPathComponent("Tor")
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let log = dir.appendingPathComponent("tor-\(gen).log")
        try? FileManager.default.removeItem(at: log)
        let p = try launch(bin, ["--SocksPort", "127.0.0.1:\(port)", "--HTTPTunnelPort", "127.0.0.1:\(http)", "--DataDirectory", data.path, "--ClientOnly", "1",
                                 "--Log", "notice file \(log.path)", "--AvoidDiskWrites", "1"])
        defer { try? FileManager.default.removeItem(at: log) }
        // Ready when Tor reports "Bootstrapped 100%"; the first start builds its circuits, so allow a minute.
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            guard isCurrent(gen) else { p.terminate(); throw VPNError("replaced.") }
            if !p.isRunning { throw VPNError("Tor stopped.") }
            if let t = try? String(contentsOf: log, encoding: .utf8), t.contains("Bootstrapped 100%") { return Tunnel(process: p, port: port, http: http) }
            Thread.sleep(forTimeInterval: 0.5)
        }
        p.terminate()
        throw VPNError("Tor couldn't connect (it may be blocked on this network).")
    }

    /// Starts a helper through a small shell watchdog, so it ends with the app even if the app is killed.
    /// Runs on the starting thread and changes no state; the main thread takes the process once it's ready.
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
                guard let self, self.process === p else { return }
                // The tunnel died on its own: hold the pages, say so, and try again shortly.
                self.process = nil
                self.socksPort = 0
                self.httpPort = 0
                self.status = "Reconnecting… " + VPN.held
                NetworkRoute.apply()
                self.changed()
                let gen = self.generation
                self.retry(gen, after: 3)
            }
        }
        try p.run()
        return p
    }

    /// The device registered with WARP on first use; kept in Application Support.
    private func warpAccount() throws -> Account {
        let file = dir.appendingPathComponent("warp.json")
        if let a = readKept(file, { try JSONDecoder().decode(Account.self, from: $0) }) { return a }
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

/// Where the browser's traffic goes: through the VPN when it's up; nowhere while the VPN is chosen but not up (pages
/// fail rather than leave without it); with the VPN Off, through the secure-DNS proxy, else straight out.
enum NetworkRoute {
    static let needs = "Needs macOS 14 or later"
    /// WebKit and URLSession take a proxy from macOS 14; below it the VPN and secure DNS can't be used at all.
    static var supported: Bool { if #available(macOS 14, *) { return true } else { return false } }
    /// The VPN is chosen but not connected (starting, failed, dropped, reconnecting): the browser's traffic is held.
    static var held: Bool { supported && VPN.shared.mode != .off && !VPN.shared.running }
    /// This Mac's own servers and the local network stay direct.
    static let local = ["localhost", "127.0.0.1", "::1", "local", "lan", "home.arpa"]

    /// A local port that refuses every connection: bound but never listening, and kept for the app's life so no other
    /// program can take it.
    static let deadPort: UInt16 = {
        let s = socket(AF_INET, SOCK_STREAM, 0)
        var a = sockaddr_in()
        a.sin_family = sa_family_t(AF_INET)
        a.sin_addr.s_addr = inet_addr("127.0.0.1")
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &a) { p in p.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(s, $0, len) == 0 && getsockname(s, $0, &len) == 0 } }
        return UInt16(bigEndian: a.sin_port) == 0 ? 9 : UInt16(bigEndian: a.sin_port)   // 9 (discard): nothing listens there either
    }()

    /// The private tabs' cookies, storage and cache: in memory only, shared by the private tabs open now, and gone with
    /// the last of them. On the same route as the other tabs from the start.
    private(set) static var privateStore: WKWebsiteDataStore?
    static func openPrivateStore() -> WKWebsiteDataStore {
        if let s = privateStore { return s }
        let s = WKWebsiteDataStore.nonPersistent()
        if #available(macOS 14, *) { s.proxyConfigurations = proxy().map { [$0] } ?? [] }
        privateStore = s
        return s
    }
    static func dropPrivateStore() { privateStore = nil }

    static func apply() {
        guard #available(macOS 14, *) else { return }
        // Secure DNS on: the DNS proxy looks names up (blocked ones fail at once); with the VPN up each connection goes
        // through the tunnel: WARP asks the chosen service through it, Tor gets the name and its exit looks it up.
        let up = VPN.shared.running
        DNSProxy.shared.route(socks: up ? VPN.shared.socksPort : 0, lookUp: up && VPN.shared.mode == .warp)
        for s in [.default(), privateStore].compactMap({ $0 }) { s.proxyConfigurations = proxy().map { [$0] } ?? [] }
        NotificationCenter.default.post(name: .sfwbRoute, object: nil)
    }

    @available(macOS 14, *)
    static func proxy() -> ProxyConfiguration? {
        var c: ProxyConfiguration
        if held { c = socks(deadPort) }
        else if DNSProxy.shared.port != 0 { c = connect(DNSProxy.shared.port) }
        else if VPN.shared.running { c = socks(VPN.shared.socksPort) }
        else { return nil }
        c.excludedDomains = local
        return c
    }
    @available(macOS 14, *)
    static func socks(_ port: UInt16) -> ProxyConfiguration { ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)) }
    @available(macOS 14, *)
    static func connect(_ port: UInt16) -> ProxyConfiguration { ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)) }

    /// Whether a request to `url` must wait: the VPN is chosen but down, and it isn't for this Mac or the local network.
    static func holds(_ url: URL) -> Bool {
        held && (url.scheme == "http" || url.scheme == "https") && !local.contains { url.host == $0 || url.host?.hasSuffix("." + $0) == true }
    }

    /// A session for the browser's own requests to `url` (filter lists, problem reports), on the pages' route: through the
    /// VPN when it's up, and nil while it's chosen but down, so the request is held rather than sent without it.
    static func session(for url: URL, _ c: URLSessionConfiguration = .ephemeral) -> URLSession? {
        if holds(url) { return nil }
        if #available(macOS 14, *), let p = proxy() { c.proxyConfigurations = [p] }
        return URLSession(configuration: c)
    }
}

/// WebRTC sends UDP straight out, around the proxy, and its STUN answer shows sites the real address. With the VPN on,
/// every peer connection gets no STUN or TURN servers and may use relayed candidates only: with no relay that means no
/// candidates at all, so nothing leaves outside the tunnel. A plain function stands in for the constructor (a subclass
/// would leave the original one step up its prototype chain), and the prototype's own setConfiguration is replaced.
/// ponytail: a page script; a WebKit setting that turns WebRTC's UDP off would be stronger, if WebKit ever offers one publicly.
enum WebRTCGuard {
    static let source = """
    (() => {
      const guard = w => {
        let P;
        try { P = w.RTCPeerConnection; } catch (e) { return; }   // a cross-origin frame guards itself
        if (!P || P.__sfwbGuarded) return;
        const strip = c => Object.assign({}, c, { iceServers: [], iceTransportPolicy: 'relay' });
        const proto = P.prototype, set = proto.setConfiguration;
        const RTCPeerConnection = function RTCPeerConnection(c, ...rest) {
          if (!new.target) throw new TypeError("Failed to construct 'RTCPeerConnection': Please use the 'new' operator.");
          return Reflect.construct(P, [strip(c), ...rest], new.target === RTCPeerConnection ? P : new.target);
        };
        const lock = (o, k, value) => Object.defineProperty(o, k, { value, writable: false, configurable: false });
        Object.setPrototypeOf(RTCPeerConnection, Object.getPrototypeOf(P));
        for (const k of Object.getOwnPropertyNames(P)) {
          if (!['length', 'name', 'prototype', 'caller', 'arguments'].includes(k)) Object.defineProperty(RTCPeerConnection, k, Object.getOwnPropertyDescriptor(P, k));
        }
        lock(RTCPeerConnection, 'prototype', proto);
        lock(RTCPeerConnection, '__sfwbGuarded', true);
        lock(proto, 'constructor', RTCPeerConnection);
        lock(proto, 'setConfiguration', function setConfiguration(c) { return set.call(this, strip(c)); });
        for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
          if (name in w) Object.defineProperty(w, name, { value: RTCPeerConnection, writable: false, configurable: false });
        }
      };
      guard(window);
      // A frame that will load a document of its own (src, srcdoc) first holds an empty one that gets no user scripts.
      // The page can reach it as soon as it's inserted, so every way of inserting guards the new frames at once.
      const each = () => { for (let i = 0; i < window.length; i++) guard(window[i]); };
      const hook = (o, k) => {
        const d = o && Object.getOwnPropertyDescriptor(o, k);
        if (!d) return;
        const run = f => function (...a) { try { return f.apply(this, a); } finally { each(); } };
        Object.defineProperty(o, k, d.set ? { ...d, set: run(d.set) } : { ...d, value: run(d.value) });
      };
      for (const k of ['appendChild', 'insertBefore', 'replaceChild']) hook(Node.prototype, k);
      for (const k of ['append', 'prepend', 'after', 'before', 'replaceWith', 'replaceChildren', 'insertAdjacentElement',
                       'insertAdjacentHTML', 'innerHTML', 'outerHTML', 'setHTMLUnsafe']) hook(Element.prototype, k);
      for (const k of ['append', 'prepend', 'replaceChildren', 'write', 'writeln']) hook(Document.prototype, k);
      for (const k of ['append', 'prepend', 'replaceChildren']) hook(DocumentFragment.prototype, k);
      for (const k of ['innerHTML', 'setHTMLUnsafe']) hook(window.ShadowRoot && ShadowRoot.prototype, k);
      hook(Range.prototype, 'insertNode');
      const frame = HTMLIFrameElement.prototype, d = Object.getOwnPropertyDescriptor(frame, 'contentWindow');
      Object.defineProperty(frame, 'contentWindow', { ...d, get() { const w = d.get.call(this); guard(w); return w; } });
      new MutationObserver(each).observe(document, { childList: true, subtree: true });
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
