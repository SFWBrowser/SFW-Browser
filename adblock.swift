// The ad blocker: public filter lists, compiled into WebKit content-blocker rules, so ads, trackers and ad pop-ups
// are never even loaded. It can be turned off everywhere, or only on the sites you want to support.
import Cocoa
import WebKit

extension Notification.Name { static let sfwbAdBlock = Notification.Name("sfwbAdBlock") }

enum AdBlock {
    static let sources: [(id: String, name: String, url: String)] = [
        ("easylist", "EasyList", "https://easylist.to/easylist/easylist.txt"),
        ("easyprivacy", "EasyPrivacy", "https://easylist.to/easylist/easyprivacy.txt"),
        ("adguard-turkish", "AdGuard Turkish", "https://filters.adtidy.org/extension/ublock/filters/13.txt"),
    ]
    static let refreshEvery: TimeInterval = 4 * 24 * 3600
    static let skipScript = Bundle.main.url(forResource: "adskip", withExtension: "js").flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    private(set) static var lists: [WKContentRuleList] = []
    private(set) static var updating = false
    static var status = "Not loaded yet"

    static var enabled: Bool {
        get { defaults.object(forKey: "adblock") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "adblock"); changed(); if newValue { updateIfOld() } }
    }
    static var allowed: Set<String> {
        get { Set(defaults.stringArray(forKey: "adblockAllow") ?? []) }
        set { defaults.set(newValue.sorted(), forKey: "adblockAllow"); changed() }
    }
    static var lastUpdate: Date? { defaults.object(forKey: "adblockUpdated") as? Date }

    static func site(_ url: URL?) -> String? {
        guard var h = url?.host?.lowercased(), url?.scheme == "http" || url?.scheme == "https" else { return nil }
        if h.hasPrefix("www.") { h.removeFirst(4) }
        return h
    }
    /// Whether ads are blocked on this page.
    static func active(for url: URL?) -> Bool {
        guard enabled else { return false }
        guard let s = site(url) else { return true }
        return !allowed.contains { s == $0 || s.hasSuffix("." + $0) }
    }
    static func toggle(site s: String) {
        var a = allowed
        if a.contains(s) { a.remove(s) } else { a.insert(s) }
        allowed = a
    }
    static func changed() { NotificationCenter.default.post(name: .sfwbAdBlock, object: nil) }

    /// Puts the rules and the video-ad skipper on a web view, or takes them off.
    static func apply(to c: WKUserContentController, url: URL?) {
        c.removeAllContentRuleLists()
        let on = active(for: url)
        if on { lists.forEach(c.add) }
        let has = c.userScripts.contains { $0.source == skipScript }
        if on != has, let js = skipScript {
            let others = c.userScripts.filter { $0.source != js }
            c.removeAllUserScripts()
            others.forEach(c.addUserScript)
            if on { c.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)) }
        }
    }

    // MARK: lists

    static var store: WKContentRuleListStore { WKContentRuleListStore.default() }
    /// Raise when FilterConverter changes what it makes, so lists compiled by an older build are made again.
    static let converterVersion = 3
    static var dir: URL {
        let d = supportDir.appendingPathComponent("Filters")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    /// On launch: use the lists compiled last time, and refresh them when they're old.
    static func start(then ready: @escaping () -> Void) {
        let ids = defaults.stringArray(forKey: "adblockLists") ?? []
        var found: [WKContentRuleList] = []
        let group = DispatchGroup()
        for id in ids {
            group.enter()
            store.lookUpContentRuleList(forIdentifier: id) { l, _ in if let l { found.append(l) }; group.leave() }
        }
        group.notify(queue: .main) {
            lists = found
            incomplete = found.count < ids.count
            status = found.isEmpty ? "Not loaded yet" : "Up to date"
            changed()
            ready()
            updateIfOld()
        }
    }
    /// Some of the lists compiled last time are gone.
    private static var incomplete = false

    /// Refreshes the lists when they're missing or old; never while the ad blocker is off.
    static func updateIfOld() {
        guard enabled else { return }
        if incomplete || lists.isEmpty || Date().timeIntervalSince(lastUpdate ?? .distantPast) > refreshEvery
            || defaults.integer(forKey: "adblockConverter") != converterVersion { update() }
    }

    private static var routeWait: NSObjectProtocol?
    /// Downloads the lists, converts and compiles them, then swaps them in.
    static func update() {
        guard !updating else { return }
        // The lists take the pages' route (through the VPN when it's on): while the VPN is connecting, wait for it
        // rather than download without it.
        let first = URL(string: sources[0].url)!
        if NetworkRoute.holds(first) {
            guard routeWait == nil else { return }
            status = "Waiting for the VPN"
            changed()
            routeWait = NotificationCenter.default.addObserver(forName: .sfwbRoute, object: nil, queue: .main) { _ in
                guard !NetworkRoute.holds(first), let w = routeWait else { return }
                NotificationCenter.default.removeObserver(w)
                routeWait = nil
                if enabled { update() }
            }
            return
        }
        updating = true
        status = "Updating…"
        changed()
        let session = NetworkRoute.session(for: first)
        DispatchQueue.global(qos: .utility).async {
            defer { session?.finishTasksAndInvalidate() }
            // One list at a time, converted and turned into rule text here, off the main thread; only the text is kept, so
            // the downloaded list and its converted rules are freed before the next one.
            var chunks: [(id: String, json: String)] = [], downloaded = false
            for s in sources {
                let file = dir.appendingPathComponent(s.id + ".txt")
                var text: String?
                if let u = URL(string: s.url), let session, let d = fetch(u, session), let t = String(data: d, encoding: .utf8), t.contains("!") {
                    try? d.write(to: file, options: .atomic)
                    text = t
                } else {
                    text = try? String(contentsOf: file, encoding: .utf8)   // offline: the copy from last time
                }
                guard let text else { continue }
                downloaded = true
                autoreleasepool {
                    for (i, c) in FilterConverter.chunks(FilterConverter.convert(text)).enumerated() {
                        if let j = json(c) { chunks.append(("sfwb-\(s.id)-\(i)", j)) }
                    }
                }
            }
            DispatchQueue.main.async { compileAll(chunks, downloaded: downloaded) }
        }
    }
    private static func json(_ r: [FilterConverter.Rule]) -> String? {
        (try? JSONSerialization.data(withJSONObject: r)).flatMap { String(data: $0, encoding: .utf8) }
    }

    private static func fetch(_ u: URL, _ session: URLSession) -> Data? {
        var out: Data?
        let done = DispatchSemaphore(value: 0)
        session.dataTask(with: URLRequest(url: u, timeoutInterval: 60)) { d, r, _ in
            if (r as? HTTPURLResponse)?.statusCode == 200 { out = d }
            done.signal()
        }.resume()
        done.wait()
        return out
    }

    private static func compileAll(_ chunks: [(id: String, json: String)], downloaded: Bool) {
        var compiled: [String: WKContentRuleList] = [:]
        let group = DispatchGroup()
        for (id, j) in chunks {
            group.enter()
            compile(id, j) { l in if let l { compiled[id] = l }; group.leave() }
        }
        group.notify(queue: .main) {
            updating = false
            let ids = chunks.map(\.0).filter { compiled[$0] != nil }
            guard !ids.isEmpty else {
                status = downloaded ? "Couldn't prepare the lists" : "Couldn't download the lists. Check the connection."
                changed()
                return
            }
            // Old lists this update no longer makes.
            for old in defaults.stringArray(forKey: "adblockLists") ?? [] where !ids.contains(old) {
                store.removeContentRuleList(forIdentifier: old) { _ in }
            }
            lists = ids.compactMap { compiled[$0] }
            defaults.set(ids, forKey: "adblockLists")
            defaults.set(Date(), forKey: "adblockUpdated")
            defaults.set(converterVersion, forKey: "adblockConverter")
            status = "Up to date"
            changed()
        }
    }

    /// Compiles one list; if WebKit refuses it, drops the rules it can't take by halving, so one bad rule costs only itself.
    private static func compile(_ id: String, _ j: String, done: @escaping (WKContentRuleList?) -> Void) {
        func good(_ r: [FilterConverter.Rule], _ out: @escaping ([FilterConverter.Rule]) -> Void) {
            guard let j = json(r) else { return out([]) }
            store.compileContentRuleList(forIdentifier: id + "-probe", encodedContentRuleList: j) { _, e in
                if e == nil { return out(r) }
                if r.count == 1 { return out([]) }
                let m = r.count / 2
                good(Array(r[..<m])) { a in good(Array(r[m...])) { b in out(a + b) } }
            }
        }
        store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: j) { l, e in
            if let l { return done(l) }
            // Rare: the rules again from the text, to find the ones WebKit refused.
            guard let rules = (try? JSONSerialization.jsonObject(with: Data(j.utf8))) as? [FilterConverter.Rule] else { return done(nil) }
            good(rules) { kept in
                store.removeContentRuleList(forIdentifier: id + "-probe") { _ in }
                guard let j2 = json(kept), !kept.isEmpty else { return done(nil) }
                store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: j2) { l2, _ in done(l2) }
            }
        }
    }
}
