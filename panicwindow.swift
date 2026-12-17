// Panic "hide to Dock": the window first becomes 1×1 pt, with no animation, so the Dock's genie animation has nothing
// to show; pressing panic again brings it back at its old place and size.
import AppKit

extension NSWindow {
    private static var beforePanic: [ObjectIdentifier: (frame: NSRect, minSize: NSSize, contentMinSize: NSSize, autosave: NSWindow.FrameAutosaveName)] = [:]

    func shrinkAndMiniaturize() {
        if NSWindow.beforePanic[ObjectIdentifier(self)] == nil {
            NSWindow.beforePanic[ObjectIdentifier(self)] = (frame, minSize, contentMinSize, frameAutosaveName)
        }
        setFrameAutosaveName("")   // a quit while hidden must not save the 1×1 frame
        minSize = NSSize(width: 1, height: 1)
        contentMinSize = NSSize(width: 1, height: 1)
        setFrame(NSRect(x: frame.minX, y: frame.maxY - 1, width: 1, height: 1), display: true, animate: false)
        miniaturize(nil)
    }

    func deminiaturizeToFormerSize() {
        deminiaturize(nil)
        guard let b = NSWindow.beforePanic.removeValue(forKey: ObjectIdentifier(self)) else { return }
        minSize = b.minSize
        contentMinSize = b.contentMinSize
        setFrame(b.frame, display: true, animate: false)
        if !b.autosave.isEmpty { setFrameAutosaveName(b.autosave) }
    }
}
