// SFW Browser (SFWB): a minimal browser. Only the page is visible; hover the top edge for tabs and the toolbar.
// The window's opacity is adjustable, it can stay on top, and a global panic shortcut pauses and hides everything.
import Cocoa
import WebKit
import Carbon.HIToolbox

let appName = "SFW Browser"
let defaults = UserDefaults.standard
let safariUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
/// What a tab says it is while it shows the mobile sites.
let phoneUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
let fillJS = Bundle.main.url(forResource: "fill", withExtension: "js").flatMap { try? String(contentsOf: $0, encoding: .utf8) }
let supportDir: URL = {
    let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent(Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? appName)
    try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d
}()
let historyTitle = "History", downloadsTitle = "Downloads"
let historyURL = URL(string: "sfwb://history")!, downloadsURL = URL(string: "sfwb://downloads")!
extension Notification.Name {
    static let sfwbDownloads = Notification.Name("sfwbDownloads")
    static let sfwbMinOpacity = Notification.Name("sfwbMinOpacity")
    static let sfwbPanicPrefs = Notification.Name("sfwbPanicPrefs")
}

/// Lowest opacity the slider allows, so the window can't be faded out of sight by accident.
var minOpacity: Double {
    get { defaults.object(forKey: "minOpacity") as? Double ?? 0.5 }
    set { defaults.set(newValue, forKey: "minOpacity"); NotificationCenter.default.post(name: .sfwbMinOpacity, object: nil) }
}

func esc(_ s: String) -> String {
    s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: "\"", with: "&quot;")
}

final class DragView: NSVisualEffectView {
    override var mouseDownCanMoveWindow: Bool { true }
}

/// The address field, with room at its right end for the bookmark star.
final class AddressField: NSTextField {
    final class Cell: NSTextFieldCell {
        override func drawingRect(forBounds r: NSRect) -> NSRect { var d = super.drawingRect(forBounds: r); d.size.width -= 18; return d }
    }
    override class var cellClass: AnyClass? { get { Cell.self } set {} }
}

final class BrowserWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

// MARK: history

final class History {
    static let shared = History()
    struct Entry: Codable { var url: String; var title: String; var date: Date }
    private(set) var entries: [Entry] = [] { didSet { version += 1 } }
    /// Counts changes, so address-bar completion knows when to index the history again.
    private(set) var version = 0
    /// Longer addresses (huge query strings) aren't kept in the history or the saved session.
    static let maxURL = 4096
    private let file = supportDir.appendingPathComponent("history.json")
    /// One write after another, in order: a clear is never overwritten by an older save finishing late.
    private let io = DispatchQueue(label: "sfwb.history")
    init() {
        entries = readKept(file) { try JSONDecoder().decode([Entry].self, from: $0) } ?? []
    }
    func add(url: URL, title: String) {
        guard let s = url.scheme, s == "http" || s == "https", url.absoluteString.count <= History.maxURL else { return }
        if let last = entries.last, last.url == url.absoluteString { entries[entries.count - 1].title = title; save(); return }
        entries.append(Entry(url: url.absoluteString, title: title, date: Date()))
        if entries.count > 5000 { entries.removeFirst(entries.count - 5000) }
        save()
    }
    func clear() { entries = []; save() }
    private func save() {
        let snapshot = entries, f = file
        io.async { try? JSONEncoder().encode(snapshot).write(to: f, options: .atomic) }
    }
    func html() -> String {
        let day = DateFormatter(); day.dateStyle = .full
        let time = DateFormatter(); time.timeStyle = .short
        var rows = "", lastDay = ""
        for e in entries.reversed() {
            let d = day.string(from: e.date)
            if d != lastDay { rows += "<h2>\(esc(d))</h2>"; lastDay = d }
            let host = URL(string: e.url)?.host ?? ""
            rows += "<a href=\"\(esc(e.url))\"><span class=t>\(time.string(from: e.date))</span><span class=n>\(esc(e.title.isEmpty ? e.url : e.title))</span><span class=h>\(esc(host))</span></a>"
        }
        return listPage(title: historyTitle, search: "Search history", rows: rows, empty: "No history yet.")
    }
    /// Adds visits from another browser, newest kept when over the cap.
    func merge(_ visits: [ImportedVisit]) {
        let have = Set(entries.map(\.url))
        entries += visits.filter { !have.contains($0.url) && ($0.url.hasPrefix("http://") || $0.url.hasPrefix("https://")) && $0.url.count <= History.maxURL }
            .map { Entry(url: $0.url, title: $0.title, date: $0.date) }
        entries.sort { $0.date < $1.date }
        if entries.count > 5000 { entries.removeFirst(entries.count - 5000) }
        save()
    }
}

/// A searchable list page, for history.
func listPage(title: String, search: String, rows: String, empty: String) -> String {
    """
    <!doctype html><html><head><meta charset=utf-8><title>\(title)</title><style>
    :root { color-scheme: light dark; }
    body { font: 13px -apple-system, system-ui; margin: 0 auto; max-width: 760px; padding: 24px; }
    input { width: 100%; font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid #8884; margin-bottom: 8px; }
    h2 { font-size: 12px; opacity: .6; margin: 18px 0 4px; font-weight: 600; }
    a { display: flex; gap: 12px; padding: 5px 8px; border-radius: 6px; color: inherit; text-decoration: none; }
    a:hover { background: #8882; }
    .t { opacity: .5; width: 56px; flex: none; } .n { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .h { opacity: .5; flex: none; } .empty { opacity: .6; }
    </style></head><body>
    <input id=q placeholder="\(search)" autofocus>
    <div id=list>\(rows.isEmpty ? "<p class=empty>\(empty)</p>" : rows)</div>
    <script>
    q.oninput = () => { const s = q.value.toLowerCase();
      for (const a of list.querySelectorAll('a')) a.style.display = (a.textContent + a.href).toLowerCase().includes(s) ? '' : 'none';
      for (const h of list.querySelectorAll('h2')) { let n = h.nextElementSibling, any = false;
        while (n && n.tagName === 'A') { if (n.style.display !== 'none') any = true; n = n.nextElementSibling; }
        h.style.display = any ? '' : 'none'; } };
    </script></body></html>
    """
}

// MARK: panic shortcut

struct Shortcut: Equatable {
    var keyCode: UInt16
    var mods: NSEvent.ModifierFlags
    var key: String          // the key's character, for comparing with menu key equivalents
    var label: String
    static let mask: NSEvent.ModifierFlags = [.command, .option, .control, .shift]

    static func == (a: Shortcut, b: Shortcut) -> Bool { a.keyCode == b.keyCode && a.mods == b.mods }

    var carbonMods: UInt32 {
        var m = 0
        if mods.contains(.command) { m |= cmdKey }
        if mods.contains(.option) { m |= optionKey }
        if mods.contains(.control) { m |= controlKey }
        if mods.contains(.shift) { m |= shiftKey }
        return UInt32(m)
    }

    static let keyNames: [UInt16: String] = [53: "⎋", 49: "Space", 36: "↩", 48: "⇥", 51: "⌫", 50: "`",
        122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6", 98: "F7", 100: "F8", 101: "F9", 109: "F10",
        103: "F11", 111: "F12", 105: "F13", 107: "F14", 113: "F15", 123: "←", 124: "→", 125: "↓", 126: "↑"]

    init(keyCode: UInt16, mods: NSEvent.ModifierFlags, key: String) {
        self.keyCode = keyCode
        self.mods = mods.intersection(Shortcut.mask)
        self.key = key.lowercased()
        var l = ""
        if self.mods.contains(.control) { l += "⌃" }
        if self.mods.contains(.option) { l += "⌥" }
        if self.mods.contains(.shift) { l += "⇧" }
        if self.mods.contains(.command) { l += "⌘" }
        label = l + (Shortcut.keyNames[keyCode] ?? key.uppercased())
    }
    init?(event e: NSEvent) {
        let isFKey = (96...122).contains(Int(e.keyCode)) && Shortcut.keyNames[e.keyCode]?.hasPrefix("F") == true
        let mods = e.modifierFlags.intersection(Shortcut.mask)
        // A panic key must not be typed by accident: it needs a modifier other than Shift alone, or be an F-key.
        guard isFKey || !mods.subtracting(.shift).isEmpty else { return nil }
        self.init(keyCode: e.keyCode, mods: mods, key: e.charactersIgnoringModifiers ?? "")
    }

    // Suggestions, most convenient first. The first free one is the default.
    static let candidates: [Shortcut] = [
        Shortcut(keyCode: 6, mods: [.option, .shift], key: "z"),
        Shortcut(keyCode: 53, mods: .option, key: "\u{1b}"),
        Shortcut(keyCode: 50, mods: .option, key: "`"),
        Shortcut(keyCode: 53, mods: .control, key: "\u{1b}"),
        Shortcut(keyCode: 50, mods: .control, key: "`"),
        Shortcut(keyCode: 49, mods: [.control, .option], key: " "),
        Shortcut(keyCode: 4, mods: [.control, .option, .command], key: "h"),
    ]

    static var saved: Shortcut? {
        get {
            guard let d = defaults.dictionary(forKey: "panicShortcut"), let k = d["keyCode"] as? Int, let m = d["mods"] as? Int,
                  let key = d["key"] as? String else { return nil }
            return Shortcut(keyCode: UInt16(k), mods: NSEvent.ModifierFlags(rawValue: UInt(m)), key: key)
        }
        set {
            guard let s = newValue else { defaults.removeObject(forKey: "panicShortcut"); return }
            defaults.set(["keyCode": Int(s.keyCode), "mods": Int(s.mods.rawValue), "key": s.key], forKey: "panicShortcut")
        }
    }
}

/// The global panic hotkey, through Carbon: works while another app is active and needs no Accessibility permission.
enum PanicHotkey {
    static var ref: EventHotKeyRef?
    static var action: () -> Void = {}
    /// The last registration failed: macOS or another app holds the combination.
    static var failed = false
    static let id = EventHotKeyID(signature: OSType(0x5346_5742), id: 1)   // "SFWB"

    static func installHandler() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in PanicHotkey.action(); return noErr }, 1, &spec, nil, nil)
    }
    @discardableResult
    static func register(_ s: Shortcut) -> Bool {
        unregister()
        failed = RegisterEventHotKey(UInt32(s.keyCode), s.carbonMods, id, GetApplicationEventTarget(), 0, &ref) != noErr
        NotificationCenter.default.post(name: .sfwbPanicPrefs, object: nil)
        return !failed
    }
    static func unregister() {
        if let r = ref { UnregisterEventHotKey(r); ref = nil }
    }

    /// Why a shortcut can't be used, or nil when it's free. Call with the browser's own hotkey unregistered.
    static func conflict(_ s: Shortcut) -> String? {
        // Another app's global hotkey: registering the same combination fails.
        var probe: EventHotKeyRef?
        let probeID = EventHotKeyID(signature: OSType(0x5346_5750), id: 2)
        if RegisterEventHotKey(UInt32(s.keyCode), s.carbonMods, probeID, GetApplicationEventTarget(), 0, &probe) == noErr {
            UnregisterEventHotKey(probe!)
        } else { return "used by another app" }
        // macOS's own shortcuts (Keyboard Shortcuts in System Settings) that are switched on.
        if let hot = UserDefaults(suiteName: "com.apple.symbolichotkeys")?.dictionary(forKey: "AppleSymbolicHotKeys") {
            for case let entry as [String: Any] in hot.values where (entry["enabled"] as? Bool) == true {
                guard let p = (entry["value"] as? [String: Any])?["parameters"] as? [Int], p.count == 3 else { continue }
                let m = NSEvent.ModifierFlags(rawValue: UInt(p[2])).intersection(Shortcut.mask)
                if p[1] == Int(s.keyCode) && m == s.mods { return "used by macOS" }
            }
        }
        // The browser's own menu shortcuts.
        func walk(_ menu: NSMenu?) -> Bool {
            for i in menu?.items ?? [] where i.action != #selector(AppDelegate.togglePanic) {   // the panic item shows this very key
                if !i.keyEquivalent.isEmpty, i.keyEquivalent.lowercased() == s.key,
                   i.keyEquivalentModifierMask.intersection(Shortcut.mask) == s.mods { return true }
                if walk(i.submenu) { return true }
            }
            return false
        }
        return walk(NSApp.mainMenu) ? "used by \(appName)" : nil
    }
}

/// What the panic shortcut does.
enum PanicAction: String { case minimize, cover, quit }
/// What the window shows in place of the page when the action is `cover`.
enum CoverKind: String { case google, site, file }

struct PanicPrefs {
    static var action: PanicAction {
        get { PanicAction(rawValue: defaults.string(forKey: "panicAction") ?? "") ?? .minimize }
        set { defaults.set(newValue.rawValue, forKey: "panicAction") }
    }
    static var coverKind: CoverKind {
        get { CoverKind(rawValue: defaults.string(forKey: "coverKind") ?? "") ?? .google }
        set { defaults.set(newValue.rawValue, forKey: "coverKind") }
    }
    static var coverSite: String {
        get { defaults.string(forKey: "coverSite") ?? "" }
        set { defaults.set(newValue, forKey: "coverSite") }
    }
    /// Keep the cover page loaded in the background so it shows instantly.
    /// Private tabs close when the panic key is pressed, and don't come back.
    static var closesPrivate: Bool {
        get { defaults.bool(forKey: "panicClosesPrivate") }
        set { defaults.set(newValue, forKey: "panicClosesPrivate") }
    }
    static var keepReady: Bool {
        get { defaults.object(forKey: "coverKeepReady") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "coverKeepReady") }
    }
    static var coverFile: String {
        get { defaults.string(forKey: "coverFile") ?? "" }
        set { defaults.set(newValue, forKey: "coverFile") }
    }
    /// The page to show, falling back to Google when the chosen site or file isn't set.
    static var coverTarget: URL {
        switch coverKind {
        case .site: if let u = URL(string: coverSite), u.scheme != nil { return u }
        case .file: if !coverFile.isEmpty, FileManager.default.fileExists(atPath: coverFile) { return URL(fileURLWithPath: coverFile) }
        case .google: break
        }
        return URL(string: "https://www.google.com")!
    }
}

