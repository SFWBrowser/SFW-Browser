// The browser's own bookmarks and passwords, address-bar completion, login autofill, and the import window.
import Cocoa
import WebKit
import Security

let bookmarksTitle = "Bookmarks"
let bookmarksURL = URL(string: "sfwb://bookmarks")!

// MARK: bookmarks

final class Bookmarks {
    static let shared = Bookmarks()
    struct Entry: Codable { var title: String; var url: String; var folder: String; var date: Date }
    private(set) var entries: [Entry] = []
    private let file = supportDir.appendingPathComponent("bookmarks.json")
    init() {
        if let d = try? Data(contentsOf: file), let e = try? JSONDecoder().decode([Entry].self, from: d) { entries = e }
    }
    func contains(_ url: URL) -> Bool { entries.contains { $0.url == url.absoluteString } }
    /// Bookmarks the page, or removes the bookmark when it's already there. Returns whether it's bookmarked now.
    @discardableResult
    func toggle(url: URL, title: String) -> Bool {
        if let i = entries.firstIndex(where: { $0.url == url.absoluteString }) { entries.remove(at: i); save(); return false }
        entries.append(Entry(title: title.isEmpty ? url.absoluteString : title, url: url.absoluteString, folder: "", date: Date()))
        save()
        return true
    }
    func add(_ imported: [ImportedBookmark], from browser: String) -> Int {
        var have = Set(entries.map(\.url)), n = 0
        for b in imported where !have.contains(b.url) {
            entries.append(Entry(title: b.title, url: b.url, folder: b.folder.isEmpty ? browser : "\(browser)/\(b.folder)", date: Date()))
            have.insert(b.url)
            n += 1
        }
        save()
        return n
    }
    private func save() {
        let snapshot = entries, f = file
        DispatchQueue.global(qos: .utility).async { try? JSONEncoder().encode(snapshot).write(to: f, options: .atomic) }
    }
    func html() -> String {
        var rows = ""
        let groups = Dictionary(grouping: entries, by: \.folder)
        for folder in groups.keys.sorted(by: { $0.isEmpty != $1.isEmpty ? $0.isEmpty : $0.localizedStandardCompare($1) == .orderedAscending }) {
            rows += "<h2>\(esc(folder.isEmpty ? "Bookmarks" : folder))</h2>"
            for e in groups[folder]! {
                rows += "<a href=\"\(esc(e.url))\"><span class=n>\(esc(e.title))</span><span class=h>\(esc(URL(string: e.url)?.host ?? ""))</span></a>"
            }
        }
        return listPage(title: bookmarksTitle, search: "Search bookmarks", rows: rows, empty: "No bookmarks yet. Press ⌘D on a page to add one.")
    }
}

// MARK: address bar completion

enum Completion {
    /// "https://www.example.com/a" → "example.com/a"
    static func bare(_ url: String) -> String {
        var s = url
        for p in ["https://", "http://"] where s.hasPrefix(p) { s.removeFirst(p.count) }
        if s.hasPrefix("www.") { s.removeFirst(4) }
        return s
    }
    /// Candidate URLs: bookmarks first, then history, newest first.
    static func candidates() -> [String] {
        Bookmarks.shared.entries.map(\.url) + History.shared.entries.reversed().map(\.url)
    }
    /// The rest of what's being typed: a site name first, a full address when the typing has a "/".
    static func complete(_ typed: String) -> String? {
        let t = typed.lowercased()
        guard !t.isEmpty, !t.contains(" ") else { return nil }
        for u in candidates() {
            let b = bare(u)
            let target = t.contains("/") ? b : String(b.prefix { $0 != "/" })
            if target.lowercased().hasPrefix(t), target.count > t.count { return String(target.dropFirst(t.count)) }
        }
        return nil
    }
    /// The full address a completed text stands for, keeping http where the site uses it.
    static func url(for text: String) -> URL? {
        let t = text.lowercased()
        for u in candidates() {
            let b = bare(u).lowercased()
            if b == t || b == t + "/" { return URL(string: u) }
        }
        return nil
    }
}

// MARK: passwords (macOS Keychain, internet passwords tagged with the browser's creator code)

enum Passwords {
    static let creator = NSNumber(value: 0x5346_5742 as UInt32)   // "SFWB"

