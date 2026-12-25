// Checks hiding.swift with the app's own window, off the screen: run-hiding-test.sh puts this in place of the app's start.
app.setActivationPolicy(.prohibited)
app.delegate = delegate   // it never runs, so it never launches
setvbuf(stdout, nil, _IONBF, 0)
guard supportDir.path.contains(CommandLine.arguments[1]) else { print("FAIL not in the test's folder: \(supportDir.path)"); exit(1) }
// The preferences of this test program, not the browser's: none left from an earlier run, and none after.
let domain = ProcessInfo.processInfo.processName
guard domain == "hiding-test", defaults === UserDefaults.standard else { print("FAIL preferences: \(domain)"); exit(1) }
defaults.removePersistentDomain(forName: domain)
var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
@discardableResult
func wait(_ s: Double = 10, _ ok: () -> Bool) -> Bool { let end = Date().addingTimeInterval(s); while !ok() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }; return ok() }
func near(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 0.011 }
func shot(_ v: NSView, _ name: String) {
    guard let dir = ProcessInfo.processInfo.environment["SHOTS"] else { return }
    v.layoutSubtreeIfNeeded()
    let r = v.bitmapImageRepForCachingDisplay(in: v.bounds)!
    v.effectiveAppearance.performAsCurrentDrawingAppearance {   // the window's own background isn't in the picture
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: r)
        NSColor.windowBackgroundColor.setFill(); NSRect(x: 0, y: 0, width: 9999, height: 9999).fill()
        NSGraphicsContext.restoreGraphicsState()
    }
    v.cacheDisplay(in: v.bounds, to: r)
    try? r.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
}
for (k, v) in ["vpn": "off", "dns": "system"] { defaults.set(v, forKey: k) }
defaults.set(false, forKey: "adblock")
defaults.set(0.6, forKey: "opacity")
NetworkRoute.apply()

let c = BrowserController(urls: [URL(string: "about:blank")!])
delegate.controllers = [c]
let w = c.window!
check(near(Double(w.alphaValue), 0.6) && near(c.baseOpacity, 0.6), "the window opens at its saved opacity")
// On screen, but far outside it: transparent while it's ordered in.
w.alphaValue = 0
w.orderFrontRegardless()
w.setFrameOrigin(NSPoint(x: -9000, y: -9000))
guard !NSScreen.screens.contains(where: { $0.frame.intersects(w.frame) }) else { print("FAIL the window is on the screen"); exit(1) }
c.hoverTimer?.invalidate()
c.applyAlpha()

// MARK: under the pointer
c.setPointerOver(true)
wait(0.3) { false }
check(near(Double(w.alphaValue), 0.6), "off: the pointer changes nothing")
HoverOpacity.on = true
HoverOpacity.value = 0.9
c.setPointerOver(false); c.setPointerOver(true)
check(wait(2) { near(Double(w.alphaValue), 0.9) }, "on: its own opacity under the pointer")
check(near(defaults.double(forKey: "opacity"), 0.6) && near(c.baseOpacity, 0.6), "the window's own opacity is kept")
c.setPointerOver(false)
check(wait(2) { near(Double(w.alphaValue), 0.6) }, "and back when the pointer leaves")
HoverOpacity.value = 0.1
check(near(HoverOpacity.value, 0.5), "never below the lowest opacity")
HoverOpacity.value = 0.9
c.setPointerOver(true)
wait(2) { near(Double(w.alphaValue), 0.9) }
c.showCover(URL(string: "about:blank")!)
check(near(Double(w.alphaValue), 1), "the panic page is opaque at once")
wait(0.3) { false }
check(near(Double(w.alphaValue), 1), "and stays so")
c.setPointerOver(false)
c.hideCover()
check(near(Double(w.alphaValue), 0.6), "the opacity comes back after it")

