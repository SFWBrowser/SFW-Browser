// Encrypted DNS for the browser only: its connections go through a tiny local proxy that looks names up with
// DNS over HTTPS, so the network's own DNS (and any blocking or ad-serving done there) is never asked.
import Foundation
import Network
import WebKit

struct DNSChoice {
    let id: String, name: String, url: String, addresses: [String]
    static let all: [DNSChoice] = [
        DNSChoice(id: "system", name: "Off: your network's DNS", url: "", addresses: []),
        DNSChoice(id: "adguard", name: "AdGuard DNS: blocks ads and trackers", url: "https://dns.adguard-dns.com/dns-query", addresses: ["94.140.14.14", "94.140.15.15"]),
        DNSChoice(id: "mullvad", name: "Mullvad DNS: blocks ads and trackers", url: "https://adblock.dns.mullvad.net/dns-query", addresses: ["194.242.2.3"]),
        DNSChoice(id: "cloudflare", name: "Cloudflare 1.1.1.1", url: "https://cloudflare-dns.com/dns-query", addresses: ["1.1.1.1", "1.0.0.1"]),
        DNSChoice(id: "cloudflare-security", name: "Cloudflare 1.1.1.2: blocks malware", url: "https://security.cloudflare-dns.com/dns-query", addresses: ["1.1.1.2", "1.0.0.2"]),
        DNSChoice(id: "google", name: "Google 8.8.8.8", url: "https://dns.google/dns-query", addresses: ["8.8.8.8", "8.8.4.4"]),
        DNSChoice(id: "quad9", name: "Quad9 9.9.9.9: blocks malware", url: "https://dns.quad9.net/dns-query", addresses: ["9.9.9.9", "149.112.112.112"]),
    ]
    static var current: DNSChoice {
        get { all.first { $0.id == defaults.string(forKey: "dns") } ?? all[1] }
        set {
            defaults.set(newValue.id, forKey: "dns")
            DNSProxy.shared.apply()
            if VPN.shared.running { VPN.shared.restart {} }   // the tunnel asks the chosen DNS service too
        }
    }
}

final class DNSProxy {
    static let shared = DNSProxy()
    private var listener: NWListener?
    private var resolver: DoH?
    /// WARP: the same DNS service, asked through the tunnel, so blocked names fail at once without a lookup beside it.
    private var tunnelResolver: DoH?
    private let queue = DispatchQueue(label: "sfwb.dns")
    private(set) var port: UInt16 = 0
    /// When the VPN is up, connections leave through its SOCKS5 proxy, so no lookup goes out beside the tunnel. WARP: names
    /// are looked up over secure DNS through the tunnel itself; Tor: they go to Tor by name and its exit looks them up.
    private(set) var upstreamSOCKS: UInt16 = 0

    /// Points connections at the tunnel's SOCKS port (0: straight out); `lookUp`: ask the DNS service through it first.
    func route(socks: UInt16, lookUp: Bool) {
        upstreamSOCKS = socks
        tunnelResolver = socks != 0 && lookUp ? resolver.map { DoH($0.url, socks: socks) } : nil
    }

    /// After a wake: the DNS service is tried again at once, not only after the minute it was given up for.
    func recheck() { queue.async { self.resolver?.recheck(); self.tunnelResolver?.recheck() } }

