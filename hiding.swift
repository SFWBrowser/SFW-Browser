// Ways to hide beyond the panic key: another opacity while the pointer is over the window, letting clicks through to the
// app behind, a disguise for the Dock icon and name, and pausing when the sound moves to another output.
import AppKit
import CoreAudio

// MARK: opacity under the pointer

enum HoverOpacity {
    static var on: Bool {
        get { defaults.bool(forKey: "hoverOpacityOn") }
        set { defaults.set(newValue, forKey: "hoverOpacityOn") }
    }
    static var value: Double {
        get { max(minOpacity, defaults.object(forKey: "hoverOpacity") as? Double ?? 1) }
        set { defaults.set(newValue, forKey: "hoverOpacity") }
    }
}

/// What the opacity button opens: the window's opacity, the one under the pointer, and letting clicks through.
final class OpacityPanel: NSViewController {
    let slider = NSSlider(value: 1, minValue: 0.5, maxValue: 1, target: nil, action: nil)
    let hoverBox = NSButton(checkboxWithTitle: "Another opacity under the pointer", target: nil, action: nil)
    let hoverSlider = NSSlider(value: 1, minValue: 0.5, maxValue: 1, target: nil, action: nil)
    let throughBox = NSButton(checkboxWithTitle: "Let clicks through to the app behind", target: nil, action: nil)
    private let percent = NSTextField(labelWithString: ""), hoverPercent = NSTextField(labelWithString: "")
    weak var owner: BrowserController?

    init(owner: BrowserController) {
        self.owner = owner
        super.init(nibName: nil, bundle: nil)
        for (c, a) in [(slider, #selector(opacityChanged)), (hoverBox, #selector(hoverToggled)), (hoverSlider, #selector(hoverChanged)), (throughBox, #selector(throughToggled))] as [(NSControl, Selector)] {
            c.target = self
            c.action = a
        }
        slider.setAccessibilityLabel("Window opacity")
        hoverSlider.setAccessibilityLabel("Window opacity under the pointer")
        for p in [percent, hoverPercent] {
            p.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
            p.textColor = .secondaryLabelColor
            p.alignment = .right
            p.widthAnchor.constraint(equalToConstant: 36).isActive = true
        }
        let note = NSTextField(wrappingLabelWithString: "The window stays on top and only this button can be clicked. Use it to turn this off.")
        note.font = .systemFont(ofSize: 11)
        note.textColor = .secondaryLabelColor
        let title = NSTextField(labelWithString: "Opacity")
        let stack = NSStackView(views: [title, NSStackView(views: [slider, percent]), hoverBox, NSStackView(views: [hoverSlider, hoverPercent]), throughBox, note])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        stack.setCustomSpacing(12, after: stack.arrangedSubviews[1])
        stack.setCustomSpacing(12, after: stack.arrangedSubviews[3])
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 14, bottom: 12, right: 14)
        for s in [slider, hoverSlider] { s.widthAnchor.constraint(equalToConstant: 210).isActive = true }
        note.widthAnchor.constraint(equalToConstant: 250).isActive = true
        // Inside a view of its own: as the popover's own view, the stack loses its insets.
        let box = NSView()
        stack.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: box.leadingAnchor), stack.trailingAnchor.constraint(equalTo: box.trailingAnchor),
                                     stack.topAnchor.constraint(equalTo: box.topAnchor), stack.bottomAnchor.constraint(equalTo: box.bottomAnchor)])
        view = box
        preferredContentSize = box.fittingSize
        refresh()
    }
    required init?(coder: NSCoder) { fatalError() }

    func refresh() {
        guard let o = owner else { return }
        for s in [slider, hoverSlider] { s.minValue = minOpacity }
        slider.doubleValue = o.baseOpacity
        hoverSlider.doubleValue = HoverOpacity.value
        hoverSlider.isEnabled = HoverOpacity.on
        hoverBox.state = HoverOpacity.on ? .on : .off
        throughBox.state = o.clickThrough ? .on : .off
        percent.stringValue = "\(Int((slider.doubleValue * 100).rounded()))%"
        hoverPercent.stringValue = "\(Int((hoverSlider.doubleValue * 100).rounded()))%"
    }
    // While a slider moves, the window shows the opacity it sets, wherever the pointer is.
    @objc func opacityChanged() { owner?.previewHover = false; owner?.setOpacity(slider.doubleValue) }
    @objc func hoverChanged() { owner?.previewHover = true; HoverOpacity.value = hoverSlider.doubleValue; changed() }
    @objc func hoverToggled() { HoverOpacity.on = hoverBox.state == .on; owner?.previewHover = HoverOpacity.on; changed() }
    @objc func throughToggled() { owner?.setClickThrough(throughBox.state == .on) }
    private func changed() { NotificationCenter.default.post(name: .sfwbMinOpacity, object: nil) }
}