/// The panic settings: shortcut, and what it does. Used on first launch and in the Settings window.
final class PanicSettingsView: NSView, NSTextFieldDelegate {
    let keyPopup = NSPopUpButton()
    var choices: [Shortcut] = []
    let freeNote = NSTextField(labelWithString: "")
    var freeText = ""
    var radios: [PanicAction: NSButton] = [:]
    let coverPopup = NSPopUpButton()
    let siteField = NSTextField()
    let fileLabel = NSTextField(labelWithString: "")
    let chooseFile = NSButton(title: "Choose…", target: nil, action: nil)
    let keepReady = NSButton(checkboxWithTitle: "Keep ready", target: nil, action: nil)
    let closesPrivate = NSButton(checkboxWithTitle: "Close private tabs too (they don't come back)", target: nil, action: nil)
    let disguisePopup = NSPopUpButton()
    let disguiseAlways = NSButton(checkboxWithTitle: "All the time, not only after the panic key", target: nil, action: nil)
    let keepNote = NSTextField(labelWithString: "Opens instantly; may use a few MB more memory.")

    init() {
        super.init(frame: .zero)
        keyPopup.target = self
        keyPopup.action = #selector(keyChanged)
        let record = NSButton(title: "Record…", target: self, action: #selector(recordKey))
        freeNote.font = .systemFont(ofSize: 11)
        freeNote.textColor = .secondaryLabelColor

        let titles: [(PanicAction, String)] = [
            (.minimize, "Pause videos, mute sound and minimize to the Dock"),
            (.cover, "Pause videos, mute sound and show:"),
            (.quit, "Quit \(appName) at once"),
        ]
        for (a, t) in titles {
            let b = NSButton(radioButtonWithTitle: t, target: self, action: #selector(actionChanged(_:)))
            b.tag = ["minimize": 0, "cover": 1, "quit": 2][a.rawValue]!
            radios[a] = b
        }
        coverPopup.addItems(withTitles: ["Google's home page", "A website", "An HTML file"])
        coverPopup.target = self
        coverPopup.action = #selector(coverChanged)
        siteField.placeholderString = "https://example.com"
        siteField.delegate = self
        siteField.target = self
        siteField.action = #selector(siteChanged)
        fileLabel.lineBreakMode = .byTruncatingMiddle
        fileLabel.textColor = .secondaryLabelColor
        fileLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        chooseFile.target = self
        chooseFile.action = #selector(pickFile)
        closesPrivate.target = self
        closesPrivate.action = #selector(closesPrivateChanged)
        keepReady.target = self
        keepReady.action = #selector(keepReadyChanged)
        keepReady.toolTip = "Keeps the chosen website or file loaded in the background, so when you press the panic key it "
            + "appears at once, as if it had been open all along, instead of loading from scratch. "
            + "It may use a few MB more memory."
        keepNote.font = .systemFont(ofSize: 11)
        keepNote.textColor = .secondaryLabelColor
        keepNote.toolTip = keepReady.toolTip
        let restoreNote = NSTextField(wrappingLabelWithString: "With the first two, press the panic key again to bring everything back.")
        restoreNote.font = .systemFont(ofSize: 11)
        restoreNote.textColor = .secondaryLabelColor

        disguisePopup.target = self
        disguisePopup.action = #selector(disguiseChanged)
        disguiseAlways.target = self
        disguiseAlways.action = #selector(disguiseAlwaysChanged)
        let disguiseNote = NSTextField(wrappingLabelWithString: "Changes the Dock icon, the name shown there and the window's title. The menu bar keeps the browser's name.")
        disguiseNote.font = .systemFont(ofSize: 11)
        disguiseNote.textColor = .secondaryLabelColor

        for n in [restoreNote, disguiseNote] { n.preferredMaxLayoutWidth = 360 }   // else their second line isn't in fittingSize

        let keyRow = NSStackView(views: [keyPopup, record])
        let coverRow = NSStackView(views: [coverPopup, siteField, fileLabel, chooseFile])
        let keepRow = NSStackView(views: [keepReady, keepNote])
        let indent = NSStackView(views: [coverRow, keepRow])
        indent.orientation = .vertical
        indent.alignment = .leading
        indent.spacing = 4
        indent.edgeInsets = NSEdgeInsets(top: 0, left: 20, bottom: 0, right: 0)
        let actions = NSStackView(views: [radios[.minimize]!, radios[.cover]!, indent, radios[.quit]!, restoreNote, closesPrivate])
        actions.orientation = .vertical
        actions.alignment = .leading
        actions.spacing = 6
        let grid = NSGridView(views: [[NSTextField(labelWithString: "Panic key:"), keyRow],
                                      [NSGridCell.emptyContentView, freeNote],
                                      [NSTextField(labelWithString: "When pressed:"), actions],
                                      [NSTextField(labelWithString: "Disguise as:"), disguisePopup],
                                      [NSGridCell.emptyContentView, disguiseAlways],
                                      [NSGridCell.emptyContentView, disguiseNote]])
        grid.column(at: 0).xPlacement = .trailing
        grid.column(at: 0).width = PanicSettingsView.labelWidth
        grid.row(at: 2).topPadding = 6
        grid.row(at: 3).topPadding = 6
        grid.rowSpacing = 6
        grid.translatesAutoresizingMaskIntoConstraints = false
        addSubview(grid)
        NSLayoutConstraint.activate([
            grid.leadingAnchor.constraint(equalTo: leadingAnchor), grid.trailingAnchor.constraint(equalTo: trailingAnchor),
            grid.topAnchor.constraint(equalTo: topAnchor), grid.bottomAnchor.constraint(equalTo: bottomAnchor),
            siteField.widthAnchor.constraint(equalToConstant: 200),
            fileLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 200),
            restoreNote.widthAnchor.constraint(equalToConstant: 360),
            disguiseNote.widthAnchor.constraint(equalToConstant: 360),
        ])
        loadShortcuts()
        loadAction()
        loadDisguise()
    }
    required init?(coder: NSCoder) { fatalError() }

    /// The labels' column, the same width in every Settings section so they line up.
    static let labelWidth: CGFloat = 104

    // MARK: shortcut
    func loadShortcuts(select: Shortcut? = nil) {
        PanicHotkey.unregister()   // so the check doesn't count the browser's own hotkey as taken
        let free = Shortcut.candidates.filter { PanicHotkey.conflict($0) == nil }
        if choices.isEmpty { choices = free.isEmpty ? [Shortcut.candidates[0]] : free }
        if let cur = Shortcut.saved, !choices.contains(cur) { choices.insert(cur, at: 0) }
        if let s = select, !choices.contains(s) { choices.insert(s, at: 0) }
        keyPopup.removeAllItems()
        choices.forEach { keyPopup.addItem(withTitle: $0.label) }
        let pick = select ?? Shortcut.saved ?? choices[0]
        keyPopup.selectItem(at: choices.firstIndex(of: pick) ?? 0)
        freeText = "Checked on this Mac: \(free.count) of \(Shortcut.candidates.count) suggestions are free. Record… to use another."
        keyChanged()
    }
    @objc func keyChanged() {
        guard choices.indices.contains(keyPopup.indexOfSelectedItem) else { return }
        let s = choices[keyPopup.indexOfSelectedItem]
        Shortcut.saved = s
        let ok = PanicHotkey.register(s)
        freeNote.stringValue = ok ? freeText : "\(s.label) couldn't be set up as the panic key: another app may be using it. Pick another."
        freeNote.textColor = ok ? Brand.note : .systemRed
    }
    @objc func recordKey() {
        guard let s = PanicSettingsView.record() else { return }
        PanicHotkey.unregister()
        if let why = PanicHotkey.conflict(s) {
            if let cur = Shortcut.saved { PanicHotkey.register(cur) }
            let warn = NSAlert(); warn.messageText = "\(s.label) is \(why)."; warn.informativeText = "Pick another shortcut."
            warn.runModal()
            return
        }
        loadShortcuts(select: s)
    }
    /// Captures the next key combination typed.
    static func record() -> Shortcut? {
        let alert = NSAlert()
        alert.messageText = "Press the new panic key"
        alert.informativeText = "Use at least one of ⌃ ⌥ ⌘, or an F-key. Press Escape to cancel."
        alert.addButton(withTitle: "Cancel")
        var got: Shortcut?
        let monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            if e.keyCode == 53 && e.modifierFlags.intersection(Shortcut.mask).isEmpty { NSApp.abortModal(); return nil }   // plain Escape cancels
            guard let s = Shortcut(event: e) else { NSSound.beep(); return nil }
            got = s
            NSApp.abortModal()
            return nil
        }
        alert.runModal()
        if let monitor { NSEvent.removeMonitor(monitor) }
        return got
    }

    // MARK: action
    func loadDisguise() {
        disguisePopup.removeAllItems()
        for (id, name) in [("", "No disguise")] + Disguise.builtIn + (Disguise.customName.isEmpty ? [] : [("custom", Disguise.customName)]) + [("choose", "Choose a picture…")] {
            let i = NSMenuItem(title: name, action: nil, keyEquivalent: "")
            i.representedObject = id
            if let m = Disguise.image(id)?.copy() as? NSImage { m.size = NSSize(width: 18, height: 18); i.image = m }
            disguisePopup.menu?.addItem(i)
            if id == Disguise.choice { disguisePopup.select(i) }
        }
        disguiseAlways.state = Disguise.always ? .on : .off
        disguiseAlways.isEnabled = !Disguise.choice.isEmpty
        Disguise.apply(panicked: (NSApp.delegate as? AppDelegate)?.panicked == true)
    }
    @objc func disguiseChanged() {
        let id = disguisePopup.selectedItem?.representedObject as? String ?? ""
        if id == "choose" { chooseDisguise() } else { Disguise.choice = id }
        loadDisguise()
    }
    @objc func disguiseAlwaysChanged() { Disguise.always = disguiseAlways.state == .on; loadDisguise() }
    private func chooseDisguise() {
        let p = NSOpenPanel()
        p.allowedContentTypes = [.image]
        p.message = "Choose the picture to show in the Dock. Its file name becomes the app's name there."
        guard p.runModal() == .OK, let u = p.url else { return }
        if Disguise.setCustom(u) { Disguise.choice = "custom" } else { NSSound.beep() }
    }
    @objc func closesPrivateChanged() { PanicPrefs.closesPrivate = closesPrivate.state == .on }
    func loadAction() {
        closesPrivate.state = PanicPrefs.closesPrivate ? .on : .off
        radios.forEach { $0.value.state = $0.key == PanicPrefs.action ? .on : .off }
        coverPopup.selectItem(at: ["google": 0, "site": 1, "file": 2][PanicPrefs.coverKind.rawValue]!)
        siteField.stringValue = PanicPrefs.coverSite
        fileLabel.stringValue = PanicPrefs.coverFile.isEmpty ? "No file chosen" : (PanicPrefs.coverFile as NSString).lastPathComponent
        fileLabel.toolTip = PanicPrefs.coverFile
        let cover = PanicPrefs.action == .cover, kind = PanicPrefs.coverKind
        coverPopup.isEnabled = cover
        siteField.isHidden = kind != .site
        siteField.isEnabled = cover
        fileLabel.isHidden = kind != .file
        chooseFile.isHidden = kind != .file
        chooseFile.isEnabled = cover
        keepReady.state = PanicPrefs.keepReady ? .on : .off
        keepReady.isHidden = kind == .google
        keepNote.isHidden = kind == .google
        keepReady.isEnabled = cover
        NotificationCenter.default.post(name: .sfwbPanicPrefs, object: nil)
    }
    @objc func keepReadyChanged() {
        PanicPrefs.keepReady = keepReady.state == .on
        loadAction()
    }
    @objc func actionChanged(_ sender: NSButton) {
        PanicPrefs.action = [PanicAction.minimize, .cover, .quit][sender.tag]
        loadAction()
    }
    @objc func coverChanged() {
        PanicPrefs.coverKind = [CoverKind.google, .site, .file][coverPopup.indexOfSelectedItem]
        if PanicPrefs.coverKind == .file && PanicPrefs.coverFile.isEmpty { pickFile() }
        loadAction()
        if PanicPrefs.coverKind == .site { window?.makeFirstResponder(siteField) }
    }
    var typedSite: String {
        var s = siteField.stringValue.trimmingCharacters(in: .whitespaces)
        if !s.isEmpty && !s.contains("://") { s = "https://" + s }
        return s
    }
    /// Saved on every keystroke, so closing the window without pressing Return keeps it.
    func controlTextDidChange(_ n: Notification) { PanicPrefs.coverSite = typedSite }
    @objc func siteChanged() {
        PanicPrefs.coverSite = typedSite
        siteField.stringValue = typedSite
        NotificationCenter.default.post(name: .sfwbPanicPrefs, object: nil)
    }
    func controlTextDidEndEditing(_ n: Notification) { siteChanged() }
    @objc func pickFile() {
        let p = NSOpenPanel()
        p.allowedContentTypes = [.html]
        p.message = "Choose the page to show when you press the panic key"
        if p.runModal() == .OK, let u = p.url { PanicPrefs.coverFile = u.path }
        loadAction()
    }

    /// First launch: the same settings in a dialog.
    static func firstLaunch() {
        let (alert, v) = firstLaunchAlert()
        alert.runModal()
        v.siteChanged()
        defaults.set(true, forKey: "panicSetUp")
        (NSApp.delegate as? AppDelegate)?.registerPanic()
    }
    static func firstLaunchAlert() -> (NSAlert, PanicSettingsView) {
        let alert = NSAlert()
        alert.messageText = "Set up your panic key"
        alert.informativeText = "Press it anywhere, even while another app is in front. You can change all of this later in Settings (⌘,)."
        alert.addButton(withTitle: "Done")
        let v = PanicSettingsView()
        v.frame.size = v.fittingSize
        alert.accessoryView = v
        // A website or a file needs one more row than the search page.
        NotificationCenter.default.addObserver(forName: .sfwbPanicPrefs, object: nil, queue: nil) { [weak alert, weak v] _ in
            guard let alert, let v, v.frame.size != v.fittingSize else { return }
            v.frame.size = v.fittingSize
            alert.layout()
        }
        return (alert, v)
    }
}

