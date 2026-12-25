// "Keep subtitles opaque": the window's alpha fades everything in it, so the subtitles a page draws as text are copied
// into an opaque, click-through child window placed exactly over them. subs.js finds them in the page.
import Cocoa
import WebKit

extension Notification.Name { static let sfwbSubtitles = Notification.Name("sfwbSubtitles") }

enum OpaqueSubtitles {
    static var enabled: Bool {
        get { defaults.bool(forKey: "opaqueSubtitles") }
        set { defaults.set(newValue, forKey: "opaqueSubtitles"); NotificationCenter.default.post(name: .sfwbSubtitles, object: nil) }
    }
    static let tip = "Subtitles burned into the video can't be exempted; subtitles the site draws as text on top of the video stay fully opaque."
    static let script = Bundle.main.url(forResource: "subs", withExtension: "js").flatMap { try? String(contentsOf: $0, encoding: .utf8) }

    /// A rect in a web view's CSS px (top-left origin) on the screen, in points.
    static func screenRect(css r: CGRect, scale k: CGFloat, in view: NSView) -> NSRect {
        var p = NSRect(x: r.minX * k, y: r.minY * k, width: r.width * k, height: r.height * k)
        if !view.isFlipped { p.origin.y = view.bounds.height - p.maxY }
        guard let w = view.window else { return p }
        return w.convertToScreen(view.convert(p, to: nil))
    }
}

/// One line of subtitle text, as subs.js reports it (CSS px of the top frame's visual viewport).
struct SubtitleLine: Equatable {
    var text: String
    var rect: CGRect
    var size: CGFloat, weight: Int, italic: Bool, family: String
    var color: [CGFloat]
    var shadows: [[CGFloat]]   // x, y, blur, r, g, b, a
    var bg: [CGFloat]?
    var bgRect: CGRect?
    var radius: CGFloat
    var clip: CGRect?   // the part of a frame the line shows in

    init?(_ d: [String: Any]) {
        func n(_ v: Any?) -> CGFloat? { (v as? NSNumber).map { CGFloat($0.doubleValue) }.flatMap { $0.isFinite ? $0 : nil } }
        func nums(_ v: Any?) -> [CGFloat]? { (v as? [Any]).flatMap { a in let m = a.compactMap(n); return m.count == a.count ? m : nil } }
        guard let t = d["text"] as? String, !t.isEmpty, let x = n(d["x"]), let y = n(d["y"]), let w = n(d["w"]), let h = n(d["h"]),
              let f = d["font"] as? [String: Any], let size = n(f["size"]), size > 0 else { return nil }
        text = String(t.prefix(500))
        rect = CGRect(x: x, y: y, width: w, height: h)
        self.size = min(size, 400)
        weight = Int(n(f["weight"]) ?? 400)
        italic = f["italic"] as? Bool ?? false
        family = String((f["family"] as? String ?? "").prefix(300))
        color = nums(d["color"]).flatMap { $0.count == 4 ? $0 : nil } ?? [255, 255, 255, 1]
        shadows = ((d["shadows"] as? [Any]) ?? []).prefix(8).compactMap { nums($0) }.filter { $0.count == 7 }
        bg = nums(d["bg"]).flatMap { $0.count == 4 ? $0 : nil }
        bgRect = nums(d["bgRect"]).flatMap { $0.count == 4 ? CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil }
        radius = min(max(0, n(d["radius"]) ?? 0), 100)
        clip = nums(d["clip"]).flatMap { $0.count == 4 ? CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil }
    }

    static func color(_ c: [CGFloat]) -> NSColor {
        NSColor(srgbRed: c[0] / 255, green: c[1] / 255, blue: c[2] / 255, alpha: min(1, max(0, c[3])))
    }
    /// The first family of the CSS list installed here; generic names map to the system's.
    func font(_ k: CGFloat) -> NSFont {
        let px = size * k
        let w = [100: 2, 200: 3, 300: 4, 400: 5, 500: 6, 600: 8, 700: 9, 800: 10, 900: 11][(weight / 100 * 100)] ?? 5
        for raw in family.split(separator: ",") {
            let name = raw.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            switch name.lowercased() {
            case "sans-serif", "system-ui", "-apple-system", "blinkmacsystemfont", "ui-sans-serif", "": break
            case "serif", "ui-serif": if let f = NSFontManager.shared.font(withFamily: "Times", traits: italic ? .italicFontMask : [], weight: w, size: px) { return f }
            case "monospace", "ui-monospace": return .monospacedSystemFont(ofSize: px, weight: weight >= 600 ? .bold : .regular)
            default:
                if let f = NSFontManager.shared.font(withFamily: name, traits: italic ? .italicFontMask : [], weight: w, size: px) { return f }
                continue
            }
            break
        }
        let f = NSFont.systemFont(ofSize: px, weight: weight >= 600 ? .bold : weight >= 500 ? .medium : .regular)
        return italic ? NSFontManager.shared.convert(f, toHaveTrait: .italicFontMask) : f
    }
}

