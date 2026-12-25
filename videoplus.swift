// Video+ player, the host side of the official plugin (plugins/video-plus), like desktop/video-plus.js. Its page.js runs
// in every website frame and says which video or audio the person uses; here that becomes the one the floating buttons and
// the panel work on. Also kept here: the preferences, where videos were left (watched.json, by a hash of the address), a
// speed for each tab, and the floating buttons, each a small panel of its own.
import Cocoa
import CryptoKit
import WebKit

final class VideoPlus: NSObject, PluginModule, WKScriptMessageHandlerWithReply {
    static let shared = VideoPlus()
    static let id = "video-plus"
    /// page.js runs here, out of the pages' reach.
    static let world = WKContentWorld.world(name: "sfwb-plus")
    static let source: String? = Plugins.shared.plugin(id)?.file("page.js").flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    /// Set by the app: the tab in front, and whether buttons may show (not while hidden by the panic key, nor with no window open).
    static var frontTab: () -> WKWebView? = { nil }
    static var mayFloat: () -> Bool = { true }

    struct Prefs: Equatable {
        var resume = true, intro = true, next = false, silence = false, system = false, noise = 0, buttons: [String] = [], opacity = 0.5, hover = 1.0
        init(_ d: [String: Any] = [:]) {
            resume = d["resume"] as? Bool ?? resume
            intro = d["intro"] as? Bool ?? intro
            next = d["next"] as? Bool ?? next
            silence = d["silence"] as? Bool ?? silence
            system = d["system"] as? Bool ?? system
            if let n = d["noise"] as? Int, (0...3).contains(n) { noise = n }
            if let b = d["buttons"] as? [Any] { let picked = b.compactMap { $0 as? String }; buttons = MediaButton.all.map(\.id).filter(picked.contains) }
            if let o = d["opacity"] as? Double, o.isFinite { opacity = min(1, max(0.1, o)) }
            if let h = d["hover"] as? Double, h.isFinite { hover = min(1, max(0.1, h)) }
        }
        var json: [String: Any] {
            ["resume": resume, "intro": intro, "next": next, "silence": silence, "system": system, "noise": noise, "buttons": buttons, "opacity": opacity, "hover": hover]
        }
    }
    /// The media in use: what page.js last said of it, and where it is.
    struct Media {
        let id: String, playing: Bool, chosen: Bool, audible: Bool, muted: Bool, live: Bool, volume: Double, sound: String?
        weak var web: WKWebView?
        var page = "", frame: WKFrameInfo?
        init?(_ d: [String: Any]) {
            guard let i = d["id"] as? String else { return nil }
            func flag(_ k: String) -> Bool { d[k] as? Bool ?? false }
            id = i; playing = flag("playing"); chosen = flag("chosen"); audible = flag("audible"); muted = flag("muted"); live = flag("live")
            volume = d["volume"] as? Double ?? 1
            sound = d["sound"] as? String
        }
    }
    private(set) var prefs = Prefs()
    private(set) var media: Media?
    private let rates = NSMapTable<WKWebView, NSNumber>.weakToStrongObjects()
    private let handled = NSHashTable<WKUserContentController>.weakObjects(), scripted = NSHashTable<WKUserContentController>.weakObjects()
    private let pages = NSHashTable<WKWebView>.weakObjects()
    /// The frames page.js runs in, by the name it gave itself.
    private struct Place { weak var web: WKWebView?; let frame: WKFrameInfo }
    private var frames: [String: Place] = [:]
    private var wasOn = false, telling = false
    /// The Mac's own way to the sound of every site, when the person turned it on (systemsound.swift).
    let system = SystemSound()
    private var hears: Bool { prefs.system && SystemSound.supported }
    var enabled: Bool { Plugins.shared.enabled(VideoPlus.id) }