    static func host(_ s: String) -> String {
        var h = (URL(string: s)?.host ?? s).lowercased()
        if h.hasPrefix("www.") { h.removeFirst(4) }
        return h
    }
    private static func base(_ host: String, _ account: String? = nil) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassInternetPassword, kSecAttrServer as String: host,
                                kSecAttrCreator as String: creator]
        if let account { q[kSecAttrAccount as String] = account }
        return q
    }

    @discardableResult
    static func save(_ l: ImportedLogin) -> Bool {
        let h = host(l.url)
        guard !h.isEmpty else { return false }
        let data = Data(l.password.utf8)
        var add = base(h, l.username)
        add[kSecValueData as String] = data
        add[kSecAttrLabel as String] = "\(h) (\(appName))"
        var s = SecItemAdd(add as CFDictionary, nil)
        if s == errSecDuplicateItem {
            s = SecItemUpdate(base(h, l.username) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        }
        return s == errSecSuccess
    }
    static func accounts(host h: String) -> [String] {
        var q = base(h)
        q[kSecReturnAttributes as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitAll
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }.sorted()
    }
    static func password(host h: String, account: String) -> String? {
        var q = base(h, account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    static func all() -> [ImportedLogin] {
        let q: [String: Any] = [kSecClass as String: kSecClassInternetPassword, kSecAttrCreator as String: creator,
                                kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[String: Any]] else { return [] }
        return items.compactMap { i in
            guard let h = i[kSecAttrServer as String] as? String, let a = i[kSecAttrAccount as String] as? String,
                  let p = password(host: h, account: a) else { return nil }
            return ImportedLogin(url: "https://\(h)/", username: a, password: p)
        }.sorted { ($0.url, $0.username) < ($1.url, $1.username) }
    }
}

/// Login autofill. Its script runs in a separate content world, so the page's own scripts can't call it;
/// and it answers only for the frame's real origin, never for a host the page names.
final class LoginAutofill: NSObject, WKScriptMessageHandlerWithReply {
    static let shared = LoginAutofill()
    static let script = Bundle.main.url(forResource: "login", withExtension: "js").flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    static func install(in c: WKUserContentController) {
        guard let js = script else { return }
        c.addScriptMessageHandler(shared, contentWorld: .defaultClient, name: "sfwbLogin")
        c.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: .defaultClient))
    }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let o = m.frameInfo.securityOrigin
        guard o.protocol == "https" || o.protocol == "http", let body = m.body as? [String: Any] else { return replyHandler(nil, "refused") }
        let host = Passwords.host(o.host)
        if body["accounts"] != nil {
            replyHandler(Passwords.accounts(host: host), nil)
        } else if let a = body["fill"] as? String {
            replyHandler(Passwords.password(host: host, account: a), nil)
        } else {
            replyHandler(nil, "unknown")
        }
    }
}

// MARK: import window

final class ImportView: NSView {
    let sources = BrowserSource.discover()
    let browserPopup = NSPopUpButton()
    var boxes: [DataKind: NSButton] = [:]
    let note = NSTextField(wrappingLabelWithString: "")
    let fdaButton = NSButton(title: "Open Full Disk Access Settings", target: nil, action: nil)

    init() {
        super.init(frame: .zero)
        browserPopup.addItems(withTitles: sources.map(\.name))
        // Start with the Mac's default browser.
        if let def = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://example.com")!).flatMap({ Bundle(url: $0)?.bundleIdentifier }),
           let i = sources.firstIndex(where: { $0.bundleID == def }) {
            browserPopup.selectItem(at: i)
        }
        browserPopup.target = self
        browserPopup.action = #selector(refresh)
        for k in DataKind.allCases { boxes[k] = NSButton(checkboxWithTitle: k.rawValue, target: nil, action: nil) }
        note.font = .systemFont(ofSize: 11)
        note.textColor = .secondaryLabelColor
        fdaButton.target = self
        fdaButton.action = #selector(openFDA)
        fdaButton.controlSize = .small
        let csv = NSButton(title: "Import Passwords from a CSV File…", target: self, action: #selector(importCSV))
        csv.controlSize = .small
        let checks = NSStackView(views: DataKind.allCases.map { boxes[$0]! })
        checks.orientation = .vertical
        checks.alignment = .leading
        checks.spacing = 4
        let stack = NSStackView(views: sources.isEmpty
                                ? [NSTextField(labelWithString: "No other browser was found on this Mac."), csv]
                                : [browserPopup, checks, note, fdaButton, csv])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor), stack.trailingAnchor.constraint(equalTo: trailingAnchor),
            stack.topAnchor.constraint(equalTo: topAnchor), stack.bottomAnchor.constraint(equalTo: bottomAnchor),
            note.widthAnchor.constraint(equalToConstant: 340),
        ])
        refresh()
    }
    required init?(coder: NSCoder) { fatalError() }

    var source: BrowserSource? { sources.indices.contains(browserPopup.indexOfSelectedItem) ? sources[browserPopup.indexOfSelectedItem] : nil }

    @objc func refresh() {
        guard let s = source else { return }
        var reasons: [String] = []
        for k in DataKind.allCases {
            let why = s.unsupported(k)
            boxes[k]!.isEnabled = why == nil
            boxes[k]!.state = why == nil ? .on : .off
            if let why, !reasons.contains(why) { reasons.append(why) }
        }
        if case .chromium(let service) = s.engine {
            reasons.append("For cookies and passwords macOS asks you to let \(appName) read “\(service)” from your Keychain: click Always Allow, or Allow.")
        }
        note.stringValue = reasons.joined(separator: "\n")
        fdaButton.isHidden = !reasons.contains { $0.contains("Full Disk Access") }
    }
    var chosen: Set<DataKind> { Set(DataKind.allCases.filter { boxes[$0]!.isEnabled && boxes[$0]!.state == .on }) }

    @objc func openFDA() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!)
    }
    @objc func importCSV() { Importer.importCSV() }
}