// MARK: clicks go through
let spot = NSPoint(x: w.frame.midX, y: w.frame.midY)
func top(_ p: NSPoint) -> Int { NSWindow.windowNumber(at: p, belowWindowWithWindowNumber: 0) }
check(!w.ignoresMouseEvents && w.level == .normal && !c.throughButton.panel.isVisible, "at first, the window takes clicks")
let seen = top(spot) == w.windowNumber
c.opacityPanel.throughBox.state = .on
c.opacityPanel.throughToggled()
let b = c.throughButton.panel
check(c.clickThrough && w.ignoresMouseEvents, "the panel's box lets clicks through")
check(w.level == .floating && !c.pinned && !defaults.bool(forKey: "onTop"), "the window stays on top, without being pinned")
check(b.isVisible && !b.ignoresMouseEvents && b.parent === w && w.frame.contains(b.frame) && b.level == w.level, "the opacity button stays over it and takes clicks")
if seen {
    wait(0.5) { top(spot) != w.windowNumber }
    check(top(spot) != w.windowNumber, "a click in the middle goes to what's behind")
    check(top(NSPoint(x: b.frame.midX, y: b.frame.midY)) == b.windowNumber, "one on the button goes to the button")
} else { print("note: the system doesn't say which window is where off the screen; clicks not checked") }
check(c.bar.isHidden, "the toolbar is away")
let r0 = b.frame.origin
w.setFrame(NSRect(x: w.frame.minX, y: w.frame.minY, width: 400, height: 300), display: false)
check(b.frame.origin != r0 && w.frame.contains(b.frame), "the button follows a resize: \(r0) \(b.frame) in \(w.frame)")
c.setPointerOver(false)
HoverOpacity.on = true
c.pollPointer()
check(!c.pointerOver && c.bar.isHidden, "the pointer does nothing to the window")
c.showCover(URL(string: "about:blank")!)
check(!w.ignoresMouseEvents && !b.isVisible && w.level == .normal, "the panic page takes clicks, without the button")
c.hideCover()
check(w.ignoresMouseEvents && b.isVisible && w.level == .floating, "after it, clicks go through again")
delegate.panicked = true
c.applyClickThrough()
check(!b.isVisible, "no button while panic hides the window")
delegate.panicked = false
c.applyClickThrough()
check(b.isVisible, "it's back after")
c.throughButton.button.sendAction(c.throughButton.button.action, to: c.throughButton.button.target)
check(c.popover.isShown && c.opacityPanel.throughBox.state == .on, "the button opens the opacity panel")
shot(c.throughButton.panel.contentView!, "through-button")
shot(c.opacityPanel.view, "opacity-panel")
c.opacityPanel.slider.doubleValue = 0.8
c.opacityPanel.opacityChanged()
check(near(Double(w.alphaValue), 0.8), "whose slider works")
c.opacityPanel.throughBox.state = .off
c.opacityPanel.throughToggled()
check(!c.clickThrough && !w.ignoresMouseEvents && !b.isVisible && w.level == .normal && !c.bar.isHidden, "and whose box turns it off")
c.popover.animates = false
c.popover.close()
c.togglePin(); c.setClickThrough(true); c.setClickThrough(false)
check(w.level == .floating && c.pinned, "a pinned window stays pinned after")
c.togglePin()
check(w.level == .normal, "and can be unpinned")

// MARK: disguise
func dockName() -> String {
    let p = Process(), out = Pipe()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/lsappinfo"); p.arguments = ["info", "-only", "name", "\(getpid())"]; p.standardOutput = out
    try? p.run(); p.waitUntilExit()
    return String(decoding: out.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
}
check(Disguise.builtIn.allSatisfy { Disguise.image($0.0) != nil }, "the four built-in pictures are there")
delegate.panicked = true
check(Disguise.worn == nil && w.title == appName, "no disguise unless one is chosen")
delegate.panicked = false
Disguise.choice = "calculator"
Disguise.apply(panicked: false)
check(Disguise.worn == nil, "chosen: nothing until the panic key")
delegate.panicked = true
check(Disguise.worn == "calculator" && w.title == "Calculator" && dockName().contains("Calculator"), "the panic key puts it on: icon, title and name")
delegate.panicked = false
check(Disguise.worn == nil && w.title == appName && dockName().contains(appName), "and takes it off")
Disguise.always = true
Disguise.apply(panicked: false)
c.tabsChanged()
check(Disguise.worn == "calculator" && w.title == "Calculator", "all the time, when asked")
let pic = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("Budget \(getpid()).png")
try! FileManager.default.copyItem(at: Bundle.main.url(forResource: "chameleon", withExtension: "png")!, to: pic)
check(Disguise.setCustom(pic) && Disguise.customName.hasPrefix("Budget"), "a picture of the user's own")
try? FileManager.default.removeItem(at: pic)
Disguise.choice = "custom"
Disguise.apply(panicked: false)
check(w.title.hasPrefix("Budget") && Disguise.image("custom")?.size == NSSize(width: 512, height: 512), "is copied, and named after its file")
check(!Disguise.setCustom(URL(fileURLWithPath: "/etc/hosts")), "a file that isn't a picture is refused")
let panicView = PanicSettingsView()
panicView.frame.size = panicView.fittingSize
check(panicView.disguisePopup.selectedItem?.representedObject as? String == "custom" && panicView.disguisePopup.numberOfItems == 7 && panicView.disguiseAlways.isEnabled, "the settings show it")
shot(panicView, "panic-settings")
Disguise.choice = ""; Disguise.always = false
Disguise.apply(panicked: false)
check(w.title == appName, "off again")
shot(SettingsController.shared.window!.contentView!, "settings")

// MARK: sound output
var pauses = 0
SoundOutput.shared.start { pauses += 1 }
check(SoundOutput.pauses, "pausing on another output is on by default")
let real = SoundOutput.shared.current()
check(real.count == 2, "the output is read: \(real)")
SoundOutput.shared.check()
check(pauses == 0, "the same output: nothing")
SoundOutput.shared.current = { [real[0] &+ 1000, 0] }
SoundOutput.shared.check()
check(pauses == 1, "another output: pause")
SoundOutput.shared.current = { [real[0] &+ 1000, 7] }
SoundOutput.shared.check(); SoundOutput.shared.check()
check(pauses == 2, "the same device through another socket: pause, once")
SoundOutput.pauses = false
SoundOutput.shared.current = { real }
SoundOutput.shared.check()
check(pauses == 2, "turned off: it plays on")

w.close()
defaults.removePersistentDomain(forName: domain)
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
