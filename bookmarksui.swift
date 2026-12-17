// Bookmarks on screen: the bookmarks bar, folder panels that open from it, the star's editor, and the bookmark manager.
// Everything here takes drags: bookmarks move between the bar, folders and the manager; links from pages are added.
import Cocoa
import WebKit

extension Notification.Name { static let sfwbBookmarksBar = Notification.Name("sfwbBookmarksBar") }

/// Opens an address: in the current tab, or in a new background tab.
typealias BookmarkOpener = (URL, _ newTab: Bool) -> Void

// MARK: favicons

/// Site icons for bookmarks, kept by host. They are fetched by the page's own web view, so they go through the VPN.
enum Favicons {
    static let dir = supportDir.appendingPathComponent("Favicons")
    private static var cache: [String: NSImage] = [:], tried: Set<String> = []
    static let globe = NSImage(systemSymbolName: "globe", accessibilityDescription: nil)!
    static let folder = NSImage(systemSymbolName: "folder", accessibilityDescription: "Folder")!
    static func host(_ url: String?) -> String? { url.flatMap { URL(string: $0)?.host?.lowercased() } }
    static func image(for n: BookmarkNode) -> NSImage {
        if n.isFolder { return folder }
        guard let h = host(n.url) else { return globe }
        if let i = cache[h] { return i }
        guard let i = NSImage(contentsOf: dir.appendingPathComponent(h + ".png")) else { return globe }
        i.size = NSSize(width: 16, height: 16)
        cache[h] = i
        return i
    }
    private static let script = """
        const c = [...document.querySelectorAll('link[rel~="icon"]')]
          .sort((a, b) => (/(16|32)x/.test(b.sizes) ? 1 : 0) - (/(16|32)x/.test(a.sizes) ? 1 : 0)).map(l => l.href);
        c.push(location.origin + '/favicon.ico');
        for (const u of c) { try {
          const r = await fetch(u); if (!r.ok) continue;
          const b = await r.blob(); if (b.size > 200000 || !b.type.startsWith('image/')) continue;
          return await new Promise(ok => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(b); });
        } catch (e) {} }
        return null;
        """
    /// Clear History: removes the saved icons of sites no bookmark points to.
    static func clearUnused() {
        let keep = Set(Bookmarks.shared.links.compactMap { host($0.url) })
        for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        where f.pathExtension == "png" && !keep.contains(f.deletingPathExtension().lastPathComponent) {
            try? FileManager.default.removeItem(at: f)
        }
        cache = cache.filter { keep.contains($0.key) }
        tried = []
    }
    /// Saves the icon of a bookmarked page that has none yet.
    static func capture(_ web: WKWebView) {
        guard let u = web.url, u.scheme == "http" || u.scheme == "https", let h = u.host?.lowercased(), !tried.contains(h),
              Bookmarks.shared.links.contains(where: { host($0.url) == h }),
              !FileManager.default.fileExists(atPath: dir.appendingPathComponent(h + ".png").path) else { return }
        tried.insert(h)
        web.callAsyncJavaScript(script, arguments: [:], in: nil, in: .defaultClient) { r in
            guard case .success(let v) = r, let s = v as? String, let comma = s.firstIndex(of: ","),
                  let d = Data(base64Encoded: String(s[s.index(after: comma)...])), let src = NSImage(data: d) else { return }
            let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 32, pixelsHigh: 32, bitsPerSample: 8, samplesPerPixel: 4,
                                       hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
            src.draw(in: NSRect(x: 0, y: 0, width: 32, height: 32))
            NSGraphicsContext.restoreGraphicsState()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try? rep.representation(using: .png, properties: [:])?.write(to: dir.appendingPathComponent(h + ".png"))
            NotificationCenter.default.post(name: .sfwbBookmarks, object: nil)
        }
    }
}

// MARK: drag and drop

enum BookmarkDrag {
    static let type = NSPasteboard.PasteboardType("app.sfwb.bookmark")
    static let types: [NSPasteboard.PasteboardType] = [type, .URL, .string]
    /// A bookmark on the pasteboard: its id for moving it here, its address for other apps.
    static func writer(_ n: BookmarkNode) -> NSPasteboardItem {
        let p = NSPasteboardItem()
        p.setString(n.id.uuidString, forType: type)
        if let u = n.url { p.setString(u, forType: .URL); p.setString(u, forType: .string) }
        return p
    }
    /// What's being dragged: bookmarks of ours, or new links (from a page, the address field or another app).
    static func read(_ info: NSDraggingInfo) -> (nodes: [BookmarkNode], links: [(title: String, url: String)]) {
        var nodes: [BookmarkNode] = [], links: [(String, String)] = []
        for item in info.draggingPasteboard.pasteboardItems ?? [] {
            if let id = item.string(forType: type).flatMap(UUID.init(uuidString:)), let n = Bookmarks.shared.node(id: id) { nodes.append(n); continue }
            let s = (item.string(forType: .URL) ?? item.string(forType: .string) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard let u = URL(string: s), u.scheme == "http" || u.scheme == "https", let host = u.host else { continue }
            let title = item.string(forType: NSPasteboard.PasteboardType("public.url-name")) ?? host
            links.append((title, s))
        }
        return (nodes, links)
    }
    static func canDrop(_ info: NSDraggingInfo, into folder: BookmarkNode) -> Bool {
        let d = read(info)
        let roots = Bookmarks.shared.roots
        return !(d.nodes.isEmpty && d.links.isEmpty) && !d.nodes.contains { n in n === folder || n.contains(folder) || roots.contains { $0 === n } }
    }
    /// Moves the dragged bookmarks into a folder before `index`, or adds the dragged links there.
    @discardableResult
    static func perform(_ info: NSDraggingInfo, into folder: BookmarkNode, at index: Int?) -> Bool {
        guard canDrop(info, into: folder) else { return false }
        let d = read(info)
        var at = index ?? folder.children!.count
        for n in d.nodes where Bookmarks.shared.move(n, to: folder, at: at) {
            at = (folder.children!.firstIndex { $0 === n } ?? at) + 1
        }
        for l in d.links { Bookmarks.shared.add(title: l.title, url: l.url, to: folder, at: at); at += 1 }
        return true
    }
    static func image(of v: NSView) -> NSImage {
        let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds)!
        v.cacheDisplay(in: v.bounds, to: rep)
        let i = NSImage(size: v.bounds.size)
        i.addRepresentation(rep)
        return i
    }
}

/// The source of bookmark drags. Not the dragged view: that view may be rebuilt while the drag goes on.
final class BookmarkDragSource: NSObject, NSDraggingSource {
    static let shared = BookmarkDragSource()
    func draggingSession(_ s: NSDraggingSession, sourceOperationMaskFor c: NSDraggingContext) -> NSDragOperation {
        c == .withinApplication ? .move : .copy
    }
    func draggingSession(_ s: NSDraggingSession, endedAt p: NSPoint, operation: NSDragOperation) { FolderPanel.closeAll() }
    /// Waits to see whether a press is a click or the start of a drag, and starts the drag.
    static func clickOrDrag(_ e: NSEvent, in v: NSView, node: BookmarkNode, click: (NSEvent) -> Void) {
        guard let w = v.window else { return }
        let start = e.locationInWindow
        while let next = w.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) {
            if next.type == .leftMouseUp { click(next); return }
            if hypot(next.locationInWindow.x - start.x, next.locationInWindow.y - start.y) > 4 {
                let item = NSDraggingItem(pasteboardWriter: BookmarkDrag.writer(node))
                item.setDraggingFrame(v.bounds, contents: BookmarkDrag.image(of: v))
                v.beginDraggingSession(with: [item], event: e, source: shared)
                return
            }
        }
    }
}