// MARK: settings

final class SettingsController: NSWindowController, NSWindowDelegate {
    static let shared = SettingsController()
    let minPopup = NSPopUpButton()
    let subsBox = NSButton(checkboxWithTitle: "Keep subtitles* opaque", target: nil, action: nil)
    let shareBox = NSButton(checkboxWithTitle: "Hide from screen sharing and recordings", target: nil, action: nil)
    let soundBox = NSButton(checkboxWithTitle: "Pause when the sound output changes", target: nil, action: nil)
    let panic = PanicSettingsView()
    let adBox = NSButton(checkboxWithTitle: "Block ads, trackers and ad pop-ups", target: nil, action: nil)
    let adStatus = NSTextField(labelWithString: "")
    let adAllowed = NSTextField(wrappingLabelWithString: "")
    let adClear = NSButton(title: "Block Everywhere Again", target: nil, action: nil)
    let dnsPopup = NSPopUpButton()
    let vpnPopup = NSPopUpButton()
    let vpnStatus = NSTextField(wrappingLabelWithString: "")
    let updateBox = NSButton(checkboxWithTitle: "Update by itself when the browser opens", target: nil, action: nil)
    let updateStatus = NSTextField(wrappingLabelWithString: "")
    let updateButton = NSButton(title: "", target: nil, action: nil)

    init() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 300), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        w.title = "\(appName) Settings"
        super.init(window: w)
        for p in stride(from: 10, through: 90, by: 10) { minPopup.addItem(withTitle: "\(p)%"); minPopup.lastItem?.tag = p }
        minPopup.target = self
        minPopup.action = #selector(minChanged)
        let hint = NSTextField(wrappingLabelWithString: "The opacity slider won't go below this, so the window can't be faded out of sight by accident.")
        hint.font = .systemFont(ofSize: 11)
        hint.textColor = .secondaryLabelColor
        subsBox.target = self
        subsBox.action = #selector(subsToggled)
        let subsNote = NSTextField(wrappingLabelWithString: "* " + OpaqueSubtitles.tip)
        subsNote.font = .systemFont(ofSize: 11)
        subsNote.textColor = .secondaryLabelColor
        shareBox.target = self
        shareBox.action = #selector(shareToggled)
        let shareNote = NSTextField(wrappingLabelWithString: "Screen sharing, screenshots and recordings leave out the browser's windows, popovers and panels. "
            + ScreenShare.note)
        shareNote.font = .systemFont(ofSize: 11)
        shareNote.textColor = .secondaryLabelColor
        soundBox.target = self
        soundBox.action = #selector(soundToggled)
        let soundNote = NSTextField(wrappingLabelWithString: "When headphones are unplugged or another speaker takes over, videos and music stop instead of carrying on out loud.")
        soundNote.font = .systemFont(ofSize: 11)
        soundNote.textColor = .secondaryLabelColor
        updateBox.target = self
        updateBox.action = #selector(updateToggled)
        updateButton.target = self
        updateButton.action = #selector(updateNow)
        updateStatus.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        updateStatus.textColor = .secondaryLabelColor
        let opacity = NSGridView(views: [[NSTextField(labelWithString: "Lowest opacity:"), minPopup],
                                         [NSGridCell.emptyContentView, hint],
                                         [NSGridCell.emptyContentView, subsBox],
                                         [NSGridCell.emptyContentView, subsNote],
                                         [NSTextField(labelWithString: "Screen sharing:"), shareBox],
                                         [NSGridCell.emptyContentView, shareNote],
                                         [NSTextField(labelWithString: "Sound:"), soundBox],
                                         [NSGridCell.emptyContentView, soundNote],
                                         [NSTextField(labelWithString: "Plugins:"),
                                          NSButton(title: "Plugins…", target: self, action: #selector(openPlugins))],
                                         [NSTextField(labelWithString: "Bookmarks:"),
                                          NSButton(title: "Bookmark Manager…", target: self, action: #selector(openBookmarks))],
                                         [NSTextField(labelWithString: "Updates:"), updateBox],
                                         [NSGridCell.emptyContentView, updateStatus],
                                         [NSGridCell.emptyContentView, updateButton],
                                         [NSTextField(labelWithString: "Help:"),
                                          NSButton(title: "Report a Problem…", target: self, action: #selector(reportProblem))]])
        opacity.column(at: 0).xPlacement = .trailing
        opacity.column(at: 0).width = PanicSettingsView.labelWidth
        opacity.rowSpacing = 6
        opacity.row(at: 4).topPadding = 6
        opacity.row(at: 6).topPadding = 6
        opacity.row(at: 8).topPadding = 6

        adBox.target = self
        adBox.action = #selector(adToggled)
        let adUpdate = NSButton(title: "Update Lists Now", target: self, action: #selector(adUpdateNow))
        adUpdate.controlSize = .small
        adClear.target = self
        adClear.action = #selector(adClearAllowed)
        adClear.controlSize = .small
        for l in [adStatus, adAllowed] { l.font = .systemFont(ofSize: 11); l.textColor = .secondaryLabelColor }
        let adNote = NSTextField(wrappingLabelWithString: "Ads pay for many of the sites you visit. On sites you want to support, "
            + "click the shield in the toolbar and switch the site off to allow its ads; switch it on again to block them. "
            + "Uses the public EasyList, EasyPrivacy and AdGuard Turkish filter lists, refreshed every few days.")
        adNote.font = .systemFont(ofSize: 11)
        adNote.textColor = .secondaryLabelColor
        let adStack = NSStackView(views: [adBox, NSStackView(views: [adStatus, adUpdate]), adNote, adAllowed, adClear])
        adStack.orientation = .vertical
        adStack.alignment = .leading
        adStack.spacing = 6
        dnsPopup.addItems(withTitles: DNSChoice.all.map(\.name))
        dnsPopup.target = self
        dnsPopup.action = #selector(dnsChanged)
        let dnsNote = NSTextField(wrappingLabelWithString: "The browser looks up sites through this service over an encrypted connection "
            + "(DNS over HTTPS) instead of your network's DNS. This gets past DNS-based site blocks, and the ad-blocking services "
            + "stop ads before any connection is made. Only this browser is affected. Needs macOS 14 or later.")
        dnsNote.font = .systemFont(ofSize: 11)
        dnsNote.textColor = .secondaryLabelColor
        let dnsGrid = NSGridView(views: [[NSTextField(labelWithString: "Secure DNS:"), dnsPopup], [NSGridCell.emptyContentView, dnsNote]])
        dnsGrid.column(at: 0).xPlacement = .trailing
        dnsGrid.column(at: 0).width = PanicSettingsView.labelWidth
        dnsGrid.rowSpacing = 6
        vpnPopup.addItems(withTitles: VPNMode.allCases.map(\.title))
        vpnPopup.target = self
        vpnPopup.action = #selector(vpnChanged)
        vpnStatus.font = .systemFont(ofSize: 11)
        vpnStatus.textColor = .secondaryLabelColor
        let vpnNote = NSTextField(wrappingLabelWithString: "Only this browser's traffic goes through the VPN; other apps are not affected. "
            + "Sites see a Cloudflare (or Tor) address instead of yours, and your network can't see which sites you visit.")
        vpnNote.font = .systemFont(ofSize: 11)
        vpnNote.textColor = .secondaryLabelColor
        dnsGrid.insertRow(at: 0, with: [NSTextField(labelWithString: "VPN:"), vpnPopup])
        dnsGrid.insertRow(at: 1, with: [NSGridCell.emptyContentView, vpnStatus])
        dnsGrid.insertRow(at: 2, with: [NSGridCell.emptyContentView, vpnNote])
        dnsGrid.row(at: 3).topPadding = 8
        vpnNote.widthAnchor.constraint(equalToConstant: 470).isActive = true
        vpnStatus.widthAnchor.constraint(equalToConstant: 470).isActive = true
        adStack.addArrangedSubview(dnsGrid)
        adStack.setCustomSpacing(14, after: adClear)
        func section(_ title: String, _ views: [NSView]) -> GlassPanel {
            let s = NSStackView(views: [Brand.heading(title)] + views)
            s.orientation = .vertical
            s.alignment = .leading
            s.spacing = 6
            return GlassPanel(s, inset: 12)
        }
        let head = NSStackView(views: [Brand.heading("Settings", size: 26, color: .labelColor), NSView(), Brand.mascotView(height: 46, facingLeft: true)])
        head.alignment = .bottom
        let panels = [section("General", [opacity]), section("Privacy", [adStack]), section("Panic key", [panic])]
        let stack = NSStackView(views: [head] + panels)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.setCustomSpacing(4, after: head)
        stack.edgeInsets = NSEdgeInsets(top: 28, left: 20, bottom: 14, right: 20)
        stack.translatesAutoresizingMaskIntoConstraints = false
        // Scrolls when the screen is shorter than the window (a 13-inch laptop): the panic settings at the bottom stay reachable.
        let root = Brand.dress(w)
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.translatesAutoresizingMaskIntoConstraints = false
        let doc = FlippedView()
        doc.translatesAutoresizingMaskIntoConstraints = false
        doc.addSubview(stack)
        scroll.documentView = doc
        root.addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: root.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: root.topAnchor), scroll.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            doc.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor), doc.trailingAnchor.constraint(equalTo: scroll.contentView.trailingAnchor),
            doc.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
            stack.leadingAnchor.constraint(equalTo: doc.leadingAnchor), stack.trailingAnchor.constraint(equalTo: doc.trailingAnchor),
            stack.topAnchor.constraint(equalTo: doc.topAnchor), stack.bottomAnchor.constraint(equalTo: doc.bottomAnchor),
            hint.widthAnchor.constraint(equalToConstant: 300),
            subsNote.widthAnchor.constraint(equalToConstant: 420),
            shareNote.widthAnchor.constraint(equalToConstant: 420),
            soundNote.widthAnchor.constraint(equalToConstant: 420),
            updateStatus.widthAnchor.constraint(equalToConstant: 420),
            head.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -40),
            adNote.widthAnchor.constraint(equalToConstant: 500),
            dnsNote.widthAnchor.constraint(equalToConstant: 470),
            adAllowed.widthAnchor.constraint(equalToConstant: 500),
        ] + panels.map { $0.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -40) })
        Brand.deepenNotes(in: root)
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: .sfwbMinOpacity, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: .sfwbAdBlock, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: .sfwbVPN, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: .sfwbScreenShare, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: .sfwbUpdate, object: nil)
        refresh()
        // Full height when it fits, else the screen's height; resizable up to the full height.
        let full = stack.fittingSize
        let room = (NSScreen.main?.visibleFrame.height ?? full.height) - 40
        w.contentMinSize = NSSize(width: full.width, height: min(full.height, 300))
        w.contentMaxSize = full
        w.setContentSize(NSSize(width: full.width, height: min(full.height, room)))
        w.center()
    }
    required init?(coder: NSCoder) { fatalError() }
    @objc func refresh() {
        minPopup.selectItem(withTag: Int((minOpacity * 100).rounded()))
        subsBox.state = OpaqueSubtitles.enabled ? .on : .off
        shareBox.state = ScreenShare.hidden ? .on : .off
        soundBox.state = SoundOutput.pauses ? .on : .off
        updateBox.state = Updates.automatic ? .on : .off
        updateStatus.stringValue = Updates.shared.status
        updateButton.title = Updates.waiting == nil ? "Check Now" : "Restart and Update"
        adBox.state = AdBlock.enabled ? .on : .off
        dnsPopup.selectItem(at: DNSChoice.all.firstIndex { $0.id == DNSChoice.current.id } ?? 0)
        vpnPopup.selectItem(at: VPNMode.allCases.firstIndex(of: VPN.shared.mode) ?? 0)
        vpnStatus.stringValue = VPN.shared.status
        // Below macOS 14 the browser can't route its pages: neither choice can be used.
        vpnPopup.isEnabled = NetworkRoute.supported
        dnsPopup.isEnabled = NetworkRoute.supported
        if !NetworkRoute.supported { vpnStatus.stringValue = NetworkRoute.needs }
        let when = AdBlock.lastUpdate.map { RelativeDateTimeFormatter().localizedString(for: $0, relativeTo: Date()) }
        adStatus.stringValue = "\(AdBlock.status)\(AdBlock.updating ? "" : when.map { ", updated \($0)" } ?? "")"
        let allowed = AdBlock.allowed.sorted()
        adAllowed.stringValue = allowed.isEmpty ? "" : "Ads allowed on: " + allowed.joined(separator: ", ")
        adAllowed.isHidden = allowed.isEmpty
        adClear.isHidden = allowed.isEmpty
    }
    @objc func vpnChanged() { VPN.shared.mode = VPNMode.allCases[vpnPopup.indexOfSelectedItem] }
    @objc func dnsChanged() { DNSChoice.current = DNSChoice.all[dnsPopup.indexOfSelectedItem] }
    @objc func adToggled() { AdBlock.enabled = adBox.state == .on }
    @objc func adUpdateNow() { AdBlock.update() }
    @objc func adClearAllowed() { AdBlock.allowed = [] }
    @objc func updateToggled() { Updates.automatic = updateBox.state == .on }
    @objc func updateNow() { if Updates.waiting == nil { Updates.shared.check() } else { Updates.shared.restart() } }
    @objc func openBookmarks() { BookmarkManager.show() }
    @objc func reportProblem() { (NSApp.delegate as? AppDelegate)?.reportProblem(nil) }
    @objc func minChanged() { minOpacity = Double(minPopup.selectedTag()) / 100 }
    @objc func subsToggled() { OpaqueSubtitles.enabled = subsBox.state == .on }
    @objc func shareToggled() { ScreenShare.hidden = shareBox.state == .on }
    @objc func soundToggled() { SoundOutput.pauses = soundBox.state == .on }
    @objc func openPlugins() { (NSApp.delegate as? AppDelegate)?.showPlugins(nil) }
    func windowWillClose(_ n: Notification) { panic.siteChanged() }
    override func showWindow(_ sender: Any?) {
        window?.delegate = self
        panic.loadShortcuts()
        panic.loadAction()
        super.showWindow(sender)
    }
}

