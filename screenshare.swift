// "Hide from screen sharing and recordings": while it's on, every window the app shows (browser windows, Settings, the
// bookmark manager, Report a Problem, popovers, folder lists, the subtitle overlay, alerts) has sharingType .none, so
// screen sharing, screenshots and recordings leave it out. Every window reaches the screen through orderWindow(_:relativeTo:), or
// (modal alerts) runModal(for:) or beginModalSession(for:); those places set it, and switching the setting changes the windows already open.
import AppKit

extension Notification.Name { static let sfwbScreenShare = Notification.Name("sfwbScreenShare") }

enum ScreenShare {
    static let note = "Some apps on recent macOS versions capture the screen in a way that still shows the window."
    static var hidden: Bool {
        get { defaults.bool(forKey: "hideFromSharing") }
        set {
            defaults.set(newValue, forKey: "hideFromSharing")
            NSApp.windows.forEach(apply)
            NotificationCenter.default.post(name: .sfwbScreenShare, object: nil)
        }
    }
    static func apply(_ w: NSWindow) {
        // Set every time, without looking: on macOS 27.2 a window hidden once goes on answering .none after it's shared again.
        w.sharingType = hidden ? .none : .readOnly
    }
    /// Once, at launch.
    static let install: Void = {
        func swap(_ c: AnyClass, _ a: Selector, _ b: Selector) {
            method_exchangeImplementations(class_getInstanceMethod(c, a)!, class_getInstanceMethod(c, b)!)
        }
        swap(NSWindow.self, #selector(NSWindow.order(_:relativeTo:)), #selector(NSWindow.sfwbOrder(_:relativeTo:)))
        swap(NSApplication.self, #selector(NSApplication.runModal(for:)), #selector(NSApplication.sfwbRunModal(for:)))
        swap(NSApplication.self, #selector(NSApplication.beginModalSession(for:)), #selector(NSApplication.sfwbBeginModalSession(for:)))
    }()
}

// Swapped with the originals: inside them, these names run the originals.
extension NSWindow {
    @objc func sfwbOrder(_ place: NSWindow.OrderingMode, relativeTo other: Int) {
        if place != .out { ScreenShare.apply(self) }
        sfwbOrder(place, relativeTo: other)
    }
}
extension NSApplication {
    @objc func sfwbRunModal(for w: NSWindow) -> NSApplication.ModalResponse { ScreenShare.apply(w); return sfwbRunModal(for: w) }
    @objc func sfwbBeginModalSession(for w: NSWindow) -> NSApplication.ModalSession { ScreenShare.apply(w); return sfwbBeginModalSession(for: w) }
}