// MARK: bar

/// A bookmark or folder on the bar.
final class BookmarkButton: NSButton {
    let node: BookmarkNode
    var onClick: (BookmarkButton, NSEvent.ModifierFlags) -> Void = { _, _ in }
    init(_ n: BookmarkNode) {
        node = n
        super.init(frame: .zero)
        title = n.title.isEmpty ? (n.url ?? "") : n.title
        image = Favicons.image(for: n)
        image?.size = NSSize(width: 16, height: 16)
        imagePosition = .imageLeading
        imageHugsTitle = true
        bezelStyle = .recessed
        showsBorderOnlyWhileMouseInside = true
        font = .systemFont(ofSize: 12)
        lineBreakMode = .byTruncatingTail
        toolTip = n.url.map { "\(n.title)\n\($0)" } ?? n.title
        setAccessibilityLabel(n.isFolder ? "\(n.title) folder" : n.title)
        target = self
        action = #selector(keyClick)
        wantsLayer = true
        layer?.cornerRadius = 4
    }
    required init?(coder: NSCoder) { fatalError() }
    var dropTarget = false { didSet { layer?.backgroundColor = dropTarget ? NSColor.controlAccentColor.withAlphaComponent(0.3).cgColor : nil } }
    @objc func keyClick() { onClick(self, NSApp.currentEvent?.modifierFlags ?? []) }   // Space with Full Keyboard Access
    override func mouseDown(with e: NSEvent) {
        BookmarkDragSource.clickOrDrag(e, in: self, node: node) { up in onClick(self, up.modifierFlags) }
    }
    override func otherMouseUp(with e: NSEvent) { if e.buttonNumber == 2 { onClick(self, .command) } }   // middle click: new tab
}

/// The bookmarks bar, under the address row.
final class BookmarkBar: NSView {
    static var shown: Bool {
        get { defaults.object(forKey: "bookmarksBar") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "bookmarksBar"); NotificationCenter.default.post(name: .sfwbBookmarksBar, object: nil) }
    }
    let opener: BookmarkOpener
    var edit: (BookmarkNode, NSView) -> Void = { _, _ in }
    private(set) var buttons: [BookmarkButton] = []
    private var visible = 0
    let more = NSButton(image: NSImage(systemSymbolName: "chevron.right.2", accessibilityDescription: "More bookmarks")!, target: nil, action: nil)
    private let hint = NSTextField(labelWithString: "Drag links here, or press ⌘D to bookmark a page")
    private let line = NSView()
    private var springTimer: Timer?
    private var spring: NSView?

    init(opener: @escaping BookmarkOpener) {
        self.opener = opener
        super.init(frame: .zero)
        more.isBordered = false
        more.toolTip = "More bookmarks"
        more.target = self
        more.action = #selector(showMore)
        hint.font = .systemFont(ofSize: 11)
        hint.textColor = .tertiaryLabelColor
        line.wantsLayer = true
        line.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
        line.isHidden = true
        for v in [more, hint, line] { addSubview(v) }
        registerForDraggedTypes(BookmarkDrag.types)
        NotificationCenter.default.addObserver(self, selector: #selector(reload), name: .sfwbBookmarks, object: nil)
        reload()
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc func reload() {
        buttons.forEach { $0.removeFromSuperview() }
        buttons = Bookmarks.shared.bar.children!.map { n in
            let b = BookmarkButton(n)
            b.onClick = { [weak self] b, mods in self?.clicked(b, mods) }
            b.menu = itemMenu(n, b)
            addSubview(b)
            return b
        }
        hint.isHidden = !buttons.isEmpty
        needsLayout = true
    }
    override var isFlipped: Bool { true }
    override func layout() {
        super.layout()
        let h = bounds.height
        var x: CGFloat = 0
        let widths = buttons.map { min(160, ceil($0.intrinsicContentSize.width)) }
        let total = widths.reduce(0, +) + CGFloat(max(0, widths.count - 1)) * 2
        let room = total > bounds.width ? bounds.width - 26 : bounds.width
        visible = 0
        for (b, w) in zip(buttons, widths) {
            b.isHidden = x + w > room
            if !b.isHidden { b.frame = NSRect(x: x, y: 0, width: w, height: h); visible += 1 }
            x += w + 2
        }
        more.isHidden = visible == buttons.count
        more.frame = NSRect(x: bounds.width - 22, y: 0, width: 22, height: h)
        hint.sizeToFit()
        hint.frame.origin = NSPoint(x: 6, y: (h - hint.frame.height) / 2)
    }

    func clicked(_ b: BookmarkButton, _ mods: NSEvent.ModifierFlags) {
        if b.node.isFolder { FolderPanel.toggle(b.node, below: b, opener: opener) }
        else if let u = b.node.url.flatMap(URL.init(string:)) { opener(u, mods.contains(.command)) }
    }
    @objc func showMore() {
        FolderPanel.toggle(Bookmarks.shared.bar, from: visible, below: more, opener: opener)
    }
    func itemMenu(_ n: BookmarkNode, _ v: NSView) -> NSMenu {
        let m = NSMenu()
        func add(_ t: String, _ f: @escaping () -> Void) { m.addItem(ClosureItem(t, f)) }
        if let u = n.url.flatMap(URL.init(string:)) {
            add("Open in New Tab") { [weak self] in self?.opener(u, true) }
        } else {
            add("Open All in Tabs") { [weak self] in n.links.compactMap { $0.url.flatMap(URL.init(string:)) }.forEach { self?.opener($0, true) } }
        }
        add(n.isFolder ? "Rename…" : "Edit…") { [weak self] in self?.edit(n, v) }
        add("Delete") { BookmarkManager.delete([n]) }
        m.addItem(.separator())
        barMenuItems().forEach(m.addItem)
        return m
    }
    func barMenuItems() -> [NSMenuItem] {
        [ClosureItem("New Folder") { Bookmarks.shared.addFolder("New Folder", to: Bookmarks.shared.bar) },
         ClosureItem("Bookmark Manager") { BookmarkManager.show() },
         ClosureItem("Hide Bookmarks Bar") { BookmarkBar.shown = false }]
    }
    override func menu(for e: NSEvent) -> NSMenu? {
        let m = NSMenu()
        barMenuItems().forEach(m.addItem)
        return m
    }

    // Dropping: between buttons inserts there (a line shows where); over the middle of a folder puts it inside,
    // and holding it there opens the folder so it can go deeper.
    /// Where a drop at x lands: the folder under it, or an index on the bar.
    func target(atX x: CGFloat) -> (into: BookmarkButton?, index: Int) {
        let shown = buttons.prefix(visible)
        if let b = shown.first(where: { $0.node.isFolder && x > $0.frame.minX + $0.frame.width * 0.25 && x < $0.frame.maxX - $0.frame.width * 0.25 }) {
            return (b, 0)
        }
        return (nil, shown.filter { $0.frame.midX < x }.count)
    }
    private func update(_ info: NSDraggingInfo) -> NSDragOperation {
        let x = convert(info.draggingLocation, from: nil).x
        let t = target(atX: x)
        let bar = Bookmarks.shared.bar
        buttons.forEach { $0.dropTarget = $0 === t.into }
        let overMore = !more.isHidden && x > more.frame.minX
        let folder = t.into?.node ?? bar
        guard !overMore, BookmarkDrag.canDrop(info, into: folder) else { line.isHidden = true; springTo(overMore ? more : nil); return overMore ? .move : [] }
        if t.into == nil {
            let shown = buttons.prefix(visible)
            let lx = t.index == 0 ? 0 : t.index < shown.count ? shown[t.index].frame.minX - 1 : shown[t.index - 1].frame.maxX + 1
            line.frame = NSRect(x: max(0, lx - 1), y: 2, width: 2, height: bounds.height - 4)
        }
        line.isHidden = t.into != nil
        springTo(t.into)
        return BookmarkDrag.read(info).nodes.isEmpty ? .copy : .move
    }
    private func springTo(_ v: NSView?) {
        guard v !== spring else { return }
        spring = v
        springTimer?.invalidate()
        guard let v else { return }
        springTimer = Timer(timeInterval: 0.6, repeats: false) { [weak self] _ in
            guard let self else { return }
            if let b = v as? BookmarkButton { FolderPanel.show(b.node, below: b, opener: self.opener, key: false) }
            else { FolderPanel.show(Bookmarks.shared.bar, from: self.visible, below: self.more, opener: self.opener, key: false) }
        }
        RunLoop.main.add(springTimer!, forMode: .common)
    }
    private func endDrag() {
        line.isHidden = true
        buttons.forEach { $0.dropTarget = false }
        springTo(nil)
    }
    override func draggingEntered(_ info: NSDraggingInfo) -> NSDragOperation { update(info) }
    override func draggingUpdated(_ info: NSDraggingInfo) -> NSDragOperation { update(info) }
    override func draggingExited(_ info: NSDraggingInfo?) { endDrag() }
    override func performDragOperation(_ info: NSDraggingInfo) -> Bool {
        let t = target(atX: convert(info.draggingLocation, from: nil).x)
        endDrag()
        FolderPanel.closeAll()
        return BookmarkDrag.perform(info, into: t.into?.node ?? Bookmarks.shared.bar, at: t.into == nil ? t.index : nil)
    }
}

/// A menu item that runs a closure.
final class ClosureItem: NSMenuItem {
    private let run: () -> Void
    init(_ title: String, _ run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(go), keyEquivalent: "")
        target = self
    }
    required init(coder: NSCoder) { fatalError() }
    @objc private func go() { run() }
}

