// Plugins, version 1 (plugins/SPEC.md): the plugin folders in Resources/plugins, their state in plugins.json, the
// Plugins page (sfwb://plugins), the toolbar icons with their popups, and window.sfwb, the popups' only way to the host.
import Cocoa
import WebKit

/// Whether the browser can listen to its own sound (systemsound.swift). Here because a panel that offers it is taller.
/// Not in the released app yet: it hasn't been tried with real sound and the permission question.
let systemSoundSupported: Bool = { if #available(macOS 14.2, *) { return Bundle.main.bundleIdentifier != "app.sfwb.browser" } else { return false } }()

extension Notification.Name { static let sfwbPlugins = Notification.Name("sfwbPlugins") }
let pluginsURL = URL(string: "sfwb://plugins")!

/// What an official plugin's native part does: answers sfwb.call from its popup; with a download of its own before it can
/// run (Video Downloader's helpers), tells the Plugins page how that goes and takes its Cancel and Try Again.
protocol PluginModule: AnyObject {
    func call(_ name: String, _ args: [String: Any], reply: @escaping (Any?, String?) -> Void)
    /// { state, text, done, total }; nil: no download of its own.
    var setupState: [String: Any]? { get }
    func setupAction(_ action: String)
}
extension PluginModule {
    var setupState: [String: Any]? { nil }
    func setupAction(_ action: String) {}
}

struct Plugin {
    let id: String, dir: URL, manifest: [String: Any]
    var name: String { manifest["name"] as? String ?? id }
    var version: String { manifest["version"] as? String ?? "" }
    var summary: String { manifest["description"] as? String ?? "" }
    var author: String { manifest["author"] as? String ?? "" }
    var official: Bool { manifest["official"] as? Bool == true }
    var defaultEnabled: Bool { manifest["defaultEnabled"] as? Bool == true }
    var settings: [[String: Any]] { (manifest["settings"] as? [[String: Any]] ?? []).filter { $0["key"] is String } }
    var icon: URL? { (manifest["icon"] as? String).flatMap(file) }
    var popup: URL? { (manifest["popup"] as? String).flatMap(file) }
    /// The popup's size: "popupSize": [width, height], 320 by 380 when not given; "popupSizeMac" where the system sound can be used.
    var popupSize: NSSize {
        let s = (((systemSoundSupported ? manifest["popupSizeMac"] : nil) ?? manifest["popupSize"]) as? [NSNumber])?.map { CGFloat(min(800, max(120, $0.doubleValue))) } ?? []
        return s.count == 2 ? NSSize(width: s[0], height: s[1]) : NSSize(width: 320, height: 380)
    }
    /// A file of the plugin by its relative path; nothing outside its folder.
    func file(_ path: String) -> URL? {
        let u = dir.appendingPathComponent(path).standardizedFileURL
        return u.path.hasPrefix(dir.standardizedFileURL.path + "/") && FileManager.default.fileExists(atPath: u.path) ? u : nil
    }
    /// The toolbar icon, drawn in the toolbar's colour (the SVG uses currentColor, which renders black: a template).
    var image: NSImage {
        if let u = icon, let i = NSImage(contentsOf: u) { i.isTemplate = true; i.size = NSSize(width: 16, height: 16); return i }
        return NSImage(systemSymbolName: "puzzlepiece.extension", accessibilityDescription: nil)!
    }
}

final class Plugins: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    static let shared = Plugins()
    static var folder = ProcessInfo.processInfo.environment["SFWB_PLUGINS"].map { URL(fileURLWithPath: $0) }
        ?? Bundle.main.resourceURL!.appendingPathComponent("plugins")
    /// Native parts of official plugins, by id.
    var modules: [String: PluginModule] = [:]
    private(set) var all: [Plugin] = []
    /// plugins.json: { id: { enabled, settings: {…}, storage: {…} } }
    private var state: [String: [String: Any]] = [:]
    private let file = supportDir.appendingPathComponent("plugins.json")

    override init() {
        super.init()
        state = readKept(file) { try JSONSerialization.jsonObject(with: $0) as? [String: [String: Any]] } ?? [:]
        let dirs = (try? FileManager.default.contentsOfDirectory(at: Plugins.folder, includingPropertiesForKeys: nil)) ?? []
        all = dirs.compactMap(Plugins.load).sorted { $0.name < $1.name }
    }

    /// A plugin folder, if its manifest is valid: an id of lowercase letters, digits and dashes equal to the folder's name;
    /// only official plugins may ask for downloads or a helper.
    static func load(_ dir: URL) -> Plugin? {
        guard let d = try? Data(contentsOf: dir.appendingPathComponent("plugin.json")),
              let m = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let id = m["id"] as? String,
              id == dir.lastPathComponent, !id.isEmpty, id.allSatisfy({ ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" })
        else { return nil }
        let p = Plugin(id: id, dir: dir.standardizedFileURL, manifest: m)
        let perms = m["permissions"] as? [String] ?? []
        if !p.official && (perms.contains("downloads") || perms.contains("helper") || m["helpers"] != nil) { return nil }
        return p
    }

    func plugin(_ id: String) -> Plugin? { all.first { $0.id == id } }

    func enabled(_ id: String) -> Bool {
        guard let p = plugin(id) else { return false }
        return state[id]?["enabled"] as? Bool ?? p.defaultEnabled
    }
    func setEnabled(_ id: String, _ on: Bool) {
        guard plugin(id) != nil, on != enabled(id) else { return }
        state[id, default: [:]]["enabled"] = on
        save(id)
    }
    /// Every setting of a plugin, the saved value or the manifest's default.
    func settings(_ id: String) -> [String: Any] {
        var out: [String: Any] = [:]
        let saved = state[id]?["settings"] as? [String: Any] ?? [:]
        for s in plugin(id)?.settings ?? [] { let k = s["key"] as! String; out[k] = saved[k] ?? s["default"] ?? NSNull() }
        return out
    }
    func setting(_ id: String, _ key: String) -> Any? { settings(id)[key] }
    /// Saves a setting after checking it against its declaration (type, number range).
    @discardableResult
    func set(_ id: String, _ key: String, _ value: Any) -> Bool {
        guard let s = plugin(id)?.settings.first(where: { $0["key"] as? String == key }) else { return false }
        var v: Any
        switch s["type"] as? String {
        case "boolean":
            guard let b = value as? Bool ?? (value as? NSNumber)?.boolValue else { return false }
            v = b
        case "number":
            guard var n = (value as? NSNumber)?.doubleValue ?? Double(value as? String ?? ""), n.isFinite else { return false }
            if let lo = (s["min"] as? NSNumber)?.doubleValue { n = max(lo, n) }
            if let hi = (s["max"] as? NSNumber)?.doubleValue { n = min(hi, n) }
            v = n == n.rounded() ? Int(n) as Any : n
        default:
            guard let t = value as? String else { return false }
            v = String(t.prefix(1000))
        }
        var all = state[id]?["settings"] as? [String: Any] ?? [:]
        all[key] = v
        state[id, default: [:]]["settings"] = all
        save(id)
        return true
    }
    func storage(_ id: String, _ key: String) -> Any? { (state[id]?["storage"] as? [String: Any])?[key] }
    func setStorage(_ id: String, _ key: String, _ value: Any?) {
        var s = state[id]?["storage"] as? [String: Any] ?? [:]
        s[key] = value is NSNull ? nil : value
        state[id, default: [:]]["storage"] = s
        save(id, notify: false)
    }
    private func save(_ id: String, notify: Bool = true) {
        if let d = try? JSONSerialization.data(withJSONObject: state, options: [.prettyPrinted, .sortedKeys]) { try? d.write(to: file, options: .atomic) }
        if notify { NotificationCenter.default.post(name: .sfwbPlugins, object: id) }
    }

    // MARK: the Plugins page

    func html() -> String {
        let only = defaults.bool(forKey: "pluginsOnlyEnabled")
        let states = Dictionary(uniqueKeysWithValues: all.filter { enabled($0.id) }.compactMap { p in modules[p.id]?.setupState.map { (p.id, $0) } })
        let setups = (try? JSONSerialization.data(withJSONObject: states)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        let cards = all.map { p -> String in
            let on = enabled(p.id), values = settings(p.id)
            let icon = (try? p.icon.map { try Data(contentsOf: $0).base64EncodedString() }) ?? nil
            let rows = p.settings.map { s -> String in
                let k = s["key"] as! String, label = esc(s["label"] as? String ?? k), v = values[k]
                let attrs = "data-key=\"\(esc(k))\" id=\"\(esc(p.id + "." + k))\""
                switch s["type"] as? String {
                case "boolean":
                    let warn = (s["warning"] as? String).map { "<p class=warn>\(esc($0))</p>" } ?? ""
                    return "<label class=row><input type=checkbox role=switch \(attrs) \((v as? Bool) == true ? "checked" : "")><span>\(label)</span></label>\(warn)"
                case "number":
                    let lim = ["min", "max"].compactMap { m in (s[m] as? NSNumber).map { "\(m)=\"\($0)\"" } }.joined(separator: " ")
                    return "<label class=row><span>\(label)</span><input type=number \(lim) \(attrs) value=\"\(esc("\(v ?? "")"))\"></label>"
                default:
                    return "<label class=row><span>\(label)</span><input type=text \(attrs) value=\"\(esc("\(v ?? "")"))\"></label>"
                }
            }.joined()
            return """
            <section class=card data-id="\(esc(p.id))" data-on="\(on)">
              <header><span class=icon style="-webkit-mask-image:url(data:image/svg+xml;base64,\(icon ?? ""))"></span>
                <div class=title><h2>\(esc(p.name))</h2><span class=meta>\(esc(p.version))\(p.official ? " · Official" : "")\(p.author.isEmpty ? "" : " · " + esc(p.author))</span></div>
                <input type=checkbox role=switch class=onoff aria-label="\(esc(p.name))" \(on ? "checked" : "")></header>
              <p class=desc>\(esc(p.summary))</p>
              <div class=setup role=status hidden><p></p><button class=act></button><progress max=1></progress></div>
              <div class=settings>\(rows)</div>
            </section>
            """
        }.joined()
        return """
        <!doctype html><html><head><meta charset=utf-8><title>Plugins</title><style>
        :root { color-scheme: light dark; --ink: #0b5e4e; }
        @media (prefers-color-scheme: dark) { :root { --ink: #6fd6b9; } }
        body { font: 13px -apple-system, system-ui; margin: 0 auto; max-width: 760px; padding: 24px; }
        .top { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
        h1 { font-size: 22px; margin: 0; flex: 1; }
        .card { border: 1px solid #8884; border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }
        .card header { display: flex; align-items: center; gap: 12px; }
        .icon { width: 24px; height: 24px; flex: none; background: var(--ink); -webkit-mask-size: contain; -webkit-mask-repeat: no-repeat; -webkit-mask-position: center; }
        .title { flex: 1; } h2 { font-size: 15px; margin: 0; } .meta { font-size: 11px; opacity: .7; }
        .desc { margin: 8px 0; }
        .settings { display: grid; gap: 8px; } .card[data-on=false] .settings { opacity: .55; }
        .row { display: flex; align-items: center; gap: 8px; } .row input[type=number] { width: 64px; font: inherit; }
        .warn { margin: -4px 0 0 34px; font-size: 11px; opacity: .8; max-width: 560px; }
        .setup { display: grid; grid-template-columns: 1fr auto; gap: 6px 10px; align-items: center; margin: 0 0 8px; }
        .setup p { margin: 0; } .setup.err p { color: #d24a3f; } .setup progress { width: 100%; accent-color: #0f7a63; }
        [hidden] { display: none !important; }
        input[role=switch] { appearance: none; width: 30px; height: 18px; border-radius: 9px; background: #8886; position: relative;
          flex: none; margin: 0; cursor: default; transition: background .15s; }
        input[role=switch]::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%;
          background: #fff; box-shadow: 0 1px 2px #0004; transition: left .15s; }
        input[role=switch]:checked { background: #0f7a63; } input[role=switch]:checked::after { left: 14px; }
        input:focus-visible { outline: 2px solid #3a8ee6; outline-offset: 2px; }
        body.only .card[data-on=false] { display: none; }
        @media (prefers-reduced-motion: reduce) { input[role=switch], input[role=switch]::after { transition: none; } }
        </style></head><body class="\(only ? "only" : "")">
        <div class=top><h1>Plugins</h1><label class=row><input type=checkbox id=only \(only ? "checked" : "")>Show only enabled</label></div>
        <div id=list>\(cards.isEmpty ? "<p>No plugins.</p>" : cards)</div>
        <script>
        const post = m => webkit.messageHandlers.sfwbPlugins.postMessage(m);
        only.onchange = () => { document.body.classList.toggle('only', only.checked); post({ onlyEnabled: only.checked }); };
        // A plugin's own download (Video Downloader's helpers): a line, a bar, Cancel or Try Again. The host calls this as it goes.
        window.setupChanged = (id, s, on) => {
          const card = document.querySelector(`.card[data-id="${id}"]`), row = card && card.querySelector('.setup');
          if (!row) return;
          card.dataset.on = on;
          card.querySelector('.onoff').checked = on;
          row.hidden = !s || !on || s.state === 'ready' || s.state === 'idle';
          if (row.hidden) return;
          row.classList.toggle('err', s.state === 'error');
          row.querySelector('p').textContent = s.text;
          const bar = row.querySelector('progress'), act = row.querySelector('.act');
          bar.hidden = s.state !== 'downloading';
          bar.value = s.total ? s.done / s.total : 0;
          const a = { downloading: ['cancel', 'Cancel'], held: ['cancel', 'Cancel'], error: ['retry', 'Try Again'] }[s.state];
          act.hidden = !a;
          if (a) { act.dataset.action = a[0]; act.textContent = a[1]; }
        };
        for (const [id, s] of Object.entries(\(setups))) setupChanged(id, s, true);
        for (const card of document.querySelectorAll('.card')) {
          const id = card.dataset.id;
          card.querySelector('.onoff').onchange = e => { card.dataset.on = e.target.checked; post({ id, enabled: e.target.checked }); };
          card.querySelector('.setup .act').onclick = e => post({ id, setup: e.target.dataset.action });
          for (const i of card.querySelectorAll('.settings input')) i.onchange = () => post({ id, key: i.dataset.key,
            value: i.type === 'checkbox' ? i.checked : i.type === 'number' ? Number(i.value) : i.value });
        }
        </script></body></html>
        """
    }

    /// The Plugins page and the popups' bridge both post here; replies go to the bridge only.
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        // Only the Plugins page itself (an sfwb:// page the browser loads); websites can't get that origin.
        guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == "sfwb", m.webView?.url == pluginsURL,
              let body = m.body as? [String: Any] else { return }
        if let only = body["onlyEnabled"] as? Bool { defaults.set(only, forKey: "pluginsOnlyEnabled"); return }
        guard let id = body["id"] as? String, let p = plugin(id) else { return }
        if let on = body["enabled"] as? Bool { setEnabled(id, on); return }
        if let action = body["setup"] as? String { modules[id]?.setupAction(action); return }
        guard let key = body["key"] as? String, let value = body["value"] else { return }
        // A setting with a warning (torrents) is confirmed when it's turned on; Cancel leaves it off.
        if let s = p.settings.first(where: { $0["key"] as? String == key }), let warning = s["warning"] as? String,
           (value as? Bool) == true, (setting(id, key) as? Bool) != true {
            let a = NSAlert()
            a.messageText = "Turn on “\(s["label"] as? String ?? key)”?"
            a.informativeText = warning
            a.addButton(withTitle: "Turn On Anyway")
            a.addButton(withTitle: "Cancel")
            let web = m.webView
            let done: (NSApplication.ModalResponse) -> Void = { r in
                if r == .alertFirstButtonReturn { self.set(id, key, true) } else { web?.loadHTMLString(self.html(), baseURL: pluginsURL) }
            }
            if let w = web?.window { a.beginSheetModal(for: w, completionHandler: done) } else { done(a.runModal()) }
            return
        }
        if !set(id, key, value) { m.webView?.loadHTMLString(html(), baseURL: pluginsURL) }
    }

    // MARK: window.sfwb, for popups

    /// The bridge runs in a world of its own, out of the popup's reach; the popup gets window.sfwb, which talks to it
    /// through DOM events carrying JSON. The host knows which plugin asks by the web view, never by what it says.
    static let world = WKContentWorld.world(name: "sfwb-plugins")
    static let api = """
    (() => {
      const pending = new Map(), handlers = {};
      let next = 0;
      addEventListener('sfwb-reply', e => {
        const r = JSON.parse(e.detail), p = pending.get(r.n);
        if (!p) return;
        pending.delete(r.n);
        if (r.error) p[1](new Error(r.error)); else p[0](r.value);
      });
      addEventListener('sfwb-event', e => {
        const r = JSON.parse(e.detail);
        for (const fn of handlers[r.event] || []) { try { fn(r.data); } catch (err) { console.error(err); } }
      });
      const ask = (op, args) => new Promise((ok, fail) => {
        const n = ++next;
        pending.set(n, [ok, fail]);
        dispatchEvent(new CustomEvent('sfwb-ask', { detail: JSON.stringify({ n, op, args: args === undefined ? null : args }) }));
      });
      const api = {
        storage: Object.freeze({ get: key => ask('storage.get', { key }), set: (key, value) => ask('storage.set', { key, value }) }),
        settings: Object.freeze({ get: () => ask('settings.get') }),
        on: (event, fn) => { if (typeof fn === 'function') (handlers[event] = handlers[event] || []).push(fn); },
        call: (name, args) => ask('call', { name, args: args === undefined ? {} : args }),
      };
      Object.defineProperty(window, 'sfwb', { value: Object.freeze(api), enumerable: true });
    })();
    """
    static let relay = """
    addEventListener('sfwb-ask', async e => {
      let m;
      try { m = JSON.parse(e.detail); } catch (err) { return; }
      let r;
      try { r = { n: m.n, value: await webkit.messageHandlers.sfwbPlugin.postMessage({ op: m.op, args: m.args }) }; }
      catch (err) { r = { n: m.n, error: String(err && err.message || err) }; }
      dispatchEvent(new CustomEvent('sfwb-reply', { detail: JSON.stringify(r) }));
    });
    window.__sfwbEmit = (event, data) => dispatchEvent(new CustomEvent('sfwb-event', { detail: JSON.stringify({ event, data }) }));
    """
    /// Open popups' web views and their plugin.
    private let popups = NSMapTable<WKWebView, NSString>.weakToStrongObjects()

    func configuration(for p: Plugin) -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()   // nothing shared with the sites in the tabs
        c.userContentController.addUserScript(WKUserScript(source: Plugins.api, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        c.userContentController.addUserScript(WKUserScript(source: Plugins.relay, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Plugins.world))
        c.userContentController.addScriptMessageHandler(self, contentWorld: Plugins.world, name: "sfwbPlugin")
        if let rules = Plugins.offline { c.userContentController.add(rules) }
        return c
    }
    /// Popups are local pages: they don't reach the network (which would go around the VPN).
    static var offline: WKContentRuleList?
    static func prepare(_ done: @escaping () -> Void = {}) {
        let json = "[" + ["^https?://", "^wss?://", "^ftp://"].map { #"{"trigger":{"url-filter":"\#($0)"},"action":{"type":"block"}}"# }.joined(separator: ",") + "]"
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "sfwb-plugin-popups", encodedContentRuleList: json) { l, _ in
            offline = l
            done()
        }
    }
    func register(_ web: WKWebView, for p: Plugin) { popups.setObject(p.id as NSString, forKey: web) }

    /// Sends a host event to every open popup of a plugin.
    func emit(_ id: String, _ event: String, _ data: Any) {
        for case let web as WKWebView in popups.keyEnumerator().allObjects where popups.object(forKey: web) as String? == id {
            web.callAsyncJavaScript("window.__sfwbEmit && __sfwbEmit(event, data)", arguments: ["event": event, "data": data], in: nil, in: Plugins.world)
        }
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let web = m.webView, let id = popups.object(forKey: web) as String?, let p = plugin(id), enabled(id),
              let body = m.body as? [String: Any], let op = body["op"] as? String else { return replyHandler(nil, "Not allowed.") }
        let args = body["args"] as? [String: Any] ?? [:]
        switch op {
        case "storage.get": replyHandler((args["key"] as? String).flatMap { storage(id, $0) } ?? NSNull(), nil)
        case "storage.set":
            guard let k = args["key"] as? String else { return replyHandler(nil, "A key is needed.") }
            setStorage(id, k, args["value"]); replyHandler(NSNull(), nil)
        case "settings.get": replyHandler(settings(id), nil)
        case "call":
            guard p.official, let module = modules[id], let name = args["name"] as? String else { return replyHandler(nil, "Not allowed.") }
            module.call(name, args["args"] as? [String: Any] ?? [:]) { v, e in replyHandler(v ?? NSNull(), e) }
        default: replyHandler(nil, "Unknown request.")
        }
    }
}

// MARK: toolbar icons and popups

/// One plugin's popup: its page in a web view, opened from the toolbar in a popover. Like the shield's panel, it grows
/// out of its icon and its content drops in (not with Reduce Motion).
final class PluginPopup: NSViewController, WKNavigationDelegate {
    let plugin: Plugin
    let web: WKWebView
    private var loaded = false
    private var onLoad: [() -> Void] = []

    init(_ p: Plugin) {
        plugin = p
        web = WKWebView(frame: NSRect(origin: .zero, size: p.popupSize), configuration: Plugins.shared.configuration(for: p))
        super.init(nibName: nil, bundle: nil)
        web.setValue(false, forKey: "drawsBackground")   // the popover's own material shows through
        web.navigationDelegate = self
        Plugins.shared.register(web, for: p)
        if let u = p.popup { web.loadFileURL(u, allowingReadAccessTo: p.dir) }
    }
    required init?(coder: NSCoder) { fatalError() }
    override func loadView() { view = web; preferredContentSize = plugin.popupSize }
    override func viewWillAppear() {
        super.viewWillAppear()
        ShieldPanel.dropIn([web])
    }
    /// Runs once the page has loaded (at most half a second later), so the popover never opens empty.
    func whenLoaded(_ f: @escaping () -> Void) {
        if loaded { return f() }
        onLoad.append(f)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.finish() }
    }
    private func finish() { loaded = true; let fs = onLoad; onLoad = []; fs.forEach { $0() } }
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) { finish() }
    /// The popup stays on its own files.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let u = a.request.url
        let inside = u?.isFileURL == true && u!.standardizedFileURL.path.hasPrefix(plugin.dir.path + "/")
        decisionHandler(inside || u?.absoluteString == "about:blank" ? .allow : .cancel)
    }
}

