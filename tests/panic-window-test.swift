// The panic key's settings, in the first-launch window and in Settings: whatever is picked, every row has its own place
// (they once lay on top of each other, and the upper one couldn't be clicked). run-panic-window-test.sh puts this after
// main.swift in place of the lines that start the app. Nothing is shown.
setvbuf(stdout, nil, _IONBF, 0)
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)
guard supportDir.path.contains("sfwb-panic-window") else { print("FAIL not a home of its own: \(supportDir.path)"); exit(1) }
var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
func controls(_ v: NSView) -> [NSControl] { v.isHidden ? [] : (v as? NSControl).map { [$0] } ?? v.subviews.flatMap(controls) }
/// What is wrong with how the panel lies in its window: controls over one another, cut off, or not getting their click.
func wrong(_ p: PanicSettingsView, _ w: NSWindow) -> [String] {
    w.layoutIfNeeded()
    var out: [String] = []
    let all = controls(p).filter { !(($0 as? NSTextField)?.stringValue.isEmpty ?? false) || $0 is NSButton || ($0 as? NSTextField)?.isEditable == true }
    func name(_ c: NSControl) -> String { (c as? NSPopUpButton)?.titleOfSelectedItem ?? (c as? NSButton)?.title ?? c.stringValue }
    let at = all.map { $0.convert($0.alignmentRect(forFrame: $0.bounds), to: p) }
    for i in all.indices {
        if !p.bounds.insetBy(dx: -1, dy: -1).contains(at[i]) { out.append("cut off: \(name(all[i]))") }
        for j in all.indices where j > i { let x = at[i].intersection(at[j]); if x.width > 1 && x.height > 1 { out.append("\(name(all[i])) lies on \(name(all[j]))") } }
        let c = p.superview!.convert(NSPoint(x: at[i].midX, y: at[i].midY), from: p)
        if all[i] is NSButton, all[i].isEnabled, let hit = p.hitTest(c), hit !== all[i] { out.append("a click on \(name(all[i])) goes to \((hit as? NSControl).map(name) ?? "\(type(of: hit))")") }
    }
    return out
}
func everyChoice(_ p: PanicSettingsView, _ w: NSWindow, _ place: String) {
    var bad: [String] = []
    for kind in [CoverKind.google, .site, .file] {
        PanicPrefs.coverKind = kind
        for a in [PanicAction.minimize, .cover, .quit, .minimize] { p.radios[a]!.performClick(nil); bad += wrong(p, w).map { "\(kind) \(a): \($0)" } }
    }
    PanicPrefs.coverKind = .google
    p.loadAction()
    bad += wrong(p, w).map { "back: \($0)" }
    check(bad.isEmpty, "\(place): every row has its own place" + bad.prefix(6).map { "\n       " + $0 }.joined())
}
let (alert, panel) = PanicSettingsView.firstLaunchAlert()
alert.layout()
everyChoice(panel, alert.window, "first launch")
check(panel.frame.size == panel.fittingSize, "and the window has room for all of them: \(panel.frame.size)")
let settings = SettingsController.shared
everyChoice(settings.panic, settings.window!, "Settings")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