// MARK: folder panels

/// A row in a folder panel: a bookmark, a folder (opens beside), or a command.
final class FolderRow: NSView {
    let node: BookmarkNode?
    let label = NSTextField(labelWithString: "")
    let icon = NSImageView()
    var selected = false { didSet { needsDisplay = true; label.textColor = selected ? .selectedMenuItemTextColor : (node == nil && !enabled ? .disabledControlTextColor : .labelColor) } }
    var dropTarget = false { didSet { needsDisplay = true } }
    var enabled = true
    var onHover: () -> Void = {}
    var onClick: (NSEvent.ModifierFlags) -> Void = { _ in }
    init(node: BookmarkNode?, title: String? = nil) {
        self.node = node
        super.init(frame: NSRect(x: 0, y: 0, width: 260, height: 24))
        label.stringValue = title ?? node.map { $0.title.isEmpty ? ($0.url ?? "") : $0.title } ?? ""
        label.font = .menuFont(ofSize: 13)
        label.lineBreakMode = .byTruncatingTail
        icon.image = node.map(Favicons.image(for:))
        icon.image?.size = NSSize(width: 16, height: 16)
        let chevron = NSImageView(image: NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil)!)
        chevron.isHidden = node?.isFolder != true
        chevron.contentTintColor = .secondaryLabelColor
        for v in [icon, label, chevron] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10), icon.centerYAnchor.constraint(equalTo: centerYAnchor),
            icon.widthAnchor.constraint(equalToConstant: 16), icon.heightAnchor.constraint(equalToConstant: 16),
            label.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 6), label.centerYAnchor.constraint(equalTo: centerYAnchor),
            label.trailingAnchor.constraint(lessThanOrEqualTo: chevron.leadingAnchor, constant: -4),
            chevron.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10), chevron.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        toolTip = node?.url
        setAccessibilityElement(true)
        setAccessibilityRole(.menuItem)
        setAccessibilityLabel(label.stringValue)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { fatalError() }
    override func mouseEntered(with e: NSEvent) { if enabled { onHover() } }
    override func mouseDown(with e: NSEvent) {
        guard enabled else { return }
        if let n = node { BookmarkDragSource.clickOrDrag(e, in: self, node: n) { onClick($0.modifierFlags) } } else { onClick(e.modifierFlags) }
    }
    override func otherMouseUp(with e: NSEvent) { if e.buttonNumber == 2 { onClick(.command) } }
    override func draw(_ r: NSRect) {
        guard selected || dropTarget else { return }
        (dropTarget ? NSColor.controlAccentColor.withAlphaComponent(0.35) : NSColor.selectedContentBackgroundColor).setFill()
        NSBezierPath(roundedRect: bounds.insetBy(dx: 5, dy: 0), xRadius: 4, yRadius: 4).fill()
    }
}

/// A folder's contents in a menu-like panel. Unlike a menu, its rows can be dragged out (onto the bar, another folder,
/// the manager) and things can be dropped in.
final class FolderPanel: NSPanel {
    static var chain: [FolderPanel] = []
    static var isOpen: Bool { !chain.isEmpty }
    private static var monitor: Any?
    let folder: BookmarkNode, start: Int
    weak var anchor: NSView?
    let opener: BookmarkOpener
    private let list = FlippedView()
    private var rows: [FolderRow] = []
    private var selected = -1
    private var springTimer: Timer?, hoverTimer: Timer?
    private let line = NSView()