    override init() {
        super.init()
        prefs = Prefs(Plugins.shared.storage(VideoPlus.id, "prefs") as? [String: Any] ?? [:])
        watched = readKept(file) { try JSONSerialization.jsonObject(with: $0) as? [String: [[Double]]] } ?? [:]
        wasOn = enabled
        Plugins.shared.modules[VideoPlus.id] = self
        system.onQuiet = { [weak self] q in if let m = self?.media { self?.tell(m.page, "quiet(q)", ["q": q]) } }
        system.onChange = { [weak self] in self?.changed() }
        NotificationCenter.default.addObserver(forName: .sfwbPlugins, object: nil, queue: .main) { [weak self] _ in self?.pluginChanged() }
        // A screen was unplugged or its size changed: no button stays out of reach.
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            self?.buttons.forEach { $0.value.place(at: self!.spot($0.key)) }
        }
    }

    // MARK: the pages

    /// A tab's web view (see VideoDownloader.attach: turned off, the handler goes, and page.js stops at its first line).
    func attach(_ web: WKWebView) {
        pages.add(web)
        sync(web.configuration.userContentController)
    }
    private func sync(_ c: WKUserContentController) {
        if !enabled {
            if handled.contains(c) { c.removeScriptMessageHandler(forName: "sfwbPlus", contentWorld: VideoPlus.world) }
            handled.remove(c)
            return
        }
        if !handled.contains(c) { c.addScriptMessageHandler(self, contentWorld: VideoPlus.world, name: "sfwbPlus"); handled.add(c) }
        if !scripted.contains(c), let js = VideoPlus.source {
            c.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: VideoPlus.world))
            scripted.add(c)
        }
    }
    private func pluginChanged() {
        guard enabled != wasOn else { return }
        wasOn = enabled
        for w in pages.allObjects { sync(w.configuration.userContentController) }
        if enabled {
            // The pages already open: their main frames, and the frames that had it before (WebKit offers no way into the others until they load).
            if let js = VideoPlus.source { for w in pages.allObjects { w.evaluateJavaScript(js + "\n;0", in: nil, in: VideoPlus.world) { _ in } } }
            for (name, p) in frames where !p.frame.isMainFrame { tell(name, "on()") }
        } else {
            save()
            for name in frames.keys { tell(name, "off()") }
            media = nil
            rates.removeAllObjects()
            system.reset()
        }
        showButtons()
        changed()
    }
    /// Runs __sfwbPlus.<call> in a frame; one that is gone is forgotten.
    private func tell(_ name: String, _ call: String, _ args: [String: Any] = [:], failed: (() -> Void)? = nil) {
        guard let p = frames[name], let web = p.web else { frames[name] = nil; failed?(); return }
        web.callAsyncJavaScript("if (!window.__sfwbPlus) throw 0; __sfwbPlus.\(call)", arguments: args, in: p.frame, in: VideoPlus.world) { [weak self] r in
            if case .failure = r { self?.frames[name] = nil; failed?() }
        }
    }
    /// For the tests.
    func eachFrame(_ f: (WKWebView, WKFrameInfo) -> Void) { for p in frames.values { if let w = p.web { f(w, p.frame) } } }
    private func rate(_ web: WKWebView?) -> Double { web.flatMap { rates.object(forKey: $0)?.doubleValue } ?? 1 }
    /// Silent parts are skipped only with the system sound: WebKit's playback stops for up to 0.7 s at each change of speed
    /// once a page listens to its sound (measured on macOS 27.2: smooth at a steady speed, so noise removal is fine).
    private func forPage(_ web: WKWebView) -> [String: Any] {
        ["resume": prefs.resume, "intro": prefs.intro, "next": prefs.next, "silence": prefs.silence && hears, "noise": prefs.noise,
         "host": hears, "rate": rate(web)]
    }
    private func configure(only web: WKWebView? = nil) {
        for (name, p) in frames { if let w = p.web, web == nil || w === web { tell(name, "config(c)", ["c": forPage(w)]) } }
    }

    /// Whether what a page says is about the media in use from now on. It takes over only when the person chose it, and
    /// something silent never takes over from what is playing.
    static func takes(_ now: Media?, _ m: Media) -> Bool { now?.id == m.id || (m.playing && m.chosen && (m.audible || now?.playing != true)) }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard enabled else { return replyHandler(["off": true], nil) }
        guard let web = m.webView, let url = m.frameInfo.request.url, url.scheme == "http" || url.scheme == "https",
              let body = m.body as? [String: Any], let page = body["frame"] as? String else { return replyHandler(nil, "Not allowed.") }
        let secret = !web.configuration.websiteDataStore.isPersistent
        func number(_ k: String) -> Double { body[k] as? Double ?? 0 }
        var reply: [String: Any] = [:]
        switch body["op"] as? String {
        case "hello":
            frames[page] = Place(web: web, frame: m.frameInfo)
            if m.frameInfo.isMainFrame, media?.web === web, media?.page != page { drop() }   // the tab went to another page
            reply = forPage(web)
        case "media":
            guard var n = Media(body), VideoPlus.takes(media, n) else { break }
            n.web = web; n.page = page; n.frame = m.frameInfo
            media = n
            changed()
        case "gone": if media?.id == body["id"] as? String { drop() }
        case "bye":
            frames[page] = nil
            if media?.page == page { drop() }
        case "rate": if number("rate") > 0 { rates.setObject(NSNumber(value: min(16, number("rate"))), forKey: web); changed() }
        case "resume": reply = ["time": prefs.resume && !secret ? find(web.url, number("duration")) : 0]
        case "save": if prefs.resume && !secret { keep(web.url, number("duration"), number("time")) }
        case "next": if prefs.next, media?.page == page { web.evaluateJavaScript("window.__sfwbPlus && __sfwbPlus.next()", in: nil, in: VideoPlus.world) { _ in } }
        default: return replyHandler(nil, "Unknown request.")
        }
        replyHandler(reply, nil)
    }
    /// The one in use is gone. Another one the person chose may be playing still: asked again, it says so. What is paused stays out.
    private func drop() { media = nil; configure(); changed() }
    /// A tab was closed, or its page's process ended.
    func closed(_ web: WKWebView) {
        for (name, p) in frames where p.web === web || p.web == nil { frames[name] = nil }
        if let m = media, m.web === web || m.web == nil { drop() }
    }

    // MARK: the panel

    /// The tab whose speed the panel shows: the one with the media in use, else the one in front.
    private var tab: WKWebView? { media?.web ?? VideoPlus.frontTab() }
    var state: [String: Any] {
        var m: Any = NSNull()
        if let x = media, let w = x.web { m = ["title": w.title ?? "", "playing": x.playing, "live": x.live, "sound": x.sound as Any? ?? NSNull()] as [String: Any] }
        return ["media": m, "rate": rate(tab), "prefs": prefs.json, "cannot": hears ? [String]() : ["silence"],
                "system": !SystemSound.supported ? "none" : !prefs.system ? "off" : system.blocked ? "blocked" : "on"]
    }
    /// The panel and the buttons show what changed.
    private func changed() {
        listen()
        guard !telling else { return }
        telling = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [self] in
            telling = false
            Plugins.shared.emit(VideoPlus.id, "state", state)
            buttons.values.forEach { $0.look(prefs, media) }
        }
    }
    /// The system sound: only while the media in use plays and something needs it.
    private func listen() {
        guard enabled, hears, let m = media, let web = m.web, m.playing, m.audible, prefs.noise > 0 || (prefs.silence && !m.live),
              let pid = VideoPlus.soundProcess(web) else { return system.update(nil) }
        system.update(.init(pid: pid, noise: prefs.noise, silence: prefs.silence && !m.live, volume: m.volume))
    }
    /// The process WebKit plays the pages' sound in.
    static var soundProcess: (WKWebView) -> pid_t? = { web in
        guard web.responds(to: NSSelectorFromString("_gpuProcessIdentifier")), let p = web.value(forKey: "_gpuProcessIdentifier") as? Int, p > 0 else { return nil }
        return pid_t(p)
    }
    func call(_ name: String, _ args: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        switch name {
        case "state": break
        case "set":
            guard let key = args["key"] as? String, let value = args["value"], prefs.json[key] != nil else { return reply(nil, "Unknown setting.") }
            prefs = Prefs(prefs.json.merging([key: value]) { $1 })
            Plugins.shared.setStorage(VideoPlus.id, "prefs", prefs.json)
            if key == "system" { system.reset() }
            if key == "buttons" { showButtons() } else if key != "opacity" && key != "hover" { configure() }
            changed()
        case "soundSettings": SystemSound.openSettings()
        case "rate":
            guard let r = args["rate"] as? Double, r.isFinite, let web = tab else { break }
            rates.setObject(NSNumber(value: min(3, max(0.25, r))), forKey: web)
            configure(only: web)
            changed()
        default: return reply(nil, "Unknown request.")
        }
        reply(state, nil)
    }

    // MARK: where videos were left

    /// By a hash of the address, each entry: [length, time, when]. A page can hold more than one video; the length tells them apart.
    private(set) var watched: [String: [[Double]]] = [:]
    private let file = supportDir.appendingPathComponent("watched.json"), kept = 1000
    private var saving: DispatchWorkItem?

    /// A video's name: a hash of the tab's address without what doesn't tell videos apart, so the file names no site.
    static func nameOf(_ url: URL?) -> String? {
        guard let url, var c = URLComponents(url: url, resolvingAgainstBaseURL: true), c.scheme == "http" || c.scheme == "https", var host = c.host?.lowercased() else { return nil }
        for p in ["www.", "m."] where host.hasPrefix(p) { host.removeFirst(p.count); break }
        var q = c.queryItems ?? []
        if host == "youtube.com" || host.hasSuffix(".youtube.com"), let v = q.first(where: { $0.name == "v" }) { q = [v] }
        let extra = ["t", "start", "time_continue", "si", "feature", "fbclid", "gclid"]
        q.removeAll { extra.contains($0.name) || $0.name.hasPrefix("utm_") }
        c.queryItems = q.isEmpty ? nil : q
        let own = c.fragment.map { $0.hasPrefix("/") || $0.hasPrefix("!/") } ?? false   // "#/watch/3": an address of its own on some sites
        let name = "\(host):\(url.port ?? 0)\(c.percentEncodedPath)?\(c.percentEncodedQuery ?? "")#\(own ? c.fragment! : "")"
        return SHA256.hash(data: Data(name.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
    private func find(_ url: URL?, _ duration: Double) -> Double {
        VideoPlus.nameOf(url).flatMap { watched[$0] }?.first { $0.count == 3 && abs($0[0] - duration) < 3 }?[1] ?? 0
    }
    private func keep(_ url: URL?, _ duration: Double, _ time: Double) {
        guard let n = VideoPlus.nameOf(url), duration > 0, duration.isFinite, time.isFinite else { return }
        var rest = (watched[n] ?? []).filter { $0.count == 3 && abs($0[0] - duration) >= 3 }
        if time > 0 { rest.append([duration.rounded(), time.rounded(), Date().timeIntervalSince1970.rounded()]) } else if rest.count == watched[n]?.count ?? 0 { return }
        watched[n] = rest.isEmpty ? nil : Array(rest.suffix(5))
        if watched.count > kept {
            let last = watched.mapValues { $0.map { $0[2] }.max() ?? 0 }
            for (k, _) in last.sorted(by: { $0.value < $1.value }).prefix(watched.count - kept) { watched[k] = nil }
        }
        guard saving == nil else { return }
        let w = DispatchWorkItem { [weak self] in self?.save() }
        saving = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: w)
    }
    /// Writes what hasn't been written yet; also called when the app quits.
    func save() {
        guard let w = saving else { return }
        w.cancel()
        saving = nil
        write()
    }
    private func write() { if let d = try? JSONSerialization.data(withJSONObject: watched) { try? d.write(to: file, options: .atomic) } }
    /// Clear History: where videos were left goes too.
    func forget() {
        saving?.cancel()
        saving = nil
        watched = [:]
        write()
    }

    // MARK: the floating buttons

    private(set) var buttons: [String: MediaButton] = [:]
    /// Panic, windows opened and closed: the buttons go or come back.
    func showButtons() {
        let want = enabled && VideoPlus.mayFloat() ? prefs.buttons : []
        for (id, b) in buttons where !want.contains(id) { b.panel.orderOut(nil); buttons[id] = nil }
        for id in want where buttons[id] == nil {
            let b = MediaButton(id, press: { [weak self] in self?.press(id) }, moved: { [weak self] in self?.moved(id, to: $0) })
            buttons[id] = b
            b.look(prefs, media)
            b.place(at: spot(id))
            b.panel.orderFrontRegardless()
        }
    }
    /// The panic key: at once, before anything else.
    func hideButtons() { buttons.values.forEach { $0.panel.orderOut(nil) }; buttons = [:] }

    /// Where a button was dragged to, else in a row at the bottom right of the first screen.
    private func spot(_ id: String) -> NSPoint {
        if let p = (Plugins.shared.storage(VideoPlus.id, "places") as? [String: [String: Double]])?[id], let x = p["x"], let y = p["y"], x.isFinite, y.isFinite {
            return VideoPlus.onScreen(NSPoint(x: x, y: y))
        }
        let a = NSScreen.screens.first?.visibleFrame ?? .zero, size = MediaButton.size
        let n = MediaButton.all.count - (MediaButton.all.firstIndex { $0.id == id } ?? 0)
        return NSPoint(x: a.maxX - 24 - CGFloat(n) * (size + 4), y: a.minY + 24)
    }
    private func moved(_ id: String, to p: NSPoint) {
        let to = VideoPlus.onScreen(p)
        buttons[id]?.place(at: to)
        var places = Plugins.shared.storage(VideoPlus.id, "places") as? [String: Any] ?? [:]
        places[id] = ["x": Double(to.x), "y": Double(to.y)]
        Plugins.shared.setStorage(VideoPlus.id, "places", places)
    }
    /// The nearest place all of it is on a screen.
    static func onScreen(_ p: NSPoint) -> NSPoint {
        let size = MediaButton.size, middle = NSPoint(x: p.x + size / 2, y: p.y + size / 2)
        func away(_ r: NSRect) -> CGFloat { hypot(max(r.minX - middle.x, 0, middle.x - r.maxX), max(r.minY - middle.y, 0, middle.y - r.maxY)) }
        guard let a = NSScreen.screens.min(by: { away($0.frame) < away($1.frame) })?.visibleFrame else { return p }
        return NSPoint(x: min(a.maxX - size, max(a.minX, p.x)).rounded(), y: min(a.maxY - size, max(a.minY, p.y)).rounded())
    }
    /// Only ever the media in use. When it is gone, nothing happens.
    private func press(_ id: String) {
        guard let m = media, m.web != nil else { return drop() }
        tell(m.page, "run(id, command)", ["id": m.id, "command": id]) { [weak self] in if self?.media?.id == m.id { self?.drop() } }
    }
}

/// One floating media button: over every window, on every desktop, never taking the focus. A press that moves drags it.
final class MediaButton: NSButton {
    static let size: CGFloat = 44
    /// Id, name and symbol, in the order they show; the panel and the desktop app draw the same ones (plugins/video-plus/icons.js).
    static let all: [(id: String, name: String, symbol: String)] = [
        ("play", "Play or pause", "play.fill"), ("back", "Back 10 seconds", "gobackward.10"), ("forward", "Forward 10 seconds", "goforward.10"),
        ("mute", "Mute", "speaker.slash.fill"), ("down", "Volume down", "speaker.minus.fill"), ("up", "Volume up", "speaker.plus.fill"),
    ]
    /// Tests keep their windows off the screen: this much further left and down than the places kept and compared.
    static var shift: CGFloat = 0
    static var pointer: () -> NSPoint = { NSEvent.mouseLocation }

    let id: String, panel: NSPanel
    private let press: () -> Void, moved: (NSPoint) -> Void
    private var idle: CGFloat = 0.5, hover: CGFloat = 1, inside = false
    private var drag: (from: NSPoint, at: NSPoint, moved: Bool)?

    init(_ id: String, press: @escaping () -> Void, moved: @escaping (NSPoint) -> Void) {
        self.id = id; self.press = press; self.moved = moved
        let r = NSRect(x: 0, y: 0, width: MediaButton.size, height: MediaButton.size)
        panel = NSPanel(contentRect: r, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        super.init(frame: r.insetBy(dx: 2, dy: 2))
        title = ""
        isBordered = false
        imagePosition = .imageOnly
        target = self
        action = #selector(pressed)   // VoiceOver's press; the mouse's is mouseUp
        wantsLayer = true
        layer?.backgroundColor = NSColor(white: 0.13, alpha: 0.96).cgColor
        layer?.borderColor = NSColor(white: 1, alpha: 0.2).cgColor
        layer?.borderWidth = 1
        layer?.cornerRadius = bounds.width / 2
        let v = NSView(frame: r)
        v.addSubview(self)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways], owner: self))
        panel.contentView = v
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.animationBehavior = .none
    }
    required init?(coder: NSCoder) { fatalError() }

    func look(_ p: VideoPlus.Prefs, _ m: VideoPlus.Media?) {
        let mine = MediaButton.all.first { $0.id == id }!
        let pause = id == "play" && m?.playing == true, sound = id == "mute" && m?.muted == true
        let name = id == "play" ? (pause ? "Pause" : "Play") : sound ? "Sound on" : mine.name
        image = NSImage(systemSymbolName: pause ? "pause.fill" : sound ? "speaker.wave.2.fill" : mine.symbol, accessibilityDescription: name)?
            .withSymbolConfiguration(.init(pointSize: 15, weight: .medium))
        contentTintColor = NSColor(white: 1, alpha: m == nil ? 0.4 : 1)
        toolTip = m == nil ? name + ": no video is in use" : name
        setAccessibilityLabel(toolTip)
        idle = p.opacity
        hover = p.hover
        fade()
    }
    func place(at p: NSPoint) { panel.setFrameOrigin(NSPoint(x: p.x - MediaButton.shift, y: p.y - MediaButton.shift)) }
    private var spot: NSPoint { NSPoint(x: panel.frame.minX + MediaButton.shift, y: panel.frame.minY + MediaButton.shift) }
    private func fade() { panel.alphaValue = inside || drag != nil ? hover : idle }

    override func mouseEntered(with e: NSEvent) { inside = true; fade() }
    override func mouseExited(with e: NSEvent) { inside = false; fade() }
    override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true }
    override func mouseDown(with e: NSEvent) {
        drag = (MediaButton.pointer(), spot, false)
        layer?.backgroundColor = NSColor(white: 0.28, alpha: 0.96).cgColor
        fade()
    }
    override func mouseDragged(with e: NSEvent) {
        guard var d = drag else { return }
        let p = MediaButton.pointer(), dx = p.x - d.from.x, dy = p.y - d.from.y
        if !d.moved && hypot(dx, dy) < 5 { return }
        d.moved = true
        drag = d
        place(at: NSPoint(x: d.at.x + dx, y: d.at.y + dy))
    }
    override func mouseUp(with e: NSEvent) {
        guard let d = drag else { return }
        drag = nil
        layer?.backgroundColor = NSColor(white: 0.13, alpha: 0.96).cgColor
        fade()
        if d.moved { moved(spot) } else { press() }
    }
    @objc private func pressed() { press() }
}