enum Importer {
    /// Shows the import window. On first launch "Not now" replaces Cancel.
    static func run(firstLaunch: Bool) {
        let v = ImportView()
        let alert = NSAlert()
        alert.messageText = firstLaunch ? "Bring your data from another browser?" : "Import from another browser"
        alert.informativeText = "Bookmarks, history, cookies (so you stay signed in) and passwords. Nothing leaves this Mac."
        alert.addButton(withTitle: "Import")
        alert.addButton(withTitle: firstLaunch ? "Not Now" : "Cancel")
        v.frame.size = v.fittingSize
        alert.accessoryView = v
        if firstLaunch { defaults.set(true, forKey: "importOffered") }
        guard alert.runModal() == .alertFirstButtonReturn, let source = v.source, !v.chosen.isEmpty else { return }
        let kinds = v.chosen
        // Progress: reading is the first half, saving into the browser the second.
        let busy = NSAlert()
        busy.messageText = "Importing from \(source.name)"
        busy.addButton(withTitle: "Hide")
        let bar = NSProgressIndicator(frame: NSRect(x: 0, y: 22, width: 320, height: 20))
        bar.isIndeterminate = false
        bar.minValue = 0
        bar.maxValue = 1
        let label = NSTextField(labelWithString: "Starting…")
        label.frame = NSRect(x: 0, y: 0, width: 320, height: 18)
        label.font = .systemFont(ofSize: 11)
        label.textColor = .secondaryLabelColor
        let box = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 44))
        box.addSubview(bar)
        box.addSubview(label)
        busy.accessoryView = box
        func update(_ text: String, _ f: Double) {
            DispatchQueue.main.async { label.stringValue = text; bar.doubleValue = f }
        }
        DispatchQueue.global(qos: .userInitiated).async {
            let data = source.read(kinds) { t, f in update(t, f * 0.5) }
            var saved = 0
            if kinds.contains(.passwords) {
                for (i, l) in data.logins.enumerated() {
                    if Passwords.save(l) { saved += 1 }
                    update("Saving passwords to the Keychain… \(i + 1) of \(data.logins.count)", 0.5 + 0.2 * Double(i + 1) / Double(data.logins.count))
                }
            }
            DispatchQueue.main.async {
                var done: [String] = []
                update("Adding bookmarks and history…", 0.72)
                if kinds.contains(.bookmarks) { done.append("\(Bookmarks.shared.add(data.bookmarks, from: source.name)) bookmarks") }
                if kinds.contains(.history) { History.shared.merge(data.history); done.append("\(data.history.count) history entries") }
                if kinds.contains(.passwords) { done.append("\(saved) passwords") }
                let group = DispatchGroup()
                if kinds.contains(.cookies) {
                    let store = WKWebsiteDataStore.default().httpCookieStore
                    let n = data.cookies.count
                    var set = 0
                    for c in data.cookies {
                        group.enter()
                        store.setCookie(c) {
                            set += 1
                            if set % 25 == 0 || set == n { update("Adding cookies… \(set) of \(n)", 0.75 + 0.25 * Double(set) / Double(n)) }
                            group.leave()
                        }
                    }
                    done.append("\(n) cookies")
                }
                group.notify(queue: .main) {
                    update("Done", 1)
                    NSApp.abortModal()
                    let a = NSAlert()
                    a.messageText = "Imported from \(source.name)"
                    a.informativeText = "Brought in " + done.joined(separator: ", ") + "."
                        + (data.problems.isEmpty ? "" : "\n\nCouldn't read:\n" + data.problems.joined(separator: "\n"))
                        + (kinds.contains(.cookies) ? "\n\nReload open pages to use the imported sign-ins." : "")
                    a.runModal()
                }
            }
        }
        busy.runModal()
    }

    static func importCSV() {
        let p = NSOpenPanel()
        p.allowedContentTypes = [.commaSeparatedText]
        p.message = "Choose a passwords file exported from Chrome, Safari, Firefox, Edge or a password manager"
        guard p.runModal() == .OK, let u = p.url, let text = try? String(contentsOf: u, encoding: .utf8) else { return }
        let logins = PasswordCSV.parse(text)
        let saved = logins.filter { Passwords.save($0) }.count
        let a = NSAlert()
        a.messageText = logins.isEmpty ? "No passwords found in that file" : "Imported \(saved) passwords"
        a.informativeText = logins.isEmpty ? "It needs url, username and password columns."
            : "They're in your Keychain. You can now delete \(u.lastPathComponent): it holds your passwords unencrypted."
        a.runModal()
    }

    static func exportCSV() {
        let logins = Passwords.all()
        guard !logins.isEmpty else {
            let a = NSAlert(); a.messageText = "No saved passwords to export"; a.runModal(); return
        }
        let p = NSSavePanel()
        p.nameFieldStringValue = "SFW Browser Passwords.csv"
        p.message = "The file will hold \(logins.count) passwords unencrypted. Keep it safe and delete it when you're done."
        guard p.runModal() == .OK, let u = p.url else { return }
        try? PasswordCSV.write(logins).write(to: u, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: u.path)
    }
}