    static func toggle(_ f: BookmarkNode, from start: Int = 0, below v: NSView, opener: @escaping BookmarkOpener) {
        if chain.first?.anchor === v { closeAll() } else { show(f, from: start, below: v, opener: opener) }
    }
    /// Opens a folder under a bar button, or beside a row of an open panel (closing deeper ones).
    static func show(_ f: BookmarkNode, from start: Int = 0, below v: NSView, opener: @escaping BookmarkOpener, key: Bool = true) {
        if let i = chain.firstIndex(where: { $0.rows.contains { $0 === v } }) {
            chain[(i + 1)...].forEach { $0.close() }
            chain.removeSubrange((i + 1)...)
        } else {
            if chain.first?.anchor === v { return }
            closeAll()
        }
        guard let parent = v.window else { return }
        let p = FolderPanel(f, start: start, anchor: v, opener: opener)
        let r = parent.convertToScreen(v.convert(v.bounds, to: nil))
        let screen = (parent.screen ?? NSScreen.main!).visibleFrame
        let h = min(p.frame.height, r.minY - screen.minY - 4)
        var origin = v.window is FolderPanel ? NSPoint(x: r.maxX - 2, y: r.maxY + 5 - h) : NSPoint(x: r.minX, y: r.minY - 2 - h)
        if origin.x + p.frame.width > screen.maxX { origin.x = (v.window is FolderPanel ? r.minX - p.frame.width + 2 : screen.maxX - p.frame.width) }
        if origin.y < screen.minY { origin.y = screen.minY }
        p.setFrame(NSRect(origin: origin, size: NSSize(width: p.frame.width, height: max(30, h))), display: true)
        (chain.first?.parent ?? parent).addChildWindow(p, ordered: .above)
        chain.append(p)
        p.orderFront(nil)
        if key { p.makeKey() }
        if monitor == nil {
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { e in
                guard !(e.window is FolderPanel) else { return e }
                // A click on the button that opened the panel only closes it.
                let onAnchor = chain.first?.anchor.map { a in a.window === e.window && a.bounds.contains(a.convert(e.locationInWindow, from: nil)) } ?? false
                closeAll()
                return onAnchor && e.type == .leftMouseDown ? nil : e
            }
        }
    }
    static func closeAll() {
        guard !chain.isEmpty else { return }
        let parent = chain.first?.parent
        chain.reversed().forEach { $0.parent?.removeChildWindow($0); $0.close() }
        chain = []
        if let m = monitor { NSEvent.removeMonitor(m); monitor = nil }
        parent?.makeKey()
    }