// MARK: tab strip

final class TabView: NSView {
    let label = NSTextField(labelWithString: "")
    let close: NSButton
    var onSelect: () -> Void = {}
    var selected = false {
        didSet { guard selected != oldValue else { return }; needsDisplay = true; setAccessibilityValue(selected ? 1 : 0); setAccessibilitySelected(selected) }
    }
    var title: String {
        get { label.stringValue }
        set {
            guard newValue != label.stringValue else { return }
            label.stringValue = newValue
            setAccessibilityLabel(newValue)
            close.setAccessibilityLabel("Close \(newValue)")
        }
    }
    private var closeAction: () -> Void = {}
    /// A private tab's button: tinted, and called so by VoiceOver.
    var secret = false { didSet { needsDisplay = true; toolTip = secret ? "Private tab" : nil; setAccessibilityRoleDescription(secret ? "private tab" : "tab") } }

    init(title: String, onClose: @escaping () -> Void) {
        let x = NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close \(title)")!
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 8, weight: .semibold))!
        close = NSButton(image: x, target: nil, action: nil)
        super.init(frame: .zero)
        // To VoiceOver a tab: a tab you can press, named by its title, selected or not.
        setAccessibilityElement(true)
        setAccessibilityRole(.radioButton)
        setAccessibilityRoleDescription("tab")
        close.toolTip = "Close tab"
        label.font = .systemFont(ofSize: 11)
        label.lineBreakMode = .byTruncatingTail
        label.cell?.truncatesLastVisibleLine = true
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        close.isBordered = false
        close.imageScaling = .scaleProportionallyDown
        close.setButtonType(.momentaryChange)
        closeAction = onClose
        close.target = self
        close.action = #selector(doClose)
        for v in [label, close] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            // A 20 pt target around the small cross.
            close.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 1),
            close.centerYAnchor.constraint(equalTo: centerYAnchor),
            close.widthAnchor.constraint(equalToConstant: 20), close.heightAnchor.constraint(equalToConstant: 20),
            label.leadingAnchor.constraint(equalTo: close.trailingAnchor, constant: 0),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
            heightAnchor.constraint(equalToConstant: 22),
        ])
        self.title = title
        let w = widthAnchor.constraint(equalToConstant: 170); w.priority = .defaultLow; w.isActive = true
        widthAnchor.constraint(lessThanOrEqualToConstant: 200).isActive = true
        widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    }
    required init?(coder: NSCoder) { fatalError() }
    @objc private func doClose() { closeAction() }
    override func accessibilityPerformPress() -> Bool { onSelect(); return true }
    override func mouseDown(with e: NSEvent) { onSelect() }
    override func otherMouseUp(with e: NSEvent) { if e.buttonNumber == 2 { closeAction() } }   // middle click closes
    override func draw(_ r: NSRect) {
        let p = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 6, yRadius: 6)
        NSColor.labelColor.withAlphaComponent(selected ? 0.18 : 0.06).setFill()
        p.fill()
        if secret { NSColor.systemPurple.withAlphaComponent(selected ? 0.55 : 0.3).setFill(); p.fill() }
    }
}

// MARK: window

extension WKWebView {
    /// A private tab: nothing it does is kept (see NetworkRoute.privateStore).
    var isPrivate: Bool { !configuration.websiteDataStore.isPersistent }
    /// Sites give this tab their version for phones.
    var isMobile: Bool { get { customUserAgent == phoneUA } set { customUserAgent = newValue ? phoneUA : safariUA } }
}

