// Draws the app icon (icon.png, 1024 px): a translucent browser window, its toolbar a thin line at the top.
// Run: swift make-icon.swift; build.sh turns it into AppIcon.icns, electron-builder uses the PNG.
import AppKit

let size = 1024.0
let img = NSImage(size: NSSize(width: size, height: size), flipped: false) { _ in
    // Background: macOS icon grid, 824 px rounded square centred, deep teal to ink.
    let bg = NSBezierPath(roundedRect: NSRect(x: 100, y: 100, width: 824, height: 824), xRadius: 185, yRadius: 185)
    NSGradient(colors: [NSColor(calibratedRed: 0.07, green: 0.36, blue: 0.40, alpha: 1),
                        NSColor(calibratedRed: 0.04, green: 0.10, blue: 0.16, alpha: 1)])!.draw(in: bg, angle: -70)
    // Back window, faint and offset: the page behind.
    NSColor(white: 1, alpha: 0.16).setFill()
    NSBezierPath(roundedRect: NSRect(x: 300, y: 330, width: 470, height: 380), xRadius: 46, yRadius: 46).fill()
    // Front window: translucent glass with a solid top bar.
    let front = NSRect(x: 230, y: 250, width: 500, height: 400)
    NSColor(white: 1, alpha: 0.38).setFill()
    NSBezierPath(roundedRect: front, xRadius: 50, yRadius: 50).fill()
    NSColor(white: 1, alpha: 0.95).setFill()
    NSBezierPath(roundedRect: NSRect(x: front.minX + 50, y: front.maxY - 62, width: front.width - 100, height: 22), xRadius: 11, yRadius: 11).fill()
    return true
}
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "icon.png"))