// MARK: clicks go through

/// While clicks go through a window, this button stays over it: the only part that takes them, so the mode can be turned off.
final class ThroughButton {
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 30, height: 30), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    let button: NSButton
    init(target: AnyObject, action: Selector) {
        button = FirstClickButton(image: NSImage(systemSymbolName: "circle.lefthalf.filled", accessibilityDescription: "Opacity")!, target: target, action: action)
        button.isBordered = false
        button.toolTip = "Clicks go through this window. Click here to change that."
        let glass = HoverGlass(frame: NSRect(x: 0, y: 0, width: 30, height: 30))
        glass.material = .hudWindow
        glass.state = .active
        glass.wantsLayer = true
        glass.layer?.cornerRadius = 15
        glass.layer?.masksToBounds = true
        button.frame = glass.bounds
        glass.addSubview(button)
        panel.contentView = glass
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.alphaValue = HoverGlass.idle
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.fullScreenAuxiliary, .ignoresCycle, .transient]
    }
    /// Over `spot` (the toolbar's own opacity button, on screen), kept inside the window.
    func show(over w: NSWindow, at spot: NSPoint) {
        let f = w.frame
        panel.setFrameOrigin(NSPoint(x: min(max(spot.x - 15, f.minX + 4), f.maxX - 34), y: min(max(spot.y - 15, f.minY + 4), f.maxY - 34)))
        panel.level = w.level
        if panel.parent !== w { panel.parent?.removeChildWindow(panel); w.addChildWindow(panel, ordered: .above) }
        panel.orderFront(nil)
    }
    func hide() { if panel.isVisible || panel.parent != nil { panel.parent?.removeChildWindow(panel); panel.orderOut(nil) } }
}
private final class FirstClickButton: NSButton { override func acceptsFirstMouse(for e: NSEvent?) -> Bool { true } }
private final class HoverGlass: NSVisualEffectView {
    static let idle: CGFloat = 0.6
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeAlways], owner: self))
    }
    override func mouseEntered(with e: NSEvent) { window?.alphaValue = 1 }
    override func mouseExited(with e: NSEvent) { window?.alphaValue = HoverGlass.idle }
}

// MARK: disguise

/// Another icon and name in the Dock, after the panic key or all the time.
enum Disguise {
    static let builtIn = [("notes", "Notes"), ("spreadsheet", "Spreadsheet"), ("calculator", "Calculator"), ("calendar", "Calendar")]
    /// "" (off), a built-in one's id, or "custom".
    static var choice: String {
        get { defaults.string(forKey: "disguise") ?? "" }
        set { defaults.set(newValue, forKey: "disguise") }
    }
    static var always: Bool {
        get { defaults.bool(forKey: "disguiseAlways") }
        set { defaults.set(newValue, forKey: "disguiseAlways") }
    }
    /// The picture the user chose is copied, so it stays when the original is moved; its file name is the disguise's name.
    static var customName: String { defaults.string(forKey: "disguiseName") ?? "" }
    static var customFile: URL { supportDir.appendingPathComponent("disguise.png") }

    static func image(_ id: String) -> NSImage? {
        if id == "custom" { return NSImage(contentsOf: customFile) }
        return Bundle.main.url(forResource: id, withExtension: "png", subdirectory: "disguises").flatMap(NSImage.init(contentsOf:))
    }
    static func name(_ id: String) -> String { id == "custom" ? customName : builtIn.first { $0.0 == id }?.1 ?? "" }

