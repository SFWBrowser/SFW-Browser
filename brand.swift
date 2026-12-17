// The look of the browser's own windows (Settings, the bookmark manager): headings in the brand font, the chameleon,
// frosted panels over a soft green and orange glow, and the chameleon's green for selection.
import Cocoa

enum Brand {
    private static let registered: Bool = {
        guard let u = Bundle.main.url(forResource: "bagel-fat-one", withExtension: "woff2") else { return false }
        return CTFontManagerRegisterFontsForURL(u as CFURL, .process, nil)
    }()
    /// Bagel Fat One (SIL Open Font License, in Resources), for headings only. The system's rounded heavy font if it's missing.
    static func font(_ size: CGFloat) -> NSFont {
        _ = registered
        if let f = NSFont(name: "BagelFatOne-Regular", size: size) { return f }
        let heavy = NSFont.systemFont(ofSize: size, weight: .heavy)
        return heavy.fontDescriptor.withDesign(.rounded).flatMap { NSFont(descriptor: $0, size: size) } ?? heavy
    }
    static let mascot = Bundle.main.image(forResource: "chameleon")
    static func dynamic(_ light: NSColor, _ dark: NSColor) -> NSColor {
        NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
    }
    static func rgb(_ hex: Int, _ a: CGFloat = 1) -> NSColor {
        NSColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: a)
    }
    static let green = rgb(0x2FA584), orange = rgb(0xD55A30)
    /// Selection: white text on it is 5.3:1.
    static let accent = rgb(0x0F7A63)
    static let ink = dynamic(rgb(0x0B5E4E), rgb(0x6FD6B9))
    /// Small print: 5:1 or more on the panels, where the system's secondary label colour is under 4.5:1.
    static let note = dynamic(NSColor(white: 0, alpha: 0.64), NSColor(white: 1, alpha: 0.66))

    static func heading(_ s: String, size: CGFloat = 15, color: NSColor = ink) -> NSTextField {
        let t = NSTextField(labelWithString: s)
        t.font = font(size)
        t.textColor = color
        t.setAccessibilityRole(.staticText)
        return t
    }
    /// The chameleon looks right in the picture; `facingLeft` mirrors it, so it always faces into the window.
    static func mascotView(height: CGFloat, facingLeft: Bool = false) -> NSImageView {
        let v = NSImageView()
        v.image = facingLeft ? mascot.map(mirrored) : mascot
        v.imageScaling = .scaleProportionallyUpOrDown
        v.setAccessibilityElement(false)   // decoration
        if let s = mascot?.size, s.height > 0 {
            v.widthAnchor.constraint(equalToConstant: height * s.width / s.height).isActive = true
        }
        v.heightAnchor.constraint(equalToConstant: height).isActive = true
        return v
    }
    static func mirrored(_ i: NSImage) -> NSImage {
        NSImage(size: i.size, flipped: false) { r in
            let t = NSAffineTransform(); t.translateX(by: r.width, yBy: 0); t.scaleX(by: -1, yBy: 1); t.concat()
            i.draw(in: r); return true
        }
    }
    /// Small print in `v` (secondary label colour) gets the brand's darker grey.
    static func deepenNotes(in v: NSView) {
        if let f = v as? NSTextField, f.textColor == .secondaryLabelColor { f.textColor = note }
        v.subviews.forEach(deepenNotes)
    }
    /// A window whose content runs under a clear title bar, over the glow.
    static func dress(_ w: NSWindow) -> BrandBackdrop {
        w.styleMask.insert(.fullSizeContentView)
        w.titlebarAppearsTransparent = true
        w.titleVisibility = .hidden
        let b = BrandBackdrop()
        w.contentView = b
        return b
    }
}

/// The window's background: the system's, with a green glow at the top left and an orange one at the bottom right.
final class BrandBackdrop: NSView {
    override func draw(_ r: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        bounds.fill()
        let dark = effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
        let size = max(bounds.width, bounds.height)
        for (c, a, p, k) in [(Brand.green, dark ? 0.34 : 0.30, NSPoint(x: bounds.minX, y: bounds.maxY), 0.75),
                             (Brand.orange, dark ? 0.26 : 0.18, NSPoint(x: bounds.maxX, y: bounds.minY), 0.6)] {
            NSGradient(starting: c.withAlphaComponent(a), ending: c.withAlphaComponent(0))?
                .draw(fromCenter: p, radius: 0, toCenter: p, radius: size * k, options: [])
        }
    }
    override func viewDidChangeEffectiveAppearance() { needsDisplay = true }
}

/// A frosted glass panel with a light edge.
final class GlassPanel: NSVisualEffectView {
    init(_ content: NSView, inset: CGFloat = 14) {
        super.init(frame: .zero)
        material = .popover
        blendingMode = .withinWindow
        state = .active
        wantsLayer = true
        layer?.cornerRadius = 12
        layer?.cornerCurve = .continuous
        layer?.masksToBounds = true
        layer?.borderWidth = 1
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: leadingAnchor, constant: inset), content.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -inset),
            content.topAnchor.constraint(equalTo: topAnchor, constant: inset), content.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -inset),
        ])
        viewDidChangeEffectiveAppearance()
    }
    required init?(coder: NSCoder) { fatalError() }
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.borderColor = Brand.dynamic(NSColor(white: 1, alpha: 0.75), NSColor(white: 1, alpha: 0.12)).cgColor
        }
    }
}

/// Table and outline rows selected in the chameleon's green.
final class BrandRowView: NSTableRowView {
    override func drawSelection(in r: NSRect) {
        (isEmphasized ? Brand.accent : Brand.accent.withAlphaComponent(0.18)).setFill()
        NSBezierPath(roundedRect: bounds.intersection(visibleRect).insetBy(dx: 6, dy: 1), xRadius: 6, yRadius: 6).fill()
    }
}