/// Draws the lines, in the panel's own (flipped) coordinates.
final class SubtitleView: NSView {
    var lines: [SubtitleLine] = []
    var origin = CGPoint.zero   // the panel's top-left, in scaled CSS px
    var scale: CGFloat = 1
    override var isFlipped: Bool { true }
    func local(_ r: CGRect) -> CGRect {
        CGRect(x: r.minX * scale - origin.x, y: r.minY * scale - origin.y, width: r.width * scale, height: r.height * scale)
    }
    override func draw(_ dirty: NSRect) {
        for l in lines {
            NSGraphicsContext.saveGraphicsState()
            defer { NSGraphicsContext.restoreGraphicsState() }
            if let c = l.clip { NSBezierPath(rect: local(c)).addClip() }
            if let bg = l.bg, let b = l.bgRect {
                SubtitleLine.color(bg).setFill()
                NSBezierPath(roundedRect: local(b), xRadius: l.radius * scale, yRadius: l.radius * scale).fill()
            }
            let r = local(l.rect)
            let s = NSAttributedString(string: l.text, attributes: [.font: l.font(scale), .foregroundColor: SubtitleLine.color(l.color)])
            let size = s.size()
            // Centred on the page's own text, so a slightly different font spreads evenly on both sides.
            let p = CGPoint(x: r.midX - size.width / 2, y: r.midY - size.height / 2)
            for sh in l.shadows where sh[6] > 0 {
                let ns = NSShadow()
                ns.shadowOffset = NSSize(width: sh[0] * scale, height: -sh[1] * scale)   // CSS y points down
                ns.shadowBlurRadius = sh[2] * scale
                ns.shadowColor = SubtitleLine.color(Array(sh[3...6]))
                NSGraphicsContext.saveGraphicsState(); ns.set(); s.draw(at: p); NSGraphicsContext.restoreGraphicsState()
            }
            s.draw(at: p)
        }
    }
}

/// The overlay of one browser window, and the handler subs.js talks to in its tabs.
final class SubtitleOverlay: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: BrowserController?
    let view = SubtitleView()
    private(set) lazy var panel: NSPanel = {
        let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.alphaValue = 1
        p.isReleasedWhenClosed = false
        p.hidesOnDeactivate = false
        p.collectionBehavior = [.fullScreenAuxiliary, .ignoresCycle, .transient]
        p.contentView = view
        return p
    }()
    var lines: [SubtitleLine] = []
    var pageScale: CGFloat = 1
    private var wanted: WKWebView?   // the tab subs.js was last told to scan

    init(owner: BrowserController) { self.owner = owner }

    static func install(in c: WKUserContentController, handler: SubtitleOverlay) {
        guard let js = OpaqueSubtitles.script else { return }
        c.addScriptMessageHandler(handler, contentWorld: .defaultClient, name: "sfwbSubs")
        c.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
    }

    /// Whether the copy should show now: setting on, window faded, nothing hiding the window.
    var active: Bool {
        guard OpaqueSubtitles.enabled, let c = owner, let w = c.window, !c.tabs.isEmpty else { return false }
        return c.wantedAlpha < 0.999 && c.cover == nil && w.isVisible && !w.isMiniaturized
            && (NSApp.delegate as? AppDelegate)?.panicked != true
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard m.frameInfo.isMainFrame, let o = owner, !o.tabs.isEmpty, m.webView === o.web, let body = m.body as? [String: Any] else { return replyHandler(nil, nil) }
        if body["ask"] != nil { wanted = m.webView; return replyHandler(active, nil) }
        replyHandler(nil, nil)
        guard let raw = body["subs"] as? [Any] else { return }
        lines = raw.prefix(60).compactMap { ($0 as? [String: Any]).flatMap(SubtitleLine.init) }
        pageScale = ((body["scale"] as? NSNumber).map { CGFloat($0.doubleValue) }).flatMap { $0 > 0 && $0 < 20 ? $0 : nil } ?? 1
        layout()
    }

    /// Tells the current tab whether to look for subtitles, and shows or hides the copy.
    func update() {
        guard let o = owner, !o.tabs.isEmpty else { hide(); return }
        let on = active
        if wanted !== o.web || !on { lines = [] }
        for v in [wanted, o.web].compactMap({ $0 }) {
            v.evaluateJavaScript("window.__sfwbSubs && window.__sfwbSubs.enable(\(on && v === o.web))", in: nil, in: .defaultClient, completionHandler: nil)
        }
        wanted = o.web
        layout()
    }

    func hide() { if panel.isVisible { panel.parent?.removeChildWindow(panel); panel.orderOut(nil) } }

    func layout() {
        guard active, !lines.isEmpty, let o = owner, let w = o.window else { hide(); return }
        // Page zoom (not seen by the page) times the visual viewport's scale (pinch magnification).
        let web = o.web, k = web.pageZoom * pageScale
        // The panel covers the lines and their backgrounds, with room for shadows.
        var u = CGRect.null
        for l in lines {
            var r = l.rect
            if let b = l.bgRect, l.bg != nil { r = r.union(b) }
            u = u.union(l.clip.map { r.intersection($0) } ?? r)
        }
        var spread: CGFloat = 0
        for l in lines {
            for s in l.shadows { spread = max(spread, abs(s[0]) + abs(s[1]) + s[2] * 2) }
        }
        let room = spread + 4
        u = u.insetBy(dx: -room, dy: -room).intersection(CGRect(x: 0, y: 0, width: web.bounds.width / k, height: web.bounds.height / k))
        guard !u.isEmpty else { hide(); return }
        view.lines = lines
        view.scale = k
        view.origin = CGPoint(x: u.minX * k, y: u.minY * k)
        panel.setFrame(OpaqueSubtitles.screenRect(css: u, scale: k, in: web), display: false)
        view.needsDisplay = true
        if panel.parent !== w { panel.parent?.removeChildWindow(panel); w.addChildWindow(panel, ordered: .above) }
        panel.level = w.level
        panel.orderFront(nil)
    }
}