    /// Takes a picture as the custom disguise: drawn into a square, its shape kept. False when it isn't a picture.
    static func setCustom(_ u: URL) -> Bool {
        guard let i = NSImage(contentsOf: u), i.size.width > 0, i.size.height > 0,
              let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 512, pixelsHigh: 512, bitsPerSample: 8, samplesPerPixel: 4,
                                         hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return false }
        let k = min(512 / i.size.width, 512 / i.size.height), s = NSSize(width: i.size.width * k, height: i.size.height * k)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        i.draw(in: NSRect(x: (512 - s.width) / 2, y: (512 - s.height) / 2, width: s.width, height: s.height))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = rep.representation(using: .png, properties: [:]), (try? png.write(to: customFile, options: .atomic)) != nil else { return false }
        defaults.set(String(u.deletingPathExtension().lastPathComponent.prefix(40)), forKey: "disguiseName")
        return true
    }

    /// The disguise worn now, if any.
    private(set) static var worn: String?
    /// The browser windows' title, which the Dock and Mission Control show.
    static var title: String { worn.map(name) ?? appName }
    static func apply(panicked: Bool) {
        let want = !choice.isEmpty && (always || panicked) ? image(choice).map { (choice, $0) } : nil
        if want == nil && worn == nil { return }
        worn = want?.0
        NSApp.applicationIconImage = want?.1   // nil: the app's own
        setProcessName(title)
        for w in NSApp.windows where w.windowController is BrowserController { w.title = title }
    }
    /// The name the Dock and the app switcher show for a running app has no public setter; LaunchServices has this one,
    /// which Chromium uses too. Where it's missing, the name stays.
    private static func setProcessName(_ name: String) {
        guard let b = CFBundleGetBundleWithIdentifier("com.apple.LaunchServices" as CFString),
              let asnOf = CFBundleGetFunctionPointerForName(b, "_LSGetCurrentApplicationASN" as CFString),
              let set = CFBundleGetFunctionPointerForName(b, "_LSSetApplicationInformationItem" as CFString),
              let key = CFBundleGetDataPointerForName(b, "_kLSDisplayNameKey" as CFString) else { return }
        typealias ASN = @convention(c) () -> CFTypeRef?
        typealias Setter = @convention(c) (Int32, CFTypeRef, CFString, CFString, UnsafeMutableRawPointer?) -> OSStatus
        guard let asn = unsafeBitCast(asnOf, to: ASN.self)() else { return }
        _ = unsafeBitCast(set, to: Setter.self)(-2, asn, key.assumingMemoryBound(to: CFString.self).pointee, name as CFString, nil)   // -2: this session
    }
}

// MARK: sound output

/// Pauses what plays when the sound moves to another output (headphones unplugged, a speaker connected), so it doesn't
/// carry on out loud.
final class SoundOutput {
    static let shared = SoundOutput()
    static var pauses: Bool {
        get { defaults.object(forKey: "pauseOnOutputChange") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "pauseOnOutputChange") }
    }
    private var changed: () -> Void = {}
    private var last: [UInt32] = []
    private var watched: AudioObjectID?
    private lazy var heard: AudioObjectPropertyListenerBlock = { [weak self] _, _ in self?.check() }
    private static func address(_ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: s, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }
    private static func read(_ o: AudioObjectID, _ a: AudioObjectPropertyAddress) -> UInt32 {
        var a = a, v: UInt32 = 0, size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(o, &a, 0, nil, &size, &v) == noErr ? v : 0
    }
    /// The default output device and its source: on some Macs the speakers and the headphone jack are one device.
    private var output = SoundOutput.address(kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal)
    private var source = SoundOutput.address(kAudioDevicePropertyDataSource, kAudioDevicePropertyScopeOutput)
    var current: () -> [UInt32] = { [] }

    func start(_ changed: @escaping () -> Void) {
        self.changed = changed
        current = { [unowned self] in
            let d = SoundOutput.read(AudioObjectID(kAudioObjectSystemObject), self.output)
            return [d, SoundOutput.read(d, self.source)]
        }
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &output, .main, heard)
        last = current()
        watchSource()
    }
    private func watchSource() {
        guard let d = last.first, d != watched else { return }
        if let w = watched { AudioObjectRemovePropertyListenerBlock(w, &source, .main, heard) }
        AudioObjectAddPropertyListenerBlock(d, &source, .main, heard)
        watched = d
    }
    func check() {
        let now = current()
        guard now != last else { return }
        last = now
        watchSource()
        if SoundOutput.pauses { changed() }
    }
}