    /// Starts or stops the proxy for the chosen DNS, and points WebKit at it.
    func apply() {
        guard #available(macOS 14, *) else { return }
        let choice = DNSChoice.current
        listener?.cancel()
        listener = nil
        port = 0
        guard !choice.url.isEmpty, let url = URL(string: choice.url) else { return NetworkRoute.apply() }
        resolver = DoH(url)
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 0)
        guard let l = try? NWListener(using: params) else { return }
        l.newConnectionHandler = { [weak self] c in self?.serve(c) }
        let ready = DispatchSemaphore(value: 0)
        l.stateUpdateHandler = { s in if case .ready = s { ready.signal() } }
        l.start(queue: queue)
        _ = ready.wait(timeout: .now() + 2)
        listener = l
        port = l.port?.rawValue ?? 0
        NetworkRoute.apply()
    }

    /// One client: read "CONNECT host:port", connect out with encrypted DNS, then relay bytes both ways.
    private func serve(_ client: NWConnection) {
        client.start(queue: queue)
        readHeader(client, Data()) { [weak self] head, rest in
            guard let self, let head, let line = String(data: head, encoding: .utf8)?.split(separator: "\r\n").first else { return client.cancel() }
            let parts = line.split(separator: " ")
            guard parts.count >= 3 else { return client.cancel() }
            var target = Substring(parts[1])
            var first = rest
            if parts[0] != "CONNECT" {
                // Plain HTTP arrives in absolute form ("GET http://host/path"): rewrite it for the server, one request per connection.
                guard let u = URL(string: String(parts[1])), u.scheme == "http", let h = u.host else {
                    client.send(content: Data("HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n".utf8), completion: .contentProcessed { _ in client.cancel() })
                    return
                }
                let path = (u.path.isEmpty ? "/" : u.path) + (u.query.map { "?" + $0 } ?? "")
                var lines = String(decoding: head, as: UTF8.self).components(separatedBy: "\r\n").dropFirst()
                    .filter { l in !["proxy-connection:", "connection:", "keep-alive:"].contains { l.lowercased().hasPrefix($0) } }
                lines.insert("\(parts[0]) \(path) \(parts[2])", at: 0)
                lines.append("Connection: close")
                first = Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8) + rest
                target = Substring((h.contains(":") ? "[\(h)]" : h) + ":\(u.port ?? 80)")
            }
            let connect = parts[0] == "CONNECT"
            guard let colon = target.lastIndex(of: ":"), let port = NWEndpoint.Port(String(target[target.index(after: colon)...])) else {
                return client.cancel()
            }
            var host = String(target[..<colon])
            if host.hasPrefix("[") && host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
            let bad = { client.send(content: Data("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n".utf8),
                                    completion: .contentProcessed { _ in client.cancel() }) }
            guard let resolver = self.resolver else { return bad() }
            let via = self.upstreamSOCKS
            let lookup: (String, @escaping (String?) -> Void) -> Void = via == 0 ? resolver.resolve : self.tunnelResolver?.resolve ?? { h, d in d(h) }
            lookup(host) { ip in
              self.queue.async {
                // No address, or the resolver's "blocked" answer.
                guard let ip, !["0.0.0.0", "::", "0:0:0:0:0:0:0:0"].contains(ip) else { return bad() }
                let server = via == 0 ? NWConnection(host: NWEndpoint.Host(ip), port: port, using: .tcp)
                    : NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: via)!, using: .tcp)
                server.stateUpdateHandler = { s in
                switch s {
                case .ready:
                  let go = {
                    let start = {
                        if !first.isEmpty { server.send(content: first, completion: .idempotent) }
                        let pair = Pair(client, server)
                        self.pipe(client, server, pair)
                        self.pipe(server, client, pair)
                    }
                    if connect {
                        client.send(content: Data("HTTP/1.1 200 Connection Established\r\n\r\n".utf8), completion: .contentProcessed { _ in start() })
                    } else { start() }
                  }
                  if via == 0 { go() } else {
                      DNSProxy.socks(server, ip: ip, port: port.rawValue) { ok in if ok { go() } else { bad(); server.cancel() } }
                  }
                case .failed, .waiting:
                    bad()
                    server.cancel()
                default: break
                }
                }
                server.start(queue: self.queue)
              }
            }
        }
    }

    private func readHeader(_ c: NWConnection, _ got: Data, _ done: @escaping (Data?, Data) -> Void) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, end, error in
            var all = got
            if let data { all.append(data) }
            if let r = all.range(of: Data("\r\n\r\n".utf8)) { return done(all[..<r.lowerBound], all[r.upperBound...]) }
            if end || error != nil || all.count > 32_768 { return done(nil, Data()) }
            self.readHeader(c, all, done)
        }
    }

    /// SOCKS5 CONNECT to an address, no authentication (RFC 1928).
    static func socks(_ c: NWConnection, ip: String, port: UInt16, _ done: @escaping (Bool) -> Void) {
        var req = Data([5, 1, 0])
        if let v4 = IPv4Address(ip) { req.append(1); req.append(v4.rawValue) }
        else if let v6 = IPv6Address(ip) { req.append(4); req.append(v6.rawValue) }
        else if !ip.isEmpty, ip.utf8.count < 256 { req.append(3); req.append(UInt8(ip.utf8.count)); req.append(contentsOf: ip.utf8) }
        else { return done(false) }
        req.append(contentsOf: [UInt8(port >> 8), UInt8(port & 0xff)])
        c.send(content: Data([5, 1, 0]), completion: .idempotent)
        c.receive(minimumIncompleteLength: 2, maximumLength: 2) { d, _, _, _ in
            guard let d, d.count == 2, d.first == 5, d.last == 0 else { return done(false) }
            c.send(content: req, completion: .idempotent)
            c.receive(minimumIncompleteLength: 4, maximumLength: 4) { h, _, _, _ in
                guard let h = h.map(Array.init), h.count == 4, h[1] == 0 else { return done(false) }
                let rest = h[3] == 4 ? 18 : h[3] == 1 ? 6 : 0
                guard rest > 0 else { return done(false) }
                c.receive(minimumIncompleteLength: rest, maximumLength: rest) { r, _, _, _ in done(r?.count == rest) }
            }
        }
    }

    /// Both sides of one tunnel: closed once each direction has finished.
    private final class Pair {
        let a: NWConnection, b: NWConnection
        var finished = 0
        init(_ a: NWConnection, _ b: NWConnection) { self.a = a; self.b = b }
        func close() { a.cancel(); b.cancel() }
    }

    private func pipe(_ from: NWConnection, _ to: NWConnection, _ pair: Pair) {
        from.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, end, error in
            if let data, !data.isEmpty {
                to.send(content: data, completion: .contentProcessed { e in
                    if e != nil { return pair.close() }
                    if end { self.finish(to, pair) } else { self.pipe(from, to, pair) }
                })
            } else if end {
                self.finish(to, pair)
            } else if error != nil {
                pair.close()
            } else { self.pipe(from, to, pair) }
        }
    }
    private func finish(_ to: NWConnection, _ pair: Pair) {
        to.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .idempotent)
        pair.finished += 1
        if pair.finished == 2 { pair.close() }
    }
}