/// The enabled plugins' icons next to the shield, and their popovers.
final class PluginBar: NSStackView, NSPopoverDelegate {
    private var popovers: [String: NSPopover] = [:]
    private var closedAt: [String: Date] = [:]
    private(set) var buttons: [NSButton] = []

    init() {
        super.init(frame: .zero)
        spacing = 6
        setHuggingPriority(.required, for: .horizontal)
        rebuild()
        NotificationCenter.default.addObserver(self, selector: #selector(rebuild), name: .sfwbPlugins, object: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc func rebuild() {
        let shown = Plugins.shared.all.filter { Plugins.shared.enabled($0.id) && $0.popup != nil }
        for (id, p) in popovers where !shown.contains(where: { $0.id == id }) { p.close(); popovers[id] = nil }
        guard shown.map(\.id) != buttons.map({ $0.identifier?.rawValue ?? "" }) else { return }
        buttons.forEach { $0.removeFromSuperview() }
        buttons = shown.map { p in
            let b = NSButton(image: p.image, target: self, action: #selector(toggle(_:)))
            b.identifier = NSUserInterfaceItemIdentifier(p.id)
            b.isBordered = false
            b.imagePosition = .imageOnly
            b.contentTintColor = .labelColor
            b.toolTip = p.name
            b.setAccessibilityLabel(p.name)
            b.translatesAutoresizingMaskIntoConstraints = false
            b.widthAnchor.constraint(equalToConstant: 22).isActive = true
            addArrangedSubview(b)
            return b
        }
        isHidden = buttons.isEmpty
    }

    @objc func toggle(_ b: NSButton) {
        guard let id = b.identifier?.rawValue, let p = Plugins.shared.plugin(id) else { return }
        if let o = popovers[id], o.isShown { o.performClose(nil); return }
        // A click on the icon first closes the transient popover (mouse down outside it), then lands here: don't reopen it.
        if Date().timeIntervalSince(closedAt[id] ?? .distantPast) < 0.3 { return }
        let o = popovers[id] ?? {
            let o = NSPopover()
            o.behavior = .transient
            o.animates = true
            o.delegate = self
            o.contentViewController = PluginPopup(p)
            popovers[id] = o
            return o
        }()
        (o.contentViewController as? PluginPopup)?.whenLoaded { [weak self, weak b] in
            guard let self, let b, b.window != nil, !o.isShown, self.popovers[id] === o else { return }
            o.show(relativeTo: b.bounds, of: b, preferredEdge: .maxY)
        }
    }
    var isShowing: Bool { popovers.values.contains { $0.isShown } }
    func popover(_ id: String) -> NSPopover? { popovers[id] }
    func popoverDidClose(_ n: Notification) {
        if let id = popovers.first(where: { $0.value === n.object as? NSPopover })?.key { closedAt[id] = Date() }
    }
    /// Panic: every popup closes at once, with no animation.
    func closeAll() {
        for p in popovers.values where p.isShown {
            p.animates = false
            p.close()
            p.animates = true
        }
    }
}

/// The browser's own pages (sfwb://history, downloads, plugins) are loaded as HTML with an sfwb:// address; WebKit
/// loads such a page only when something handles the scheme. Nothing is fetched from it, except Video Downloader's saved
/// videos (sfwb://offline/<id>), read from the disk while that plugin is on.
final class InternalPages: NSObject, WKURLSchemeHandler {
    static let shared = InternalPages()
    func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
        if t.request.url?.host == "offline", VideoDownloader.shared.enabled { return VideoDownloader.shared.serve(t) }
        t.didFailWithError(URLError(.unsupportedURL))
    }
    func webView(_ w: WKWebView, stop t: WKURLSchemeTask) { VideoDownloader.shared.stop(t) }
}