final class BrowserController: NSWindowController, WKNavigationDelegate, WKUIDelegate, NSSearchFieldDelegate, NSWindowDelegate, NSPopoverDelegate,
                               NSMenuItemValidation {
    var tabs: [WKWebView] = []
    var current = 0
    var web: WKWebView { tabs[current] }
    var observers: [ObjectIdentifier: [NSKeyValueObservation]] = [:]
    lazy var subtitles = SubtitleOverlay(owner: self)
    /// Each tab's button in the tab strip, kept so a new title changes only its label.
    var tabViews: [ObjectIdentifier: TabView] = [:]
    /// Pages asked for while the VPN is connecting: they load once it's up, never without it.
    var heldLoads: [ObjectIdentifier: URL] = [:]
    /// Tabs whose page stopped (its process ended), and when each was last reloaded for it.
    var stopped: Set<ObjectIdentifier> = []
    var revivals: [ObjectIdentifier: [Date]] = [:]

    let stage = NSView()
    let bar = DragView()
    let tabRow = NSStackView()
    let urlField = AddressField()
    lazy var bookmarkBar = BookmarkBar { [weak self] u, newTab in self?.open(u, newTab: newTab) }
    var star: NSButton!
    var bookmarkPopover: NSPopover?
    var bookmarkFromStar = false
    /// The window's own opacity; under the pointer it can have another one (HoverOpacity).
    var baseOpacity = 1.0
    var pointerOver = false
    /// Which of the two the opacity panel shows while it's open, wherever the pointer is.
    var previewHover: Bool?
    var fadeTimer: Timer?
    var pinned = defaults.bool(forKey: "onTop")
    /// Clicks go through to the app behind. Never on at launch.
    private(set) var clickThrough = false
    lazy var throughButton = ThroughButton(target: self, action: #selector(toggleOpacity(_:)))
    lazy var opacityPanel = OpacityPanel(owner: self)
    let popover = NSPopover()
    lazy var shieldPopover: NSPopover = {
        let p = NSPopover()
        p.behavior = .transient
        p.animates = true
        p.delegate = self
        p.contentViewController = ShieldPanel(url: { [weak self] in self?.web.url }, toggleSite: { [weak self] in self?.toggleSiteAdBlock() })
        return p
    }()
    var pinButton: NSButton!
    var opacityButton: NSButton!
    var mobileButton: NSButton!
    var wideWidth: CGFloat?   // the window's width before Mobile Site made it a phone's
    var shieldButton: NSButton!
    let pluginBar = PluginBar()
    let findBar = DragView()
    let findField = NSSearchField()
    let findStatus = NSTextField(labelWithString: "")
    var hideTimer: Timer?
    var hoverTimer: Timer?
    var clickMonitor: Any?
    var barHeight: CGFloat { BookmarkBar.shown ? 89 : 62 }
    var barHeightConstraint: NSLayoutConstraint!
    let revealZone: CGFloat = 6

    init(urls: [URL], selected: Int = 0, mobile: Set<Int> = []) {
        let w = BrowserWindow(contentRect: NSRect(x: 0, y: 0, width: 960, height: 620),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { w.standardWindowButton(b)?.isHidden = true }
        w.isMovableByWindowBackground = true
        w.isOpaque = false
        w.backgroundColor = .clear
        w.acceptsMouseMovedEvents = true
        w.minSize = NSSize(width: 220, height: 140)
        w.collectionBehavior = [.fullScreenPrimary, .managed]
        super.init(window: w)
        w.delegate = self

        let root = NSView()
        w.contentView = root
        pin(stage, in: root)
        buildBar(in: root)
        buildFindBar(in: root)
        // A double-click on an empty part of the top bar does what it does on a title bar.
        clickMonitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] e in
            guard let self, e.clickCount == 2, e.window === self.window, let root = self.window?.contentView,
                  let v = root.hitTest(root.superview?.convert(e.locationInWindow, from: nil) ?? e.locationInWindow),
                  v.isDescendant(of: self.bar), !(v is NSControl), !(v is TabView), !(v.superview is TabView) else { return e }
            self.titleBarDoubleClick()
            return nil
        }

        setOpacity(defaults.object(forKey: "opacity") as? Double ?? 1)
        applyLevel()
        updatePin()
        NotificationCenter.default.addObserver(self, selector: #selector(refreshDownloads), name: .sfwbDownloads, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(applyMinOpacity), name: .sfwbMinOpacity, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(prepareCover), name: .sfwbPanicPrefs, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(adBlockChanged), name: .sfwbAdBlock, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(vpnChanged), name: .sfwbVPN, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(applyBookmarksBar), name: .sfwbBookmarksBar, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(updateStar), name: .sfwbBookmarks, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(updateSubtitles), name: .sfwbSubtitles, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(routeChanged), name: .sfwbRoute, object: nil)
        if !w.setFrameUsingName("SFWBMain") { w.center() }
        w.setFrameAutosaveName("SFWBMain")

        for (i, u) in (urls.isEmpty ? [nil] : urls.map { Optional($0) }).enumerated() { addTab(u, select: false, mobile: mobile.contains(i)) }
        select(min(max(0, selected), tabs.count - 1))
        prepareCover()
    }
    required init?(coder: NSCoder) { fatalError() }

    func pin(_ v: NSView, in root: NSView) {
        v.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(v)
        NSLayoutConstraint.activate([
            v.leadingAnchor.constraint(equalTo: root.leadingAnchor), v.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            v.topAnchor.constraint(equalTo: root.topAnchor), v.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        ])
    }

    // MARK: tabs
    /// A tab's web view. `opened`: the configuration WebKit passes for a window a page opens; it already carries the
    /// opener's scripts and handlers, and keeps window.opener and any POST body.
    func makeWebView(_ opened: WKWebViewConfiguration? = nil, secret: Bool = false, mobile: Bool = false) -> WKWebView {
        let v = WKWebView(frame: .zero, configuration: opened ?? newConfiguration(secret: secret))
        v.isMobile = mobile
        v.allowsBackForwardNavigationGestures = true
        v.allowsMagnification = true
        v.navigationDelegate = self
        v.uiDelegate = self
        VideoDownloader.shared.attach(v)
        VideoPlus.shared.attach(v)
        observers[ObjectIdentifier(v)] = [
            v.observe(\.title) { [weak self, weak v] _, _ in if let v { self?.titleChanged(v) } },
            v.observe(\.url) { [weak self, weak v] _, _ in if v === self?.web { self?.showURL() } },
        ]
        return v
    }
    func newConfiguration(secret: Bool = false) -> WKWebViewConfiguration {
        let cfg = WKWebViewConfiguration()
        if secret { cfg.websiteDataStore = NetworkRoute.openPrivateStore() }
        cfg.preferences.isElementFullscreenEnabled = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.userContentController.add(Downloads.shared, name: "sfwb")
        cfg.userContentController.add(Plugins.shared, name: "sfwbPlugins")
        cfg.setURLSchemeHandler(InternalPages.shared, forURLScheme: "sfwb")
        LoginAutofill.install(in: cfg.userContentController)
        AdBlock.apply(to: cfg.userContentController, url: nil)
        WebRTCGuard.apply(to: cfg.userContentController)
        if let js = fillJS { cfg.userContentController.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: false)) }
        SubtitleOverlay.install(in: cfg.userContentController, handler: subtitles)
        return cfg
    }

    @discardableResult
    func addTab(_ url: URL?, select sel: Bool = true, at index: Int? = nil, configuration: WKWebViewConfiguration? = nil, secret: Bool = false,
                mobile: Bool = false) -> WKWebView {
        let v = makeWebView(configuration, secret: secret, mobile: mobile)
        let i = index ?? tabs.count
        tabs.insert(v, at: i)
        if i <= current && tabs.count > 1 && !sel { current += 1 }
        if let url { load(url, in: v) }
        if sel { select(i) } else { tabsChanged() }
        return v
    }

    func select(_ i: Int) {
        guard tabs.indices.contains(i) else { return }
        stage.subviews.forEach { $0.removeFromSuperview() }
        current = i
        pin(web, in: stage)
        showURL()
        tabsChanged()
        subtitles.update()
        revive(web)
        if web.url == nil && heldLoads[ObjectIdentifier(web)] == nil { focusAddress() } else { window?.makeFirstResponder(web) }
    }

    /// Loads an address in a tab; while the VPN is connecting, holds it until the VPN is up.
    func load(_ url: URL, in v: WKWebView) {
        if NetworkRoute.holds(url) {
            heldLoads[ObjectIdentifier(v)] = url
            if v === web { showURL() }
            titleChanged(v)
        } else {
            heldLoads[ObjectIdentifier(v)] = nil
            v.load(URLRequest(url: url))
        }
    }
    @objc func routeChanged() {
        guard !NetworkRoute.held, !heldLoads.isEmpty else { return }
        let waiting = heldLoads
        heldLoads = [:]
        for v in tabs { if let u = waiting[ObjectIdentifier(v)] { v.load(URLRequest(url: u)) } }
    }

    func closeTab(_ i: Int) {
        guard tabs.indices.contains(i) else { return }
        let v = tabs[i], id = ObjectIdentifier(v)
        if !v.isPrivate, let u = heldLoads[id] ?? v.url, u.scheme == "http" || u.scheme == "https" { (NSApp.delegate as? AppDelegate)?.closedTabs.append(u) }
        v.stopLoading()
        v.pauseAllMediaPlayback(completionHandler: nil)
        VideoPlus.shared.closed(v)
        observers[id] = nil
        tabViews[id] = nil
        heldLoads[id] = nil
        stopped.remove(id)
        revivals[id] = nil
        tabs.remove(at: i)
        v.removeFromSuperview()
        if v.isPrivate { (NSApp.delegate as? AppDelegate)?.privateTabClosed() }
        if tabs.isEmpty { window?.close(); return }
        if i < current { current -= 1 } else if i == current { current = min(i, tabs.count - 1) }
        select(current)
    }

    /// Closes the private tabs; a window with no others keeps an empty tab.
    func closePrivateTabs() {
        let mine = tabs.filter(\.isPrivate)
        guard !mine.isEmpty else { return }
        if mine.count == tabs.count { addTab(nil, select: false) }
        for v in mine { if let i = tabs.firstIndex(of: v) { closeTab(i) } }
    }

    func tabTitle(_ v: WKWebView) -> String {
        (v.title?.isEmpty == false ? v.title! : (v.url ?? heldLoads[ObjectIdentifier(v)])?.host) ?? (v.isPrivate ? "Private Tab" : "New Tab")
    }
    /// A page's title changed: only its tab's label changes.
    func titleChanged(_ v: WKWebView) { tabViews[ObjectIdentifier(v)]?.title = tabTitle(v) }
    lazy var newTabButton = button("plus", "New tab (⌘T)", #selector(newTab))
    lazy var tabSpacer: NSView = { let v = NSView(); v.setContentHuggingPriority(.init(1), for: .horizontal); return v }()

    /// Tabs added, closed, moved or selected: the strip keeps each tab's button and rearranges them only when the order changed.
    func tabsChanged() {
        let views = tabs.map { v in
            tabViews[ObjectIdentifier(v)] ?? {
                let t = TabView(title: tabTitle(v)) { [weak self, weak v] in
                    if let self, let v, let idx = self.tabs.firstIndex(of: v) { self.closeTab(idx) }
                }
                t.onSelect = { [weak self, weak v] in
                    if let self, let v, let idx = self.tabs.firstIndex(of: v) { self.select(idx) }
                }
                t.menu = tabBarMenu
                t.secret = v.isPrivate
                tabViews[ObjectIdentifier(v)] = t
                return t
            }()
        }
        let row: [NSView] = views + [newTabButton, tabSpacer]
        if tabRow.arrangedSubviews != row {
            tabRow.arrangedSubviews.forEach { $0.removeFromSuperview() }
            row.forEach(tabRow.addArrangedSubview)
        }
        for (i, t) in views.enumerated() { t.selected = i == current; t.title = tabTitle(tabs[i]) }
        window?.title = Disguise.title   // never the page's title: the Dock, Mission Control and the Window menu show it
        (NSApp.delegate as? AppDelegate)?.saveSession()
    }

    /// The tabs worth restoring (web pages), and which of them is selected.
    var sessionTabs: (urls: [String], selected: Int?, mobile: [Int]) {
        let kept = tabs.enumerated().filter { !$1.isPrivate }.compactMap { i, v in (heldLoads[ObjectIdentifier(v)] ?? v.url).map { (i, $0.absoluteString) } }
            .filter { $0.1.hasPrefix("http") && $0.1.count <= History.maxURL }
        return (kept.map(\.1), kept.firstIndex { $0.0 == current }, kept.indices.filter { tabs[kept[$0].0].isMobile })
    }

    lazy var tabBarMenu: NSMenu = {
        let m = NSMenu()
        for (title, sel) in [("New Tab", #selector(newTab)), ("New Private Tab", #selector(newPrivateTab)), ("Reopen Closed Tab", #selector(reopenClosedTab)), ("", nil),
                             ("History", #selector(showHistory)), ("Bookmark Manager", #selector(showBookmarks)),
                             ("Show Bookmarks Bar", #selector(toggleBookmarksBar)), ("Downloads", #selector(showDownloads)), ("Plugins", #selector(showPlugins)),
                             ("Find on Page", #selector(showFind)), ("Mobile Site", #selector(toggleMobile)), ("", nil),
                             ("Settings…", #selector(openSettings)), ("Report a Problem…", #selector(reportProblem))] as [(String, Selector?)] {
            guard let sel else { m.addItem(.separator()); continue }
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: ""); i.target = self; m.addItem(i)
        }
        return m
    }()

    @objc func openSettings() { SettingsController.shared.showWindow(nil); NSApp.activate(ignoringOtherApps: true) }
    @objc func reportProblem() { ReportController.show(page: web.isPrivate ? nil : web.url) }
    @objc func newTab() { addTab(nil, at: current + 1) }
    @objc func newPrivateTab() { addTab(nil, at: current + 1, secret: true) }
    @objc func closeCurrentTab() { closeTab(current) }
    @objc func nextTab() { select((current + 1) % tabs.count) }
    @objc func previousTab() { select((current - 1 + tabs.count) % tabs.count) }
    @objc func selectTabNumber(_ sender: NSMenuItem) { select(sender.tag == 9 ? tabs.count - 1 : sender.tag - 1) }
    @objc func reopenClosedTab() {
        guard let u = (NSApp.delegate as? AppDelegate)?.closedTabs.popLast() else { return }
        addTab(u, at: current + 1)
    }
    func showPage(_ url: URL, html: String) {
        if let i = tabs.firstIndex(where: { $0.url == url }) { select(i); tabs[i].loadHTMLString(html, baseURL: url); return }
        let v = addTab(nil, at: current + 1)
        v.loadHTMLString(html, baseURL: url)
        window?.makeFirstResponder(v)
    }
    @objc func showHistory() { showPage(historyURL, html: History.shared.html()) }
    @objc func showBookmarks() { BookmarkManager.opener = { [weak self] u, t in self?.open(u, newTab: t) }; BookmarkManager.show() }
    func open(_ u: URL, newTab: Bool) {
        if newTab { addTab(u, select: false, at: current + 1, secret: web.isPrivate) } else { load(u, in: web); window?.makeFirstResponder(web) }
    }
    @objc func toggleBookmarksBar() { BookmarkBar.shown.toggle() }
    @objc func applyBookmarksBar() {
        bookmarkBar.isHidden = !BookmarkBar.shown
        barHeightConstraint.constant = barHeight
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(toggleMobile) { item.state = web.isMobile ? .on : .off }
        if item.action == #selector(toggleClickThrough) { item.state = clickThrough ? .on : .off }
        if item.action == #selector(toggleBookmarksBar) { item.title = BookmarkBar.shown ? "Hide Bookmarks Bar" : "Show Bookmarks Bar" }
        return true
    }
    /// ⌘D and the star: bookmarks the page on the bar at once, then opens the editor growing out of the star.
    @objc func bookmarkPage() {
        guard let u = web.url, u.scheme == "http" || u.scheme == "https" else { NSSound.beep(); return }
        if bookmarkPopover?.isShown == true { bookmarkPopover?.performClose(nil); return }
        if Date().timeIntervalSince(bookmarkClosedAt) < 0.3 { return }
        let existing = Bookmarks.shared.find(url: u.absoluteString)
        let n = existing ?? Bookmarks.shared.add(title: web.title ?? "", url: u.absoluteString)
        Favicons.capture(web)
        showBar()
        star.isHidden = false
        editBookmark(n, from: star, isNew: existing == nil)
    }
    func editBookmark(_ n: BookmarkNode, from v: NSView, isNew: Bool = false) {
        let e = BookmarkEditor(n, isNew: isNew, showsURL: v !== star)
        let p = NSPopover()
        p.behavior = .transient
        p.animates = true
        p.delegate = self
        p.contentViewController = e
        e.close = { [weak p] in p?.performClose(nil) }
        bookmarkPopover = p
        bookmarkFromStar = v === star
        if bookmarkFromStar { morphStar(out: true) }
        p.show(relativeTo: v.bounds, of: v, preferredEdge: .maxY)
    }
    /// The star swells and fades as the popover grows out of it, and pops back when it closes.
    func morphStar(out: Bool) {
        star.wantsLayer = true
        guard let l = star.layer else { return }
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { l.opacity = out ? 0 : 1; return }   // Reduce Motion: no swell
        let c = CGPoint(x: star.bounds.midX, y: star.bounds.midY)
        func scale(_ k: CGFloat) -> NSValue {
            NSValue(caTransform3D: CATransform3DConcat(CATransform3DConcat(CATransform3DMakeTranslation(-c.x, -c.y, 0), CATransform3DMakeScale(k, k, 1)),
                                                       CATransform3DMakeTranslation(c.x, c.y, 0)))
        }
        let grow = CABasicAnimation(keyPath: "transform")
        grow.fromValue = scale(out ? 1 : 0.4); grow.toValue = scale(out ? 1.6 : 1)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = out ? 1 : 0; fade.toValue = out ? 0 : 1
        let g = CAAnimationGroup()
        g.animations = [grow, fade]
        g.duration = out ? 0.18 : 0.25
        g.timingFunction = CAMediaTimingFunction(name: out ? .easeIn : .easeOut)
        l.opacity = out ? 0 : 1
        l.add(g, forKey: "morph")
    }
    @objc func updateStar() {
        guard star != nil, !tabs.isEmpty else { return }
        let u = web.url, on = u.map { Bookmarks.shared.find(url: $0.absoluteString) != nil } ?? false
        star.image = NSImage(systemSymbolName: on ? "star.fill" : "star", accessibilityDescription: on ? "Edit bookmark" : "Bookmark this page")
        star.contentTintColor = on ? .controlAccentColor : .secondaryLabelColor
        star.toolTip = on ? "Edit bookmark (⌘D)" : "Bookmark this page (⌘D)"
        star.isHidden = !(u?.scheme == "http" || u?.scheme == "https")
    }
    /// What a double-click on a title bar does, chosen in System Settings › Desktop & Dock. Zooming again restores the frame.
    var unzoomedFrame: NSRect?
    func titleBarDoubleClick() {
        guard let w = window, let screen = w.screen, !w.styleMask.contains(.fullScreen) else { return }
        let pref = defaults.string(forKey: "AppleActionOnDoubleClick") ?? (defaults.bool(forKey: "AppleMiniaturizeOnDoubleClick") ? "Minimize" : "Maximize")
        switch pref {
        case "Minimize": w.miniaturize(nil)
        case "None": break
        default:
            if let old = unzoomedFrame, w.frame == screen.visibleFrame { unzoomedFrame = nil; w.setFrame(old, display: true, animate: true) }
            else { unzoomedFrame = w.frame; w.setFrame(screen.visibleFrame, display: true, animate: true) }
        }
    }
    @objc func showDownloads() { showPage(downloadsURL, html: Downloads.shared.html()) }
    @objc func showPlugins() { showPage(pluginsURL, html: Plugins.shared.html()) }
    @objc func refreshDownloads() {
        guard let rows = try? String(data: JSONEncoder().encode(Downloads.shared.rows()), encoding: .utf8) else { return }
        for v in tabs where v.url == downloadsURL {
            v.evaluateJavaScript("document.getElementById('list').innerHTML = \(rows)")
        }
    }

    // MARK: toolbar
    func button(_ symbol: String, _ tip: String, _ action: Selector) -> NSButton {
        let b = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: tip)!, target: self, action: action)
        b.isBordered = false
        b.toolTip = tip
        b.translatesAutoresizingMaskIntoConstraints = false
        b.widthAnchor.constraint(equalToConstant: 22).isActive = true
        return b
    }

    func buildBar(in root: NSView) {
        bar.material = .hudWindow
        bar.blendingMode = .withinWindow
        bar.state = .active
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.alphaValue = 0
        bar.isHidden = true
        root.addSubview(bar)
        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            bar.topAnchor.constraint(equalTo: root.topAnchor),
        ])
        barHeightConstraint = bar.heightAnchor.constraint(equalToConstant: barHeight)
        barHeightConstraint.isActive = true

        tabRow.spacing = 4
        tabRow.menu = tabBarMenu
        tabRow.setAccessibilityElement(true)
        tabRow.setAccessibilityRole(.tabGroup)
        tabRow.setAccessibilityLabel("Tabs")
        tabRow.translatesAutoresizingMaskIntoConstraints = false

        urlField.placeholderString = "Search or enter address"
        urlField.bezelStyle = .roundedBezel
        urlField.font = .systemFont(ofSize: 12)
        urlField.delegate = self
        urlField.target = self
        urlField.action = #selector(go)
        urlField.translatesAutoresizingMaskIntoConstraints = false
        star = NSButton(image: NSImage(systemSymbolName: "star", accessibilityDescription: "Bookmark this page")!, target: self, action: #selector(bookmarkPage))
        star.isBordered = false
        star.imageScaling = .scaleProportionallyDown
        star.translatesAutoresizingMaskIntoConstraints = false
        urlField.addSubview(star)
        NSLayoutConstraint.activate([star.trailingAnchor.constraint(equalTo: urlField.trailingAnchor, constant: -5),
                                     star.centerYAnchor.constraint(equalTo: urlField.centerYAnchor),
                                     star.widthAnchor.constraint(equalToConstant: 16), star.heightAnchor.constraint(equalToConstant: 16)])
        bookmarkBar.edit = { [weak self] n, v in self?.editBookmark(n, from: v) }
        bookmarkBar.translatesAutoresizingMaskIntoConstraints = false

        pinButton = button("pin", "Keep on top", #selector(togglePin))
        shieldButton = button("shield.lefthalf.filled", "Ad blocker, VPN and DNS", #selector(toggleShield(_:)))
        mobileButton = button("iphone", "", #selector(toggleMobile))
        opacityButton = button("circle.lefthalf.filled", "Opacity and letting clicks through", #selector(toggleOpacity(_:)))
        let tools = NSStackView(views: [button("xmark", "Close window", #selector(closeWindow)),
                                        button("chevron.left", "Back", #selector(back)),
                                        button("chevron.right", "Forward", #selector(forward)),
                                        button("arrow.clockwise", "Reload", #selector(reload)),
                                        urlField,
                                        button("arrow.up.left.and.arrow.down.right", "Fill window with video (⇧⌘F)", #selector(toggleFill)),
                                        mobileButton,
                                        shieldButton,
                                        pluginBar,
                                        opacityButton,
                                        pinButton])
        tools.spacing = 6
        let rows = NSStackView(views: [tabRow, tools, bookmarkBar])
        rows.orientation = .vertical
        rows.alignment = .leading
        rows.spacing = 5
        rows.edgeInsets = NSEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)
        rows.translatesAutoresizingMaskIntoConstraints = false
        bar.addSubview(rows)
        NSLayoutConstraint.activate([
            rows.leadingAnchor.constraint(equalTo: bar.leadingAnchor), rows.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
            rows.topAnchor.constraint(equalTo: bar.topAnchor),
            tabRow.widthAnchor.constraint(equalTo: rows.widthAnchor, constant: -20),
            tools.widthAnchor.constraint(equalTo: rows.widthAnchor, constant: -20),
            bookmarkBar.widthAnchor.constraint(equalTo: rows.widthAnchor, constant: -20),
            bookmarkBar.heightAnchor.constraint(equalToConstant: 22),
        ])
        bookmarkBar.isHidden = !BookmarkBar.shown

        popover.contentViewController = opacityPanel
        popover.delegate = self
        popover.behavior = .transient
    }

    // MARK: find
    func buildFindBar(in root: NSView) {
        findBar.material = .hudWindow
        findBar.state = .active
        findBar.wantsLayer = true
        findBar.layer?.cornerRadius = 8
        findBar.isHidden = true
        findBar.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(findBar)
        findField.placeholderString = "Find on page"
        findField.font = .systemFont(ofSize: 12)
        findField.sendsWholeSearchString = false
        findField.target = self
        findField.action = #selector(findChanged)
        findField.delegate = self
        findStatus.font = .systemFont(ofSize: 11)
        findStatus.textColor = .secondaryLabelColor
        let row = NSStackView(views: [findField, findStatus,
                                      button("chevron.up", "Previous (⇧⌘G)", #selector(findPrevious)),
                                      button("chevron.down", "Next (⌘G)", #selector(findNext)),
                                      button("xmark", "Done (Esc)", #selector(closeFind))])
        row.spacing = 4
        row.edgeInsets = NSEdgeInsets(top: 5, left: 6, bottom: 5, right: 6)
        row.translatesAutoresizingMaskIntoConstraints = false
        findBar.addSubview(row)
        NSLayoutConstraint.activate([
            findBar.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -10),
            findBar.topAnchor.constraint(equalTo: root.topAnchor, constant: 10),
            findField.widthAnchor.constraint(equalToConstant: 180),
            row.leadingAnchor.constraint(equalTo: findBar.leadingAnchor), row.trailingAnchor.constraint(equalTo: findBar.trailingAnchor),
            row.topAnchor.constraint(equalTo: findBar.topAnchor), row.bottomAnchor.constraint(equalTo: findBar.bottomAnchor),
        ])
    }
    @objc func showFind() {
        findBar.isHidden = false
        window?.makeFirstResponder(findField)
        findField.currentEditor()?.selectAll(nil)
    }
    @objc func closeFind() {
        findBar.isHidden = true
        findStatus.stringValue = ""
        web.evaluateJavaScript("window.getSelection().removeAllRanges()")
        window?.makeFirstResponder(web)
    }
    func find(backwards: Bool) {
        let q = findField.stringValue
        guard !q.isEmpty else { findStatus.stringValue = ""; return }
        let c = WKFindConfiguration()
        c.backwards = backwards
        c.wraps = true
        c.caseSensitive = false
        web.find(q, configuration: c) { [weak self] r in self?.findStatus.stringValue = r.matchFound ? "" : "Not found" }
    }
    @objc func findChanged() { find(backwards: false) }
    @objc func findNext() { if findBar.isHidden { showFind() } else { find(backwards: false) } }
    @objc func findPrevious() { if findBar.isHidden { showFind() } else { find(backwards: true) } }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        // Escape in the address field: back to the page's address, and back to the page.
        if control === urlField && sel == #selector(NSResponder.cancelOperation(_:)) {
            showURL()
            window?.makeFirstResponder(web)
            scheduleHide()
            return true
        }
        guard control === findField else { return false }
        if sel == #selector(NSResponder.cancelOperation(_:)) { closeFind(); return true }
        if sel == #selector(NSResponder.insertNewline(_:)) {
            find(backwards: NSApp.currentEvent?.modifierFlags.contains(.shift) == true); return true
        }
        return false
    }

    // MARK: hover reveal
    /// Polls the pointer while the window can be seen: works while another app is active, where mouse-moved events
    /// don't arrive. Stopped while the window is minimized, hidden, covered by the panic page or out of sight.
    func updatePointerPoll() {
        let want = cover == nil && window?.occlusionState.contains(.visible) == true
        if want, hoverTimer == nil {
            let t = Timer(timeInterval: 0.08, repeats: true) { [weak self] _ in self?.pollPointer() }
            t.tolerance = 0.03
            // Common modes: it also runs during a drag, so dragging a link to the top edge shows the bookmarks bar.
            RunLoop.main.add(t, forMode: .common)
            hoverTimer = t
        } else if !want {
            hoverTimer?.invalidate()
            hoverTimer = nil
            setPointerOver(false)
        }
    }
    func windowDidChangeOcclusionState(_ n: Notification) { updatePointerPoll() }
    func pollPointer() {
        guard cover == nil, let w = window, w.isVisible, let v = w.contentView else { return }
        let p = w.mouseLocationOutsideOfEventStream
        let inside = v.bounds.contains(p) && w.screen != nil
        if HoverOpacity.on { setPointerOver(inside && !clickThrough && frontAtPointer) }
        if inside && !clickThrough { mouseMovedTo(p) } else { scheduleHide() }
    }
    /// Whether the topmost window under the pointer is one of the browser's: another app's window may cover this one.
    var frontAtPointer: Bool {
        let n = NSWindow.windowNumber(at: NSEvent.mouseLocation, belowWindowWithWindowNumber: 0)
        return NSApp.windows.contains { $0.windowNumber == n }
    }
    func setPointerOver(_ over: Bool) {
        guard over != pointerOver else { return }
        pointerOver = over
        applyAlpha(fade: true)
    }
    func mouseMovedTo(_ p: NSPoint) {
        guard let h = window?.contentView?.bounds.height else { return }
        let fromTop = h - p.y
        if fromTop <= revealZone || (!bar.isHidden && fromTop <= barHeight) { showBar() } else { scheduleHide() }
    }
    func showBar() {
        hideTimer?.invalidate()
        guard bar.isHidden || bar.alphaValue < 1 else { return }
        bar.isHidden = false
        NSAnimationContext.runAnimationGroup { $0.duration = 0.12; bar.animator().alphaValue = 1 }
    }
    func scheduleHide() {
        guard !bar.isHidden, hideTimer?.isValid != true else { return }
        hideTimer = Timer.scheduledTimer(withTimeInterval: 0.6, repeats: false) { [weak self] _ in self?.hideBar() }
    }
    func hideBar() {
        let editing = window?.firstResponder === urlField.currentEditor()
        // An open popover is anchored in the bar: hiding the bar would close it under the pointer.
        if editing || popover.isShown || shieldPopover.isShown || bookmarkPopover?.isShown == true || pluginBar.isShowing || FolderPanel.isOpen { return }
        NSAnimationContext.runAnimationGroup({ $0.duration = 0.15; bar.animator().alphaValue = 0 },
                                            completionHandler: { [weak self] in if self?.bar.alphaValue == 0 { self?.bar.isHidden = true } })
    }
    func controlTextDidEndEditing(_ n: Notification) {
        if (n.object as? NSTextField) === urlField { scheduleHide() }
    }
    /// Completes a site's name inline from bookmarks and history, Safari-style, while typing forward.
    var lastTyped = ""
    func controlTextDidChange(_ n: Notification) {
        guard (n.object as? NSTextField) === urlField, let ed = urlField.currentEditor() else { return }
        let typed = urlField.stringValue
        defer { lastTyped = typed }
        let atEnd = ed.selectedRange.location == (typed as NSString).length
        guard atEnd, typed.count > lastTyped.count, let rest = Completion.complete(typed) else { return }
        urlField.stringValue = typed + rest
        ed.selectedRange = NSRange(location: (typed as NSString).length, length: (rest as NSString).length)
    }

    // MARK: actions
    @objc func vpnChanged() { tabs.forEach { WebRTCGuard.apply(to: $0.configuration.userContentController) } }
    @objc func adBlockChanged() {
        tabs.forEach { AdBlock.apply(to: $0.configuration.userContentController, url: $0.url) }
        updateShield()
    }
    func updateShield() {
        guard !tabs.isEmpty, shieldButton != nil else { return }
        let on = AdBlock.active(for: web.url), site = AdBlock.site(web.url)
        shieldButton.image = NSImage(systemSymbolName: on ? "shield.lefthalf.filled" : "shield.slash", accessibilityDescription: "Ad blocker")
shieldButton.toolTip = (!AdBlock.enabled ? "The ad blocker is off."
            : on ? "Blocking ads\(site.map { " on \($0)" } ?? "")." : "Ads are allowed on \(site ?? "this site").")
            + " Click for the ad blocker, VPN and DNS."
    }
    @objc func toggleShield(_ sender: NSButton) {
        // A click on the shield first closes the transient panel (mouse down outside it), then lands here: don't reopen it.
        if shieldPopover.isShown { shieldPopover.performClose(nil); return }
        if Date().timeIntervalSince(shieldClosedAt) < 0.3 { return }
        shieldPopover.show(relativeTo: sender.bounds, of: sender, preferredEdge: .maxY)
    }
    var shieldClosedAt = Date.distantPast
    var opacityClosedAt = Date.distantPast
    var bookmarkClosedAt = Date.distantPast
    func popoverWillClose(_ n: Notification) {
        guard let p = n.object as? NSPopover, p === bookmarkPopover else { return }
        (p.contentViewController as? BookmarkEditor)?.apply()
        if bookmarkFromStar { morphStar(out: false) }
    }
    func popoverDidClose(_ n: Notification) {
        if (n.object as? NSPopover) === shieldPopover { shieldClosedAt = Date() }
        if (n.object as? NSPopover) === popover { opacityClosedAt = Date(); previewHover = nil; applyAlpha(fade: true); scheduleHide() }
        if (n.object as? NSPopover) === bookmarkPopover { bookmarkClosedAt = Date(); bookmarkPopover = nil; scheduleHide() }
    }
    /// Panic: every popover anchored in the bar closes at once, with no animation.
    func closePopovers() {
        pluginBar.closeAll()
        for p in [popover, shieldPopover] + (bookmarkPopover.map { [$0] } ?? []) where p.isShown {
            let animates = p.animates
            p.animates = false
            p.close()
            p.animates = animates
        }
    }
    @objc func toggleSiteAdBlock() {
        if !AdBlock.enabled { AdBlock.enabled = true }
        else if let s = AdBlock.site(web.url) {
            // An allowed parent domain covers its subdomains; toggle whichever entry applies.
            let entry = AdBlock.allowed.first { s == $0 || s.hasSuffix("." + $0) } ?? s
            AdBlock.toggle(site: entry)
        } else { NSSound.beep(); return }
        web.reload()
    }
    func showURL() {
        guard !tabs.isEmpty else { return }
        updateShield()
        updateStar()
        updateMobile()
        let u = heldLoads[ObjectIdentifier(web)] ?? web.url
        urlField.placeholderString = web.isPrivate ? "Private tab: search or enter address" : "Search or enter address"
        urlField.stringValue = (u == nil || u?.absoluteString == "about:blank") ? "" : u!.absoluteString
    }
    @objc func go() {
        var s = urlField.stringValue.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return }
        if !s.contains("://"), let known = Completion.url(for: s) {
            s = known.absoluteString
        } else if !s.contains("://") {
            s = (s.contains(".") && !s.contains(" ")) ? "https://" + s
                : "https://www.google.com/search?q=" + (s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? s)
        }
        if let u = URL(string: s) { load(u, in: web) }
        window?.makeFirstResponder(web)
        scheduleHide()
    }
    // MARK: mobile sites
    static let phoneWidth: CGFloat = 430
    /// Shows the site's version for phones in this tab, or the usual one again. Many sites choose by the page's width, not
    /// by what the browser says it is, so a wide window becomes as wide as a phone and gets its width back afterwards.
    @objc func toggleMobile() {
        web.isMobile.toggle()
        updateMobile()
        fitPhone(web.isMobile)
        if let u = web.url, u.scheme == "http" || u.scheme == "https" {
            let plain = Self.withoutDesktopMark(u)
            if plain == u { web.reload() } else { load(plain, in: web) }
        }
        (NSApp.delegate as? AppDelegate)?.saveSession()
    }
    /// YouTube sends a computer from m.youtube.com to www with app=desktop in the address, and that keeps the desktop site
    /// for a phone too.
    static func withoutDesktopMark(_ u: URL) -> URL {
        guard let h = u.host, h == "youtube.com" || h.hasSuffix(".youtube.com"), var c = URLComponents(url: u, resolvingAgainstBaseURL: false),
              let q = c.queryItems, q.contains(where: { $0.name == "app" }) else { return u }
        let rest = q.filter { $0.name != "app" }
        c.queryItems = rest.isEmpty ? nil : rest
        return c.url ?? u
    }
    func fitPhone(_ on: Bool) {
        guard let w = window, !w.styleMask.contains(.fullScreen) else { return }
        var f = w.frame, to: CGFloat
        if on {
            guard f.width > 600 else { return }
            wideWidth = f.width
            to = Self.phoneWidth
        } else {
            guard let wide = wideWidth else { return }
            wideWidth = nil
            guard abs(f.width - Self.phoneWidth) < 2 else { return }   // resized since: it stays as it is
            to = wide
        }
        // The side nearer to the screen's edge stays where it is.
        if let s = (w.screen ?? NSScreen.main)?.visibleFrame {
            if f.midX > s.midX { f.origin.x += f.width - to }
            f.origin.x = max(s.minX, min(f.origin.x, s.maxX - to))
        }
        f.size.width = to
        w.setFrame(f, display: true, animate: w.isVisible && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }
    func updateMobile() {
        let on = web.isMobile, tip = (on ? "Show the desktop site" : "Show the mobile site") + " (⇧⌘M)"
        mobileButton.contentTintColor = on ? .controlAccentColor : nil
        mobileButton.toolTip = tip
        mobileButton.setAccessibilityLabel("Mobile site")
        mobileButton.setAccessibilityValue(on ? "on" : "off")
    }
    @objc func focusAddress() { showBar(); window?.makeFirstResponder(urlField); urlField.currentEditor()?.selectAll(nil) }
    @objc func back() { web.goBack() }
    @objc func forward() { web.goForward() }
    @objc func reload() { web.reload() }
    @objc func hardReload() { web.reloadFromOrigin() }
    @objc func zoomIn() { web.pageZoom = min(5, web.pageZoom + 0.1) }
    @objc func zoomOut() { web.pageZoom = max(0.3, web.pageZoom - 0.1) }
    @objc func zoomReset() { web.pageZoom = 1 }
    @objc func toggleFill() { web.evaluateJavaScript("window.__sfwbToggle && window.__sfwbToggle()") }
    @objc func closeWindow() { window?.performClose(nil) }
    @objc func toggleOpacity(_ sender: NSButton) {
        // As with the shield: the click that lands here may just have closed the panel.
        if popover.isShown { popover.performClose(nil); return }
        if Date().timeIntervalSince(opacityClosedAt) < 0.3 { return }
        opacityPanel.refresh()
        popover.show(relativeTo: sender.bounds, of: sender, preferredEdge: .maxY)
    }
    func setOpacity(_ v: Double) {
        baseOpacity = min(1, max(minOpacity, v))
        defaults.set(baseOpacity, forKey: "opacity")
        opacityPanel.refresh()
        applyAlpha()
    }
    /// The opacity the window should have now.
    var wantedAlpha: Double {
        if cover != nil { return 1 }
        return HoverOpacity.on && (previewHover ?? pointerOver) ? HoverOpacity.value : baseOpacity
    }
    func applyAlpha(fade: Bool = false) {
        fadeTimer?.invalidate()
        guard let w = window else { return }
        let to = CGFloat(wantedAlpha), from = w.alphaValue
        if fade && abs(to - from) > 0.01 && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let start = Date()
            let t = Timer(timeInterval: 1 / 60, repeats: true) { [weak w] t in
                let k = min(1, Date().timeIntervalSince(start) / 0.15)
                w?.alphaValue = k == 1 ? to : from + (to - from) * CGFloat(k)
                if k == 1 { t.invalidate() }
            }
            RunLoop.main.add(t, forMode: .common)
            fadeTimer = t
        } else { w.alphaValue = to }
        updateSubtitles()
    }
    @objc func updateSubtitles() { if !tabs.isEmpty { subtitles.update() } }
    @objc func applyMinOpacity() {
        setOpacity(baseOpacity)
    }

    // MARK: clicks go through
    @objc func toggleClickThrough() { setClickThrough(!clickThrough) }
    func setClickThrough(_ on: Bool) {
        // In full screen there's nothing behind to click.
        if on && window?.styleMask.contains(.fullScreen) == true { NSSound.beep(); opacityPanel.refresh(); return }
        guard on != clickThrough else { return }
        clickThrough = on
        applyClickThrough()
        opacityPanel.refresh()
        if on {
            if !findBar.isHidden { closeFind() }
            setPointerOver(false)
        } else { showBar() }
        // The open panel moves over to the button that can be clicked now.
        if popover.isShown { let b = on ? throughButton.button : opacityButton!; popover.show(relativeTo: b.bounds, of: b, preferredEdge: .maxY) }
        if on { bar.alphaValue = 0; bar.isHidden = true }
    }
    /// Not while the panic page covers the window (it's there to be used), nor while panic hides it.
    func applyClickThrough() {
        guard let w = window else { return }
        let panicked = (NSApp.delegate as? AppDelegate)?.panicked == true
        let on = clickThrough && cover == nil && !panicked
        if w.ignoresMouseEvents != on { w.ignoresMouseEvents = on }
        applyLevel()
        guard on, w.isVisible, !w.isMiniaturized else { throughButton.hide(); return }
        w.contentView?.layoutSubtreeIfNeeded()
        let r = w.convertToScreen(opacityButton.convert(opacityButton.bounds, to: nil))
        throughButton.show(over: w, at: NSPoint(x: r.midX, y: r.midY))
    }
    /// On top when pinned, and while clicks go through: a click on the app behind would bring it over the window.
    func applyLevel() {
        let l: NSWindow.Level = pinned || (clickThrough && cover == nil) ? .floating : .normal
        if window?.level != l { window?.level = l }
    }
    func windowDidResize(_ n: Notification) { if clickThrough { applyClickThrough() } }
    // MARK: panic cover
    var cover: WKWebView?
    var readyCover: WKWebView?
    var readyTarget: URL?   // what readyCover was asked to load; its url may differ after redirects
    func makeCover(_ url: URL) -> WKWebView {
        let v = WKWebView(frame: .zero)
        v.customUserAgent = safariUA
        if url.isFileURL { v.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent()) } else { v.load(URLRequest(url: url)) }
        return v
    }
    /// "Keep ready": the cover page waits, loaded and hidden, above everything else in the window.
    @objc func prepareCover() {
        let want = PanicPrefs.action == .cover && PanicPrefs.keepReady && PanicPrefs.coverKind != .google
        let url = PanicPrefs.coverTarget
        if want, readyCover != nil, readyTarget == url { return }
        if cover == nil || cover !== readyCover { readyCover?.removeFromSuperview() }
        readyCover = nil
        readyTarget = nil
        guard want, let root = window?.contentView else { return }
        let v = makeCover(url)
        v.isHidden = true
        pin(v, in: root)
        readyCover = v
        readyTarget = url
    }
    /// Covers the window with an unrelated page, fully opaque, leaving the tabs untouched underneath.
    func showCover(_ url: URL) {
        guard cover == nil, let root = window?.contentView else { return }
        let v: WKWebView
        if let r = readyCover, readyTarget == url {
            v = r
            v.isHidden = false
        } else {
            v = makeCover(url)
            pin(v, in: root)
        }
        cover = v
        updatePointerPoll()
        subtitles.update()
        applyAlpha()
        applyClickThrough()
        bar.isHidden = true
        findBar.isHidden = true
        window?.makeFirstResponder(v)
    }
    func hideCover() {
        guard let v = cover else { return }
        if v === readyCover { v.isHidden = true } else { v.removeFromSuperview() }
        cover = nil
        updatePointerPoll()
        applyAlpha()
        applyClickThrough()
        subtitles.update()
        window?.makeFirstResponder(web)
    }
    @objc func opacityUp() { setOpacity(baseOpacity + 0.1) }
    @objc func opacityDown() { setOpacity(baseOpacity - 0.1) }
    func updatePin() {
        let on = pinned
        pinButton.image = NSImage(systemSymbolName: on ? "pin.fill" : "pin", accessibilityDescription: on ? "On top" : "Keep on top")
        pinButton.toolTip = on ? "Stop keeping on top" : "Keep on top"
    }
    @objc func togglePin() {
        pinned.toggle()
        applyLevel()
        updatePin()
        defaults.set(pinned, forKey: "onTop")
    }

    // MARK: web delegates
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if !webView.isPrivate {
            if let u = webView.url { History.shared.add(url: u, title: webView.title ?? "") }
            Favicons.capture(webView)
        }
        titleChanged(webView)
        (NSApp.delegate as? AppDelegate)?.saveSession()
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        stopped.remove(ObjectIdentifier(webView))
        if webView === web { stoppedNote.removeFromSuperview() }
    }
    /// A page asked for while the VPN is down (a link, a redirect) fails at the held route: it loads once the VPN is up.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if let u = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL, NetworkRoute.holds(u) { heldLoads[ObjectIdentifier(webView)] = u }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Magnet links: Fast Downloads opens them (when torrents are on); with the plugin off, WebKit keeps them.
        if let u = action.request.url, u.scheme == "magnet", FastDownloads.shared.magnet(u) { decisionHandler(.cancel); return }
        // ⌘-click a link: open it in a background tab.
        if action.navigationType == .linkActivated, action.modifierFlags.contains(.command),
           let u = action.request.url, let i = tabs.firstIndex(of: webView) {
            addTab(u, select: false, at: i + 1, secret: webView.isPrivate, mobile: webView.isMobile)
            decisionHandler(.cancel); return
        }
        if action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload {
            AdBlock.apply(to: webView.configuration.userContentController, url: action.request.url)
            if webView === web { updateShield() }
        }
        decisionHandler(action.shouldPerformDownload ? .download : .allow)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let attachment = disposition.lowercased().hasPrefix("attachment")
        decisionHandler(response.isForMainFrame && (attachment || !response.canShowMIMEType) ? .download : .allow)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        Downloads.shared.track(download)
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        Downloads.shared.track(download, url: navigationResponse.response.url)
        // A tab opened only for this download has nothing to show: close it, as Safari does.
        if webView.backForwardList.currentItem == nil, tabs.count > 1, let i = tabs.firstIndex(of: webView) { closeTab(i) }
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // target=_blank and window.open: a new tab next to this one, made with the configuration WebKit passes and
        // returned to it, so WebKit loads it (POST bodies included) and the page keeps its window.opener (sign-in pop-ups).
        guard let i = tabs.firstIndex(of: webView) else { return nil }
        let v = addTab(nil, at: i + 1, configuration: configuration, mobile: webView.isMobile)
        window?.makeFirstResponder(v)   // the page, not the address field: WebKit loads it as soon as it's returned
        scheduleHide()
        return v
    }
    /// A page's process ended (it crashed or used too much memory): the tab reloads when it's the one on screen.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        stopped.insert(ObjectIdentifier(webView))
        VideoPlus.shared.closed(webView)
        if webView === web { revive(webView) }
    }
    /// Reloads a stopped page, at most 3 times a minute: a page that keeps stopping waits for a click instead.
    func revive(_ v: WKWebView) {
        let id = ObjectIdentifier(v)
        stoppedNote.removeFromSuperview()
        guard stopped.contains(id) else { return }
        let recent = (revivals[id] ?? []).filter { $0.timeIntervalSinceNow > -60 }
        guard recent.count < 3 else {
            revivals[id] = recent
            stoppedNote.translatesAutoresizingMaskIntoConstraints = false
            stage.addSubview(stoppedNote)
            NSLayoutConstraint.activate([stoppedNote.centerXAnchor.constraint(equalTo: stage.centerXAnchor),
                                         stoppedNote.centerYAnchor.constraint(equalTo: stage.centerYAnchor)])
            return
        }
        revivals[id] = recent + [Date()]
        stopped.remove(id)
        v.reload()
    }
    lazy var stoppedNote: NSButton = {
        let b = NSButton(title: "This page stopped. Click to reload.", target: self, action: #selector(reloadStopped))
        b.bezelStyle = .rounded
        return b
    }()
    @objc func reloadStopped() {
        stoppedNote.removeFromSuperview()
        stopped.remove(ObjectIdentifier(web))
        web.reload()
    }

    // The opaque subtitle copy goes the moment the window does, and comes back with it.
    func windowWillMiniaturize(_ n: Notification) { subtitles.hide() }
    func windowDidDeminiaturize(_ n: Notification) { subtitles.update(); applyClickThrough() }
    func windowDidEnterFullScreen(_ n: Notification) { subtitles.update(); setClickThrough(false) }
    func windowDidExitFullScreen(_ n: Notification) { subtitles.update() }

    func windowWillClose(_ n: Notification) {
        subtitles.hide()
        throughButton.hide()
        fadeTimer?.invalidate()
        hoverTimer?.invalidate()
        hoverTimer = nil
        if let m = clickMonitor { NSEvent.removeMonitor(m) }
        FolderPanel.closeAll()
        let app = NSApp.delegate as? AppDelegate
        // Closing the last window quits: its tabs are the session. Closing another drops only its own tabs from it.
        if app?.controllers.count ?? 0 > 1 { app?.controllers.removeAll { $0 === self } }
        app?.saveSession()
        tabs.forEach { $0.stopLoading(); $0.removeFromSuperview() }
        if tabs.contains(where: \.isPrivate) { app?.privateTabClosed(in: self) }
        app?.controllers.removeAll { $0 === self }
        tabs.forEach(VideoPlus.shared.closed)
        VideoPlus.shared.showButtons()
    }
}

// MARK: app

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    var controllers: [BrowserController] = []
    var closedTabs: [URL] = []
    var panicked = false { didSet { updatePanicItem(); Disguise.apply(panicked: panicked) } }
    var hiddenByPanic: [NSWindow] = []
    var minimizedByPanic: [NSWindow] = []
    var panicItem: NSMenuItem?
    var warnedPanic = false
    /// The front browser window, also while another app is active.
    var current: BrowserController? {
        (NSApp.keyWindow?.windowController as? BrowserController)
            ?? NSApp.orderedWindows.lazy.compactMap { $0.windowController as? BrowserController }.first ?? controllers.last
    }

    let updateNote = UpdateNote()

    func applicationDidFinishLaunching(_ n: Notification) {
        // A version downloaded earlier goes in first; not when a link opened the browser, which would get lost.
        if controllers.isEmpty && Updates.installAtLaunch() { exit(0) }
        buildMenu()
        installExtraKeys()
        Disguise.apply(panicked: false)
        SoundOutput.shared.start { [weak self] in self?.controllers.forEach { c in c.tabs.forEach { $0.pauseAllMediaPlayback(completionHandler: nil) } } }
        PanicHotkey.action = { [weak self] in self?.togglePanic() }
        PanicHotkey.installHandler()
        NotificationCenter.default.addObserver(self, selector: #selector(updatePanicItem), name: .sfwbPanicPrefs, object: nil)
        // URLs passed at launch arrive via application(_:open:); restore the last session only if none did.
        ScreenShare.install
        Plugins.prepare()
        DNSProxy.shared.apply()
        // The VPN (when on) starts connecting; until it's up, pages are held, so none goes out without it. The window
        // doesn't wait for it: its pages load once the tunnel is up.
        VPN.shared.restart {}
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { _ in
            VPN.shared.wake()
            DNSProxy.shared.recheck()
        }
        // Pages open once the ad-blocking rules compiled last time are looked up (a moment), so the first page is covered too.
        VideoPlus.frontTab = { [weak self] in self?.current?.web }
        VideoPlus.mayFloat = { [weak self] in self.map { !$0.panicked && !$0.controllers.isEmpty } ?? false }
        VideoDownloader.openTab = { [weak self] u in if let c = self?.current { c.addTab(u, at: c.current + 1) } }
        AdBlock.start {
            FastDownloads.shared.start()
            if self.controllers.isEmpty {
                let urls = (defaults.stringArray(forKey: "lastTabs") ?? []).compactMap(URL.init(string:))
                self.open(urls.isEmpty ? [URL(string: "https://www.google.com")!] : urls, selected: defaults.integer(forKey: "lastSelected"),
                          mobile: urls.isEmpty ? [] : Set(defaults.array(forKey: "lastMobile") as? [Int] ?? []))
            }
            Updates.shared.mayRestart = { !self.panicked && VideoDownloader.shared.jobs.isEmpty && NSApp.modalWindow == nil && defaults.bool(forKey: "panicSetUp")
                && NetworkRoute.privateStore == nil }
            NotificationCenter.default.addObserver(forName: .sfwbUpdate, object: nil, queue: .main) { _ in
                self.updateNote.update(in: self.current?.window?.contentView)
            }
            Updates.shared.start()
            if !defaults.bool(forKey: "importOffered") { Importer.run(firstLaunch: true) }
            if defaults.bool(forKey: "panicSetUp"), Shortcut.saved != nil { self.registerPanic() } else { PanicSettingsView.firstLaunch() }
        }
        NSApp.activate(ignoringOtherApps: true)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ n: Notification) { FastDownloads.shared.stopNow(); VideoDownloader.shared.stopAll(); VideoPlus.shared.save(); VideoPlus.shared.system.close(); VPN.shared.stop() }
    func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if panicked { togglePanic() }
        return true
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        if let c = current { urls.forEach { c.addTab($0) } } else { open(urls) }
    }
    func open(_ urls: [URL], selected: Int = 0, mobile: Set<Int> = []) {
        let c = BrowserController(urls: urls, selected: selected, mobile: mobile)
        if let last = controllers.last?.window, let w = c.window {
            w.setFrameTopLeftPoint(w.cascadeTopLeft(from: NSPoint(x: last.frame.minX, y: last.frame.maxY)))
        }
        controllers.append(c)
        c.showWindow(nil)
        VideoPlus.shared.showButtons()
    }
    @objc func newWindow(_ s: Any?) { open([]) }
    /// Once no private tab is open, what they kept in memory goes too. `closing`: a window on its way out.
    func privateTabClosed(in closing: BrowserController? = nil) {
        if !controllers.contains(where: { $0 !== closing && $0.tabs.contains(where: \.isPrivate) }) { NetworkRoute.dropPrivateStore() }
    }
    /// Every window's tabs, in window order, and the selected tab of the front window: reopened at the next launch.
    func saveSession() {
        var urls: [String] = [], selected = 0, mobile: [Int] = []
        for c in controllers {
            let t = c.sessionTabs
            if c === current, let i = t.selected { selected = urls.count + i }
            mobile += t.mobile.map { urls.count + $0 }
            urls += t.urls
        }
        defaults.set(urls, forKey: "lastTabs")
        defaults.set(selected, forKey: "lastSelected")
        defaults.set(mobile, forKey: "lastMobile")
    }
    @objc func checkForUpdates(_ s: Any?) { showSettings(s); Updates.shared.check() }
    @objc func showSettings(_ s: Any?) { SettingsController.shared.showWindow(nil); NSApp.activate(ignoringOtherApps: true) }
    @objc func reportProblem(_ s: Any?) { current?.reportProblem() ?? ReportController.show(page: nil) }
    @objc func showPlugins(_ s: Any?) { if let c = current { c.showPlugins() } else { open([]); current?.showPlugins() } }
    @objc func toggleScreenShare() { ScreenShare.hidden.toggle() }
    @objc func clearHistory() {
        let a = NSAlert()
        a.messageText = "Clear history?"
        a.informativeText = "This clears the list of pages you visited, the list of recently closed tabs, where you left videos, and the "
            + "saved site icons no bookmark uses. Bookmarks, passwords, cookies and downloads stay."
        a.addButton(withTitle: "Clear History")
        a.addButton(withTitle: "Cancel")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        History.shared.clear()
        VideoPlus.shared.forget()
        closedTabs = []
        Favicons.clearUnused()
        controllers.forEach { c in c.tabs.filter { $0.url == historyURL }.forEach { $0.loadHTMLString(History.shared.html(), baseURL: historyURL) } }
    }
    @objc func importBrowser() { Importer.run(firstLaunch: false) }
    @objc func importPasswords() { Importer.importCSV() }
    @objc func exportPasswords() { Importer.exportCSV() }

    /// Registers the saved panic key; when macOS or another app holds it, says so once (Settings shows it in red too).
    func registerPanic() {
        guard let s = Shortcut.saved, !PanicHotkey.register(s), !warnedPanic else { return }
        warnedPanic = true
        let a = NSAlert()
        a.messageText = "The panic key \(s.label) isn't working"
        a.informativeText = "Another app may be using it. Pick another panic key in Settings."
        a.addButton(withTitle: "Open Settings")
        a.addButton(withTitle: "Not Now")
        if a.runModal() == .alertFirstButtonReturn { showSettings(nil) }
    }
    /// The menu item names what pressing it does now, and shows the panic key.
    @objc func updatePanicItem() {
        guard let i = panicItem else { return }
        i.title = panicked ? "Restore" : "Panic: Pause and Hide"
        let s = Shortcut.saved
        i.keyEquivalent = s?.key ?? ""
        i.keyEquivalentModifierMask = s?.mods ?? []
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item === panicItem { updatePanicItem() }
        if item.action == #selector(toggleScreenShare) { item.state = ScreenShare.hidden ? .on : .off }
        return true
    }

    /// Panic: what it does is chosen in Settings. Pressing it again undoes the first two actions, bringing back exactly
    /// what was on screen: windows minimized before stay minimized, and only media that was playing plays again.
    @objc func togglePanic() {
        if panicked {
            panicked = false
            for c in controllers {
                c.tabs.forEach { $0.setAllMediaPlaybackSuspended(false, completionHandler: nil) }
                c.hideCover()
            }
            minimizedByPanic.forEach { $0.deminiaturizeToFormerSize() }
            minimizedByPanic = []
            hiddenByPanic.forEach { $0.orderFront(nil) }
            hiddenByPanic = []
            NSApp.activate(ignoringOtherApps: true)
            controllers.forEach { $0.updateSubtitles(); $0.applyClickThrough() }
            VideoPlus.shared.showButtons()
            return
        }
        controllers.forEach { $0.subtitles.hide(); $0.throughButton.hide() }   // first, before anything else moves
        VideoPlus.shared.hideButtons()
        if PanicPrefs.closesPrivate { controllers.forEach { $0.closePrivateTabs() } }
        switch PanicPrefs.action {
        case .quit:
            VideoPlus.shared.save()
            VPN.shared.stop()
            exit(0)   // at once: no window animations, no prompts
        case .minimize, .cover:
            panicked = true
            // Whatever floats over the windows goes first: popovers, bookmark folder menus, sheets and dialogs.
            controllers.forEach { $0.closePopovers() }
            FolderPanel.closeAll()
            for w in NSApp.windows { if let sheet = w.attachedSheet { w.endSheet(sheet, returnCode: .abort) } }
            if let m = NSApp.modalWindow { m.orderOut(nil); NSApp.abortModal() }
            // Settings, the bookmark manager and Report a Problem: hidden now, shown again on restore.
            hiddenByPanic = NSApp.windows.filter { $0.isVisible && $0.parent == nil && $0.windowController != nil && !($0.windowController is BrowserController) }
            hiddenByPanic.forEach { $0.orderOut(nil) }
            for c in controllers {
                // Suspending pauses what plays and blocks new playback; lifting it plays again only what was playing.
                c.tabs.forEach { $0.setAllMediaPlaybackSuspended(true, completionHandler: nil) }
                guard let w = c.window else { continue }
                if PanicPrefs.action == .cover { c.showCover(PanicPrefs.coverTarget) }
                else if !w.isMiniaturized { w.shrinkAndMiniaturize(); minimizedByPanic.append(w) }
            }
        }
    }

    /// Chrome's function-key and Page Up/Down shortcuts, which menus can't hold as second key equivalents.
    func installExtraKeys() {
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            guard let c = self?.current, NSApp.modalWindow == nil else { return e }
            let m = e.modifierFlags.intersection(Shortcut.mask)
            switch (e.keyCode, m) {
            case (96, []): c.reload()                                   // F5
            case (96, [.shift]), (96, [.control]): c.hardReload()       // ⇧F5, ⌃F5
            case (99, []): c.findNext()                                 // F3
            case (99, [.shift]): c.findPrevious()                       // ⇧F3
            case (97, []): c.focusAddress()                             // F6
            case (103, []): c.window?.toggleFullScreen(nil)             // F11
            case (121, [.control]): c.nextTab()                         // ⌃Page Down
            case (116, [.control]): c.previousTab()                     // ⌃Page Up
            default: return e
            }
            return nil
        }
    }

    // Windows Chrome's shortcut set, with ⌘ in place of Ctrl.
    func buildMenu() {
        let main = NSMenu()
        func sub(_ title: String, _ items: [NSMenuItem]) {
            let m = NSMenu(title: title); items.forEach(m.addItem)
            let it = NSMenuItem(); it.submenu = m; main.addItem(it)
        }
        func item(_ t: String, _ a: Selector, _ k: String, _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil, tag: Int = 0) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = mods; i.target = target; i.tag = tag; return i
        }
        let up = String(UnicodeScalar(NSUpArrowFunctionKey)!), down = String(UnicodeScalar(NSDownArrowFunctionKey)!)
        typealias B = BrowserController
        panicItem = item("Panic: Pause and Hide", #selector(togglePanic), "", target: self)
        let hideItem = item("Hide from Screen Sharing", #selector(toggleScreenShare), "", target: self)
        sub(appName, [item("Check for Updates…", #selector(checkForUpdates(_:)), "", target: self),
                      item("Settings…", #selector(showSettings(_:)), ",", target: self),
                      item("Plugins…", #selector(showPlugins(_:)), "", target: self),
                      panicItem!,
                      hideItem,
                      .separator(),
                      item("Hide \(appName)", #selector(NSApplication.hide(_:)), "h"),
                      item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
                      item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
                      .separator(),
                      item("Quit \(appName)", #selector(NSApplication.terminate(_:)), "q")])
        updatePanicItem()
        sub("File", [item("New Tab", #selector(B.newTab), "t"),
                     item("New Private Tab", #selector(B.newPrivateTab), "n", [.command, .shift]),
                     item("New Window", #selector(newWindow(_:)), "n", target: self),
                     item("Reopen Closed Tab", #selector(B.reopenClosedTab), "t", [.command, .shift]),
                     item("Open Location", #selector(B.focusAddress), "l"),
                     .separator(),
                     item("Close Tab", #selector(B.closeCurrentTab), "w"),
                     item("Close Window", #selector(NSWindow.performClose(_:)), "w", [.command, .shift]),
                     .separator(),
                     item("Import from Another Browser…", #selector(importBrowser), "", target: self),
                     item("Import Passwords from CSV…", #selector(importPasswords), "", target: self),
                     item("Export Passwords to CSV…", #selector(exportPasswords), "", target: self)])
        sub("Edit", [item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]),
                     .separator(),
                     item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
                     item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
                     .separator(),
                     item("Find…", #selector(B.showFind), "f"),
                     item("Find Next", #selector(B.findNext), "g"),
                     item("Find Previous", #selector(B.findPrevious), "g", [.command, .shift])])
        sub("View", [item("Reload", #selector(B.reload), "r"),
                     item("Reload Ignoring Cache", #selector(B.hardReload), "r", [.command, .shift]),
                     .separator(),
                     item("Zoom In", #selector(B.zoomIn), "="),
                     item("Zoom Out", #selector(B.zoomOut), "-"),
                     item("Actual Size", #selector(B.zoomReset), "0"),
                     .separator(),
                     item("Hide Bookmarks Bar", #selector(B.toggleBookmarksBar), "b", [.command, .shift]),
                     .separator(),
                     item("Mobile Site", #selector(B.toggleMobile), "m", [.command, .shift]),
                     item("Fill Window with Video", #selector(B.toggleFill), "f", [.command, .shift]),
                     item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
                     .separator(),
                     item("More Opaque", #selector(B.opacityUp), up, [.command, .option]),
                     item("More Transparent", #selector(B.opacityDown), down, [.command, .option]),
                     item("Let Clicks Through", #selector(B.toggleClickThrough), ""),
                     item("Keep on Top", #selector(B.togglePin), "t", [.command, .option])])
        let oldManagerKey = item("Bookmark Manager", #selector(B.showBookmarks), "o", [.command, .shift])
        oldManagerKey.isHidden = true
        oldManagerKey.allowsKeyEquivalentWhenHidden = true
        sub("Bookmarks", [item("Bookmark This Page…", #selector(B.bookmarkPage), "d"),
                          item("Bookmark Manager", #selector(B.showBookmarks), "b", [.command, .option]), oldManagerKey,
                          item("Hide Bookmarks Bar", #selector(B.toggleBookmarksBar), "b", [.command, .shift])])
        sub("History", [item("Show History", #selector(B.showHistory), "y"),
                        item("Downloads", #selector(B.showDownloads), "j"),
                        item("Back", #selector(B.back), "["),
                        item("Forward", #selector(B.forward), "]"),
                        .separator(),
                        item("Clear History", #selector(clearHistory), "", target: self)])
        sub("Tabs", [item("Next Tab", #selector(B.nextTab), "\t", .control),
                     item("Previous Tab", #selector(B.previousTab), "\t", [.control, .shift]),
                     item("Next Tab", #selector(B.nextTab), "]", [.command, .shift]),
                     item("Previous Tab", #selector(B.previousTab), "[", [.command, .shift])]
                     + (1...9).map { item($0 == 9 ? "Last Tab" : "Tab \($0)", #selector(B.selectTabNumber(_:)), "\($0)", tag: $0) })
        sub("Window", [item("Minimize", #selector(NSWindow.miniaturize(_:)), "m"),
                       item("Zoom", #selector(NSWindow.zoom(_:)), "", []),
                       .separator(),
                       item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)), "", [])])
        let windows = main.items.last?.submenu
        sub("Help", [item("Report a Problem…", #selector(reportProblem(_:)), "", target: self)])
        NSApp.mainMenu = main
        NSApp.windowsMenu = windows
        NSApp.helpMenu = main.items.last?.submenu
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