    private init(_ f: BookmarkNode, start: Int, anchor: NSView, opener: @escaping BookmarkOpener) {
        folder = f
        self.start = start
        self.anchor = anchor
        self.opener = opener
        super.init(contentRect: NSRect(x: 0, y: 0, width: 260, height: 100), styleMask: [.borderless], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        let fx = NSVisualEffectView()
        fx.material = .menu
        fx.state = .active
        fx.wantsLayer = true
        fx.layer?.cornerRadius = 7
        fx.layer?.masksToBounds = true
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.documentView = list
        scroll.autoresizingMask = [.width, .height]
        fx.addSubview(scroll)
        contentView = fx
        line.wantsLayer = true
        line.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
        line.isHidden = true
        list.registerForDraggedTypes(BookmarkDrag.types)
        list.panel = self
        build()
        NotificationCenter.default.addObserver(self, selector: #selector(build), name: .sfwbBookmarks, object: nil)
        setAccessibilityRole(.menu)
        setAccessibilityLabel(f.title)
    }
    override var canBecomeKey: Bool { true }

    @objc private func build() {
        list.subviews.forEach { $0.removeFromSuperview() }
        let items = Array(folder.children!.dropFirst(start))
        rows = items.map { FolderRow(node: $0) }
        if items.isEmpty { let r = FolderRow(node: nil, title: "Empty"); r.enabled = false; r.selected = false; rows.append(r) }
        let links = items.filter { !$0.isFolder }
        if start == 0, links.count > 1 { rows.append(FolderRow(node: nil, title: "Open All in Tabs")) }
        var y: CGFloat = 5
        for (i, r) in rows.enumerated() {
            if r.node == nil && r.enabled && i > 0 {
                let sep = NSBox(frame: NSRect(x: 10, y: y + 3, width: 240, height: 1)); sep.boxType = .separator
                list.addSubview(sep); y += 7
            }
            r.frame = NSRect(x: 0, y: y, width: 260, height: 24)
            r.onHover = { [weak self] in self?.select(i, hover: true) }
            r.onClick = { [weak self] m in self?.activate(i, m) }
            list.addSubview(r)
            y += 24
        }
        list.addSubview(line)
        list.frame = NSRect(x: 0, y: 0, width: 260, height: y + 5)
        if isVisible { var f = frame; let h = min(y + 5, f.maxY - ((screen?.visibleFrame.minY ?? 0) + 4)); f.origin.y = f.maxY - h; f.size.height = h; setFrame(f, display: true) }
        else { setContentSize(NSSize(width: 260, height: y + 5)) }
        selected = -1
    }

    private func select(_ i: Int, hover: Bool = false) {
        guard rows.indices.contains(i), rows[i].enabled else { return }
        rows.forEach { $0.selected = false }
        rows[i].selected = true
        selected = i
        hoverTimer?.invalidate()
        guard hover else { return }
        // As in a menu: resting on a folder opens it beside, on anything else closes what's open beside.
        hoverTimer = Timer(timeInterval: 0.25, repeats: false) { [weak self] _ in
            guard let self, self.selected == i, let me = FolderPanel.chain.firstIndex(of: self) else { return }
            if let n = self.rows[i].node, n.isFolder { FolderPanel.show(n, below: self.rows[i], opener: self.opener, key: false) }
            else { FolderPanel.chain[(me + 1)...].forEach { $0.close() }; FolderPanel.chain.removeSubrange((me + 1)...) }
        }
        RunLoop.main.add(hoverTimer!, forMode: .common)
    }
    private func activate(_ i: Int, _ mods: NSEvent.ModifierFlags) {
        let r = rows[i]
        if let n = r.node, n.isFolder { FolderPanel.show(n, below: r, opener: opener); return }
        let urls = (r.node.map { [$0] } ?? folder.children!.filter { !$0.isFolder }).compactMap { $0.url.flatMap(URL.init(string:)) }
        FolderPanel.closeAll()
        if r.node == nil { urls.forEach { opener($0, true) } } else if let u = urls.first { opener(u, mods.contains(.command)) }
    }
    override func keyDown(with e: NSEvent) {
        let enabled = rows.indices.filter { rows[$0].enabled }
        switch e.keyCode {
        case 125: select(enabled.first { $0 > selected } ?? enabled.first ?? -1)                              // down
        case 126: select(enabled.last { $0 < selected } ?? enabled.last ?? -1)                                // up
        case 36, 76, 49: if selected >= 0 { activate(selected, e.modifierFlags) }                            // return, enter, space
        case 124: if selected >= 0, rows[selected].node?.isFolder == true { activate(selected, []) ; FolderPanel.chain.last?.select(0) } // right
        case 123: if let me = FolderPanel.chain.firstIndex(of: self), me > 0 {                                   // left
            FolderPanel.chain[me...].forEach { $0.close() }; FolderPanel.chain.removeSubrange(me...); FolderPanel.chain.last?.makeKey()
        }
        case 53: FolderPanel.closeAll()                                                                       // esc
        default: super.keyDown(with: e)
        }
    }
    override func cancelOperation(_ sender: Any?) { FolderPanel.closeAll() }

    // Drops: onto a folder row puts it inside (and opens it after a moment), between rows inserts there.
    fileprivate func target(_ info: NSDraggingInfo) -> (into: FolderRow?, index: Int) {
        let p = list.convert(info.draggingLocation, from: nil)
        let real = rows.filter { $0.node != nil }
        if let r = real.first(where: { $0.node!.isFolder && $0.frame.insetBy(dx: 0, dy: 6).contains(p) }) { return (r, 0) }
        return (nil, start + real.filter { $0.frame.midY < p.y }.count)
    }
    fileprivate func dragUpdated(_ info: NSDraggingInfo) -> NSDragOperation {
        let t = target(info)
        rows.forEach { $0.dropTarget = $0 === t.into }
        guard BookmarkDrag.canDrop(info, into: t.into?.node ?? folder) else { line.isHidden = true; return [] }
        let real = rows.filter { $0.node != nil }
        let k = t.index - start
        let y = real.isEmpty ? 5 : k < real.count ? real[k].frame.minY : real[real.count - 1].frame.maxY
        line.frame = NSRect(x: 10, y: y - 1, width: 240, height: 2)
        line.isHidden = t.into != nil
        if let r = t.into, springTimer?.userInfo as? FolderRow !== r {
            springTimer?.invalidate()
            springTimer = Timer(timeInterval: 0.6, target: self, selector: #selector(springOpen(_:)), userInfo: r, repeats: false)
            RunLoop.main.add(springTimer!, forMode: .common)
        } else if t.into == nil { springTimer?.invalidate(); springTimer = nil }
        return BookmarkDrag.read(info).nodes.isEmpty ? .copy : .move
    }
    @objc private func springOpen(_ t: Timer) {
        if let r = t.userInfo as? FolderRow, let n = r.node { FolderPanel.show(n, below: r, opener: opener, key: false) }
    }
    fileprivate func dragEnded() {
        line.isHidden = true
        rows.forEach { $0.dropTarget = false }
        springTimer?.invalidate(); springTimer = nil
    }
    fileprivate func drop(_ info: NSDraggingInfo) -> Bool {
        let t = target(info)
        dragEnded()
        defer { FolderPanel.closeAll() }
        return BookmarkDrag.perform(info, into: t.into?.node ?? folder, at: t.into == nil ? t.index : nil)
    }
}

final class FlippedView: NSView {
    weak var panel: FolderPanel?
    override var isFlipped: Bool { true }
    override func draggingEntered(_ info: NSDraggingInfo) -> NSDragOperation { panel?.dragUpdated(info) ?? [] }
    override func draggingUpdated(_ info: NSDraggingInfo) -> NSDragOperation { panel?.dragUpdated(info) ?? [] }
    override func draggingExited(_ info: NSDraggingInfo?) { panel?.dragEnded() }
    override func performDragOperation(_ info: NSDraggingInfo) -> Bool { panel?.drop(info) ?? false }
}

// MARK: editor (the star's popover)

/// Name, folder and (from the bar's Edit…) address of a bookmark, with Done and Remove.
final class BookmarkEditor: NSViewController, NSTextFieldDelegate {
    let node: BookmarkNode
    private let isNew: Bool, showsURL: Bool
    private let titleField = NSTextField(), urlField = NSTextField(), newFolderField = NSTextField()
    private let folderPopup = NSPopUpButton()
    private var folders: [BookmarkNode] = []
    private var finished = false
    private var newFolderRow: NSGridRow!
    var close: () -> Void = {}

    init(_ n: BookmarkNode, isNew: Bool, showsURL: Bool = false) {
        node = n
        self.isNew = isNew
        self.showsURL = showsURL && !n.isFolder
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    override func loadView() {
        let heading = NSTextField(labelWithString: node.isFolder ? "Edit folder" : isNew ? "Bookmark added" : "Edit bookmark")
        heading.font = .systemFont(ofSize: 13, weight: .semibold)
        titleField.stringValue = node.title
        urlField.stringValue = node.url ?? ""
        newFolderField.placeholderString = "New folder name"
        for f in [titleField, urlField, newFolderField] { f.delegate = self; f.lineBreakMode = .byTruncatingTail }
        folderPopup.target = self
        folderPopup.action = #selector(folderChanged)
        let here = Bookmarks.shared.parent(of: node)
        for (f, depth) in Bookmarks.shared.folders where f !== node && !node.contains(f) {
            folderPopup.addItem(withTitle: f.title)
            folderPopup.lastItem?.indentationLevel = depth
            folderPopup.lastItem?.image = Favicons.folder
            folders.append(f)
            if f === here { folderPopup.select(folderPopup.lastItem) }
        }
        folderPopup.menu?.addItem(.separator())
        folderPopup.addItem(withTitle: "New Folder…")
        let remove = NSButton(title: node.isFolder ? "Delete" : "Remove", target: self, action: #selector(removeIt))
        let done = NSButton(title: "Done", target: self, action: #selector(doneIt))
        done.keyEquivalent = "\r"
        let buttons = NSStackView(views: [NSView(), remove, done])
        let grid = NSGridView(views: [[NSTextField(labelWithString: "Name:"), titleField]]
                              + (showsURL ? [[NSTextField(labelWithString: "Address:"), urlField]] : [])
                              + [[NSTextField(labelWithString: "Folder:"), folderPopup], [NSGridCell.emptyContentView, newFolderField]])
        grid.column(at: 0).xPlacement = .trailing
        grid.rowAlignment = .firstBaseline
        grid.rowSpacing = 8
        newFolderRow = grid.row(at: grid.numberOfRows - 1)
        newFolderRow.isHidden = true
        let stack = NSStackView(views: [heading, grid, buttons])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.edgeInsets = NSEdgeInsets(top: 14, left: 16, bottom: 14, right: 16)
        NSLayoutConstraint.activate([titleField.widthAnchor.constraint(equalToConstant: 220), folderPopup.widthAnchor.constraint(equalTo: titleField.widthAnchor),
                                     buttons.widthAnchor.constraint(equalTo: grid.widthAnchor)])
        if showsURL { urlField.widthAnchor.constraint(equalTo: titleField.widthAnchor).isActive = true }
        newFolderField.widthAnchor.constraint(equalTo: titleField.widthAnchor).isActive = true
        view = stack
        preferredContentSize = stack.fittingSize
    }
    override func viewDidAppear() {
        super.viewDidAppear()
        view.window?.makeFirstResponder(titleField)
        titleField.currentEditor()?.selectAll(nil)
    }
    @objc func folderChanged() {
        let isNewFolder = folderPopup.indexOfSelectedItem >= folders.count
        newFolderRow.isHidden = !isNewFolder
        preferredContentSize = view.fittingSize
        if isNewFolder {
            // The new folder goes into the folder picked before.
            folderPopup.selectItem(at: folders.firstIndex { $0 === Bookmarks.shared.parent(of: node) } ?? 0)
            view.window?.makeFirstResponder(newFolderField)
        }
    }
    /// Keeps the edits; called on Done and when the popover closes any other way.
    func apply() {
        guard !finished else { return }
        finished = true
        let t = titleField.stringValue.trimmingCharacters(in: .whitespaces)
        if !t.isEmpty { node.title = t }
        if showsURL, let u = URL(string: urlField.stringValue.trimmingCharacters(in: .whitespaces)), u.scheme != nil { node.url = u.absoluteString }
        var dest = folders.indices.contains(folderPopup.indexOfSelectedItem) ? folders[folderPopup.indexOfSelectedItem] : Bookmarks.shared.bar
        let name = newFolderField.stringValue.trimmingCharacters(in: .whitespaces)
        if !newFolderRow.isHidden, !name.isEmpty { dest = Bookmarks.shared.addFolder(name, to: dest) }
        if Bookmarks.shared.parent(of: node) !== dest { Bookmarks.shared.move(node, to: dest) } else { Bookmarks.shared.changed() }
    }
    @objc func doneIt() { apply(); close() }
    @objc func removeIt() {
        finished = true
        close()
        BookmarkManager.delete([node])
    }
    func control(_ c: NSControl, textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        if sel == #selector(NSResponder.insertNewline(_:)) { doneIt(); return true }
        return false
    }
}

// MARK: manager

/// The bookmark manager: folders on the left, the chosen folder's contents on the right, search across everything.
final class BookmarkManager: NSWindowController, NSOutlineViewDataSource, NSOutlineViewDelegate, NSTableViewDataSource,
                             NSTableViewDelegate, NSTextFieldDelegate, NSWindowDelegate, NSMenuDelegate {
    static var shared: BookmarkManager?
    static var opener: BookmarkOpener = { _, _ in }
    static func show(select n: BookmarkNode? = nil) {
        let m = shared ?? BookmarkManager()
        shared = m
        m.showWindow(nil)
        if let n { m.reveal(n) }
        NSApp.activate(ignoringOtherApps: true)
    }
    /// Deletes bookmarks; a folder that holds anything is confirmed first. The manager's window can undo it.
    static func delete(_ nodes: [BookmarkNode], undo: UndoManager? = nil) {
        let count = nodes.reduce(0) { $0 + ($1.isFolder ? $1.links.count : 0) }
        if count > 0 && undo == nil {
            let a = NSAlert()
            a.messageText = nodes.count == 1 ? "Delete “\(nodes[0].title)”?" : "Delete \(nodes.count) items?"
            a.informativeText = "This deletes \(count) bookmark\(count == 1 ? "" : "s") inside."
            a.addButton(withTitle: "Delete")
            a.addButton(withTitle: "Cancel")
            guard a.runModal() == .alertFirstButtonReturn else { return }
        }
        let gone = nodes.compactMap { n in Bookmarks.shared.remove(n).map { (n, $0) } }
        guard let undo, !gone.isEmpty else { return }
        undo.registerUndo(withTarget: Bookmarks.shared) { b in
            for (n, w) in gone.reversed() { b.insert(n, into: w.parent, at: w.index) }
        }
        undo.setActionName(gone.count == 1 ? "Delete Bookmark" : "Delete Bookmarks")
    }

    let outline = KeyOutline(), table = KeyTable(), search = NSSearchField()
    private var shownFolder: BookmarkNode = Bookmarks.shared.bar
    private var items: [BookmarkNode] = []
    private var searching: Bool { !search.stringValue.trimmingCharacters(in: .whitespaces).isEmpty }

    init() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 520), styleMask: [.titled, .closable, .resizable, .miniaturizable],
                         backing: .buffered, defer: false)
        w.title = "Bookmark Manager"
        w.minSize = NSSize(width: 520, height: 300)
        w.isReleasedWhenClosed = false
        super.init(window: w)
        w.delegate = self

        let name = NSTableColumn(identifier: .init("name")); name.title = "Name"; name.width = 300
        let addr = NSTableColumn(identifier: .init("url")); addr.title = "Address"; addr.width = 340
        outline.addTableColumn(NSTableColumn(identifier: .init("folder")))
        outline.outlineTableColumn = outline.tableColumns[0]
        outline.headerView = nil
        outline.style = .inset   // not .sourceList, whose selection is the system accent colour
        table.addTableColumn(name)
        table.addTableColumn(addr)
        table.style = .inset
        table.allowsMultipleSelection = true
        table.doubleAction = #selector(openSelected)
        table.target = self
        for v in [outline, table] as [NSTableView] {
            v.registerForDraggedTypes(BookmarkDrag.types)
            v.setDraggingSourceOperationMask(.move, forLocal: true)
            v.setDraggingSourceOperationMask(.copy, forLocal: false)
            v.menu = NSMenu()
            v.menu?.delegate = self
        }
        outline.dataSource = self; outline.delegate = self
        table.dataSource = self; table.delegate = self
        outline.onKey = { [weak self] e in self?.key(e, in: self?.outline) ?? false }
        table.onKey = { [weak self] e in self?.key(e, in: self?.table) ?? false }

        search.placeholderString = "Search bookmarks"
        search.target = self
        search.action = #selector(reloadItems)
        let newFolder = NSButton(title: "New Folder", target: self, action: #selector(addFolder))
        let top = NSStackView(views: [Brand.mascotView(height: 40), Brand.heading("Bookmarks", size: 24, color: .labelColor), NSView(), newFolder, search])
        top.setCustomSpacing(10, after: top.views[0])
        top.edgeInsets = NSEdgeInsets(top: 8, left: 16, bottom: 10, right: 14)
        let searchWidth = search.widthAnchor.constraint(equalToConstant: 240)
        searchWidth.priority = .defaultLow
        NSLayoutConstraint.activate([searchWidth, search.widthAnchor.constraint(greaterThanOrEqualToConstant: 120)])

        func scrolled(_ v: NSTableView, inset: NSEdgeInsets) -> NSView {
            let s = NSScrollView(); s.documentView = v; s.hasVerticalScroller = true; s.autohidesScrollers = true; s.drawsBackground = false
            v.backgroundColor = .clear
            let pad = NSView()
            let glass = GlassPanel(s, inset: 0)
            glass.translatesAutoresizingMaskIntoConstraints = false
            pad.addSubview(glass)
            NSLayoutConstraint.activate([glass.leadingAnchor.constraint(equalTo: pad.leadingAnchor, constant: inset.left),
                                         glass.trailingAnchor.constraint(equalTo: pad.trailingAnchor, constant: -inset.right),
                                         glass.topAnchor.constraint(equalTo: pad.topAnchor, constant: inset.top),
                                         glass.bottomAnchor.constraint(equalTo: pad.bottomAnchor, constant: -inset.bottom)])
            return pad
        }
        let split = GapSplitView()
        split.isVertical = true
        let left = scrolled(outline, inset: NSEdgeInsets(top: 0, left: 14, bottom: 14, right: 0)), right = scrolled(table, inset: NSEdgeInsets(top: 0, left: 0, bottom: 14, right: 14))
        split.addArrangedSubview(left)
        split.addArrangedSubview(right)
        left.widthAnchor.constraint(greaterThanOrEqualToConstant: 160).isActive = true
        split.setHoldingPriority(.init(260), forSubviewAt: 0)
        let stack = NSStackView(views: [top, split])
        stack.orientation = .vertical
        stack.spacing = 0
        stack.edgeInsets.top = 22   // under the title bar
        top.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        split.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        let root = Brand.dress(w)
        stack.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: root.leadingAnchor), stack.trailingAnchor.constraint(equalTo: root.trailingAnchor),
                                     stack.topAnchor.constraint(equalTo: root.topAnchor), stack.bottomAnchor.constraint(equalTo: root.bottomAnchor)])
        stack.layoutSubtreeIfNeeded()
        split.setPosition(220, ofDividerAt: 0)

        NotificationCenter.default.addObserver(self, selector: #selector(modelChanged), name: .sfwbBookmarks, object: nil)
        outline.reloadData()
        Bookmarks.shared.roots.forEach { outline.expandItem($0) }
        outline.selectRowIndexes([0], byExtendingSelection: false)
        reloadItems()
        w.center()
        w.setFrameAutosaveName("SFWBBookmarks")
    }
    required init?(coder: NSCoder) { fatalError() }
    func windowWillClose(_ n: Notification) { search.stringValue = "" }

    @objc func modelChanged() {
        let open = (0..<outline.numberOfRows).compactMap { outline.item(atRow: $0) as? BookmarkNode }.filter { outline.isItemExpanded($0) }
        let picked = table.selectedRowIndexes.compactMap { items.indices.contains($0) ? items[$0] : nil }
        if Bookmarks.shared.parent(of: shownFolder) == nil && !Bookmarks.shared.roots.contains(where: { $0 === shownFolder }) { shownFolder = Bookmarks.shared.bar }
        outline.reloadData()
        open.forEach { outline.expandItem($0) }
        let r = outline.row(forItem: shownFolder)
        if r >= 0 { outline.selectRowIndexes([r], byExtendingSelection: false) }
        reloadItems()
        table.selectRowIndexes(IndexSet(picked.compactMap { p in items.firstIndex { $0 === p } }), byExtendingSelection: false)
    }
    @objc func reloadItems() {
        let q = search.stringValue.trimmingCharacters(in: .whitespaces).lowercased()
        func all(_ f: BookmarkNode) -> [BookmarkNode] { f.children!.flatMap { [$0] + ($0.isFolder ? all($0) : []) } }
        items = q.isEmpty ? shownFolder.children!
            : Bookmarks.shared.roots.flatMap(all).filter { $0.title.lowercased().contains(q) || ($0.url?.lowercased().contains(q) ?? false) }
        table.reloadData()
    }
    func reveal(_ n: BookmarkNode) {
        search.stringValue = ""
        if let p = Bookmarks.shared.parent(of: n) { show(folder: p) }
        if let i = items.firstIndex(where: { $0 === n }) { table.selectRowIndexes([i], byExtendingSelection: false); table.scrollRowToVisible(i) }
        window?.makeFirstResponder(table)
    }
    func show(folder f: BookmarkNode) {
        var p = Bookmarks.shared.parent(of: f)
        while let x = p { outline.expandItem(x); p = Bookmarks.shared.parent(of: x) }
        let r = outline.row(forItem: f)
        if r >= 0 { outline.selectRowIndexes([r], byExtendingSelection: false) }
        shownFolder = f
        reloadItems()
    }

    // MARK: actions
    var selection: [BookmarkNode] {
        if window?.firstResponder === outline, let f = outline.item(atRow: outline.selectedRow) as? BookmarkNode,
           !Bookmarks.shared.roots.contains(where: { $0 === f }) { return [f] }
        return table.selectedRowIndexes.compactMap { items.indices.contains($0) ? items[$0] : nil }
    }
    @objc func openSelected() {
        guard table.clickedRow >= 0 || table.selectedRow >= 0 else { return }
        let n = items[table.clickedRow >= 0 ? table.clickedRow : table.selectedRow]
        if n.isFolder { search.stringValue = ""; show(folder: n) }
        else if let u = n.url.flatMap(URL.init(string:)) { BookmarkManager.opener(u, false) }
    }
    @objc func openInTabs() {
        for n in selection { for l in n.isFolder ? n.links : [n] { if let u = l.url.flatMap(URL.init(string:)) { BookmarkManager.opener(u, true) } } }
    }
    @objc func addFolder() {
        search.stringValue = ""
        let f = Bookmarks.shared.addFolder("New Folder", to: shownFolder)
        reloadItems()
        if let i = items.firstIndex(where: { $0 === f }) { table.selectRowIndexes([i], byExtendingSelection: false); table.editColumn(0, row: i, with: nil, select: true) }
    }
    @objc func rename() { editSelected(column: 0) }
    @objc func editAddress() { editSelected(column: 1) }
    func editSelected(column: Int) {
        if window?.firstResponder === outline, outline.selectedRow >= 0, column == 0, !selection.isEmpty { outline.editColumn(0, row: outline.selectedRow, with: nil, select: true); return }
        guard table.selectedRow >= 0, column == 0 || !items[table.selectedRow].isFolder else { return }
        table.editColumn(column, row: table.selectedRow, with: nil, select: true)
    }
    @objc func deleteSelected() { BookmarkManager.delete(selection, undo: window?.undoManager) }
    func key(_ e: NSEvent, in v: NSTableView?) -> Bool {
        switch e.keyCode {
        case 51, 117: deleteSelected(); return true                            // delete, forward delete
        case 36, 76: if v === table, e.modifierFlags.contains(.command) { openSelected() } else { rename() }; return true   // return: rename, ⌘return: open
        default: return false
        }
    }
    func menuNeedsUpdate(_ m: NSMenu) {
        m.removeAllItems()
        let v: NSTableView = m === outline.menu ? outline : table
        if v.clickedRow >= 0, !v.selectedRowIndexes.contains(v.clickedRow) { v.selectRowIndexes([v.clickedRow], byExtendingSelection: false) }
        if v === outline { window?.makeFirstResponder(outline) } else { window?.makeFirstResponder(table) }
        let sel = selection
        if v === table, sel.count == 1, !sel[0].isFolder { m.addItem(withTitle: "Open", action: #selector(openSelected), keyEquivalent: "") }
        if !sel.isEmpty {
            m.addItem(withTitle: sel.contains { $0.isFolder } || sel.count > 1 ? "Open All in Tabs" : "Open in New Tab", action: #selector(openInTabs), keyEquivalent: "")
            m.addItem(.separator())
            if sel.count == 1 { m.addItem(withTitle: "Rename", action: #selector(rename), keyEquivalent: "") }
            if v === table, sel.count == 1, !sel[0].isFolder { m.addItem(withTitle: "Edit Address", action: #selector(editAddress), keyEquivalent: "") }
            m.addItem(withTitle: "Delete", action: #selector(deleteSelected), keyEquivalent: "")
            m.addItem(.separator())
        }
        m.addItem(withTitle: "New Folder", action: #selector(addFolder), keyEquivalent: "")
        m.items.forEach { $0.target = self }
    }

    // MARK: outline (folders)
    func outlineView(_ o: NSOutlineView, numberOfChildrenOfItem item: Any?) -> Int {
        (item as? BookmarkNode).map { $0.children!.filter(\.isFolder).count } ?? 2
    }
    func outlineView(_ o: NSOutlineView, child i: Int, ofItem item: Any?) -> Any {
        (item as? BookmarkNode).map { $0.children!.filter(\.isFolder)[i] } ?? Bookmarks.shared.roots[i]
    }
    func outlineView(_ o: NSOutlineView, isItemExpandable item: Any) -> Bool { (item as! BookmarkNode).children!.contains(where: \.isFolder) }
    func outlineView(_ o: NSOutlineView, viewFor c: NSTableColumn?, item: Any) -> NSView? {
        let n = item as! BookmarkNode
        let isRoot = Bookmarks.shared.roots.contains { $0 === n }
        let cell = cellView(o, n.title, icon: NSImage(systemSymbolName: isRoot ? (n === Bookmarks.shared.bar ? "menubar.rectangle" : "tray.full") : "folder",
                                                       accessibilityDescription: nil), editable: !isRoot)
        cell.textField?.tag = -1
        return cell
    }
    func outlineView(_ o: NSOutlineView, rowViewForItem item: Any) -> NSTableRowView? { BrandRowView() }
    func outlineViewSelectionDidChange(_ n: Notification) {
        guard let f = outline.item(atRow: outline.selectedRow) as? BookmarkNode, f !== shownFolder || searching else { return }
        shownFolder = f
        search.stringValue = ""
        reloadItems()
    }
    func outlineView(_ o: NSOutlineView, pasteboardWriterForItem item: Any) -> NSPasteboardWriting? {
        let n = item as! BookmarkNode
        return Bookmarks.shared.roots.contains { $0 === n } ? nil : BookmarkDrag.writer(n)
    }
    /// Index among a folder's children for a drop between its subfolders as the outline shows them.
    private func childIndex(_ f: BookmarkNode, folderIndex i: Int) -> Int {
        let subs = f.children!.filter(\.isFolder)
        if i < subs.count { return f.children!.firstIndex { $0 === subs[i] }! }
        return subs.last.map { l in f.children!.firstIndex { $0 === l }! + 1 } ?? f.children!.count
    }
    func outlineView(_ o: NSOutlineView, validateDrop info: NSDraggingInfo, proposedItem item: Any?, proposedChildIndex i: Int) -> NSDragOperation {
        guard let f = item as? BookmarkNode, BookmarkDrag.canDrop(info, into: f) else { return [] }
        return BookmarkDrag.read(info).nodes.isEmpty ? .copy : .move
    }
    func outlineView(_ o: NSOutlineView, acceptDrop info: NSDraggingInfo, item: Any?, childIndex i: Int) -> Bool {
        guard let f = item as? BookmarkNode else { return false }
        return BookmarkDrag.perform(info, into: f, at: i < 0 ? nil : childIndex(f, folderIndex: i))
    }

    // MARK: table (the folder's contents)
    func numberOfRows(in t: NSTableView) -> Int { t === table ? items.count : 0 }
    func tableView(_ t: NSTableView, viewFor c: NSTableColumn?, row: Int) -> NSView? {
        let n = items[row]
        if c?.identifier.rawValue == "url" {
            var text = n.url ?? ""
            if searching, n.isFolder, let p = Bookmarks.shared.parent(of: n) { text = "in \(p.title)" }
            let cell = cellView(t, text, icon: nil, editable: !n.isFolder)
            cell.dimmed = true
            cell.textField?.tag = 1
            return cell
        }
        let cell = cellView(t, n.title, icon: Favicons.image(for: n), editable: true)
        cell.textField?.tag = 0
        return cell
    }
    func tableView(_ t: NSTableView, rowViewForRow row: Int) -> NSTableRowView? { BrandRowView() }
    func tableView(_ t: NSTableView, pasteboardWriterForRow row: Int) -> NSPasteboardWriting? { BookmarkDrag.writer(items[row]) }
    func tableView(_ t: NSTableView, validateDrop info: NSDraggingInfo, proposedRow row: Int, proposedDropOperation op: NSTableView.DropOperation) -> NSDragOperation {
        if op == .on, !(items.indices.contains(row) && items[row].isFolder) { t.setDropRow(row, dropOperation: .above) }
        if searching && !(op == .on && items.indices.contains(row) && items[row].isFolder) { return [] }
        let f = op == .on && items.indices.contains(row) && items[row].isFolder ? items[row] : shownFolder
        guard BookmarkDrag.canDrop(info, into: f) else { return [] }
        return BookmarkDrag.read(info).nodes.isEmpty ? .copy : .move
    }
    func tableView(_ t: NSTableView, acceptDrop info: NSDraggingInfo, row: Int, dropOperation op: NSTableView.DropOperation) -> Bool {
        if op == .on, items.indices.contains(row), items[row].isFolder { return BookmarkDrag.perform(info, into: items[row], at: nil) }
        let index = row < items.count ? shownFolder.children!.firstIndex { $0 === items[row] } ?? row : shownFolder.children!.count
        return BookmarkDrag.perform(info, into: shownFolder, at: index)
    }

    private func cellView(_ t: NSTableView, _ text: String, icon: NSImage?, editable: Bool) -> ManagerCell {
        let cell = ManagerCell()
        let f = NSTextField(labelWithString: text)
        f.lineBreakMode = .byTruncatingTail
        f.isEditable = editable
        f.delegate = self
        f.translatesAutoresizingMaskIntoConstraints = false
        cell.addSubview(f)
        cell.textField = f
        var lead = f.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: 2)
        if let icon {
            let iv = NSImageView(image: icon)
            iv.image?.size = NSSize(width: 16, height: 16)
            iv.translatesAutoresizingMaskIntoConstraints = false
            cell.addSubview(iv)
            cell.imageView = iv
            NSLayoutConstraint.activate([iv.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: 2), iv.centerYAnchor.constraint(equalTo: cell.centerYAnchor),
                                         iv.widthAnchor.constraint(equalToConstant: 16), iv.heightAnchor.constraint(equalToConstant: 16)])
            lead = f.leadingAnchor.constraint(equalTo: iv.trailingAnchor, constant: 6)
        }
        NSLayoutConstraint.activate([lead, f.trailingAnchor.constraint(equalTo: cell.trailingAnchor, constant: -2), f.centerYAnchor.constraint(equalTo: cell.centerYAnchor)])
        return cell
    }
    /// An edited name or address.
    func controlTextDidEndEditing(_ n: Notification) {
        guard let f = n.object as? NSTextField else { return }
        let text = f.stringValue.trimmingCharacters(in: .whitespaces)
        let node: BookmarkNode?
        if f.tag == -1 { let r = outline.row(for: f); node = r >= 0 ? outline.item(atRow: r) as? BookmarkNode : nil }
        else { let r = table.row(for: f); node = items.indices.contains(r) ? items[r] : nil }
        guard let node else { return }
        if f.tag == 1 {
            guard let u = URL(string: text), u.scheme != nil else { f.stringValue = node.url ?? ""; return }
            node.url = u.absoluteString
        } else if !text.isEmpty { node.title = text } else { f.stringValue = node.title; return }
        Bookmarks.shared.changed()
    }
}

/// A manager cell. Dimmed text (addresses) is the brand's darker grey, and white on a selected row.
final class ManagerCell: NSTableCellView {
    var dimmed = false { didSet { tint() } }
    override var backgroundStyle: NSView.BackgroundStyle { didSet { tint() } }
    private func tint() { if dimmed { textField?.textColor = backgroundStyle == .emphasized ? .alternateSelectedControlTextColor : Brand.note } }
}

/// The manager's split: a gap between its two panels, no line.
final class GapSplitView: NSSplitView {
    override var dividerThickness: CGFloat { 12 }
    override func drawDivider(in r: NSRect) {}
}

/// Tables that hand keys to the manager (delete, return).
final class KeyTable: NSTableView {
    var onKey: (NSEvent) -> Bool = { _ in false }
    override func keyDown(with e: NSEvent) { if !onKey(e) { super.keyDown(with: e) } }
}
final class KeyOutline: NSOutlineView {
    var onKey: (NSEvent) -> Bool = { _ in false }
    override func keyDown(with e: NSEvent) { if !onKey(e) { super.keyDown(with: e) } }
}