/// DNS over HTTPS (RFC 8484), with a small cache that honours the answers' TTL.
final class DoH {
    let url: URL
    private var cache: [String: (ip: String?, until: Date)] = [:]
    /// The DNS service didn't answer: until then, names go on at once instead of each waiting for it (straight out: to the
    /// system's DNS; through the tunnel: to the tunnel by name).
    private var unreachableUntil = Date.distantPast
    private let lock = NSLock()
    private let session: URLSession
    /// `socks`: ask the service through this SOCKS5 proxy (the tunnel), which also looks up the service's own name.
    init(_ url: URL, socks: UInt16 = 0) {
        self.url = url
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 2
        if socks != 0, #available(macOS 14, *) { c.proxyConfigurations = [NetworkRoute.socks(socks)] }
        session = URLSession(configuration: c)
    }

    func resolve(_ host: String, _ done: @escaping (String?) -> Void) {
        if IPv4Address(host) != nil || IPv6Address(host) != nil { return done(host) }
        let key = host.lowercased()
        lock.lock()
        let hit = cache[key], unreachable = unreachableUntil > Date()
        lock.unlock()
        if let hit, hit.until > Date() { return done(hit.ip) }
        if unreachable { return done(host) }
        query(key, type: 1) { a, ttl, reached in
            // The DNS service can't be reached (some networks block it): use the system's DNS rather than fail every page,
            // and for the next minute don't wait for it again.
            guard reached else { self.markUnreachable(); return done(host) }
            if let a { self.store(key, a, ttl); return done(a) }
            self.query(key, type: 28) { aaaa, ttl6, _ in self.store(key, aaaa, aaaa == nil ? 30 : ttl6); done(aaaa) }
        }
    }
    private func markUnreachable() {
        lock.lock()
        unreachableUntil = Date().addingTimeInterval(60)
        lock.unlock()
    }
    /// After the Mac wakes, often on another network: the next lookup asks the service again rather than skip it.
    func recheck() {
        lock.lock()
        unreachableUntil = .distantPast
        lock.unlock()
    }
    private func store(_ k: String, _ ip: String?, _ ttl: Int) {
        lock.lock()
        cache[k] = (ip, Date().addingTimeInterval(TimeInterval(min(max(ttl, 30), 3600))))
        lock.unlock()
    }

    private func query(_ host: String, type: UInt16, _ done: @escaping (String?, Int, Bool) -> Void) {
        let q = DoH.message(host, type: type)
        var c = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        c.queryItems = [URLQueryItem(name: "dns", value: q.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: ""))]
        var req = URLRequest(url: c.url!)
        req.setValue("application/dns-message", forHTTPHeaderField: "Accept")
        session.dataTask(with: req) { data, response, _ in
            let reached = data != nil && (response as? HTTPURLResponse)?.statusCode == 200
            let r = data.flatMap { DoH.answer($0, type: type) }
            done(r?.ip, r?.ttl ?? 0, reached)
        }.resume()
    }

    static func message(_ host: String, type: UInt16) -> Data {
        var d = Data([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0])   // id 0, recursion desired, one question
        for label in host.split(separator: ".") { d.append(UInt8(label.utf8.count)); d.append(contentsOf: label.utf8) }
        d.append(contentsOf: [0, UInt8(type >> 8), UInt8(type & 0xff), 0, 1])
        return d
    }

    /// The first address of the asked type in a DNS response, following no CNAMEs itself (resolvers include the targets).
    static func answer(_ d: Data, type: UInt16) -> (ip: String, ttl: Int)? {
        let b = [UInt8](d)
        guard b.count > 12 else { return nil }
        func u16(_ i: Int) -> Int { i + 1 < b.count ? Int(b[i]) << 8 | Int(b[i + 1]) : 0 }
        func skipName(_ i: Int) -> Int {
            var i = i
            while i < b.count {
                let n = Int(b[i])
                if n == 0 { return i + 1 }
                if n & 0xC0 == 0xC0 { return i + 2 }
                i += n + 1
            }
            return i
        }
        let qd = u16(4), an = u16(6)
        var i = 12
        for _ in 0..<qd { i = skipName(i) + 4 }
        for _ in 0..<an {
            i = skipName(i)
            guard i + 10 <= b.count else { return nil }
            let t = u16(i), ttl = u16(i + 4) << 16 | u16(i + 6), len = u16(i + 8)
            i += 10
            guard i + len <= b.count else { return nil }
            if t == Int(type) && t == 1 && len == 4 { return (b[i..<i + 4].map(String.init).joined(separator: "."), ttl) }
            if t == Int(type) && t == 28 && len == 16 {
                let groups = stride(from: 0, to: 16, by: 2).map { String(format: "%x", Int(b[i + $0]) << 8 | Int(b[i + $0 + 1])) }
                return (groups.joined(separator: ":"), ttl)
            }
            i += len
        }
        return nil
    }
}
