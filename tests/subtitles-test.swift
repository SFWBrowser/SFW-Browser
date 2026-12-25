// Checks the opaque subtitle copy without a browser: page CSS px to screen points, reading what subs.js sends, fonts,
// and drawing. See tests/run-subtitles-test.sh.
import Cocoa
import WebKit

// Stand-ins for what subtitles.swift uses from main.swift.
let defaults = UserDefaults(suiteName: "sfwb-subtitles-test")!
final class BrowserController { var window: NSWindow?; var tabs: [WKWebView] = []; var web: WKWebView { tabs[0] }; var cover: WKWebView?; var wantedAlpha = 0.5 }
final class AppDelegate: NSObject, NSApplicationDelegate { var panicked = false }

var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
final class Flipped: NSView { override var isFlipped: Bool { true } }
_ = NSApplication.shared

// A 400x300 window at (100, 200) on screen; the page view sits 10 pt from the left and fills the rest below a 20 pt bar.
let w = NSWindow(contentRect: NSRect(x: 100, y: 200, width: 400, height: 300), styleMask: [.borderless], backing: .buffered, defer: true)
let page = Flipped(frame: NSRect(x: 10, y: 0, width: 390, height: 280))
w.contentView!.addSubview(page)
// CSS (20, 30, 100x10) at 1x: x = 100 + 10 + 20; its top is 30 below the view's top (window y 280), so its bottom is
// 280 - 30 - 10 = 240 up from the window's bottom.
var r = OpaqueSubtitles.screenRect(css: CGRect(x: 20, y: 30, width: 100, height: 10), scale: 1, in: page)
check(r == NSRect(x: 130, y: 440, width: 100, height: 10), "page px to screen points: \(r)")
r = OpaqueSubtitles.screenRect(css: CGRect(x: 20, y: 30, width: 100, height: 10), scale: 1.5, in: page)
check(r == NSRect(x: 140, y: 420, width: 150, height: 15), "with zoom 1.5: \(r)")
let plain = NSView(frame: page.frame)   // not flipped: same result
w.contentView!.addSubview(plain)
check(OpaqueSubtitles.screenRect(css: CGRect(x: 20, y: 30, width: 100, height: 10), scale: 1, in: plain) == NSRect(x: 130, y: 440, width: 100, height: 10),
      "an unflipped view gives the same place")

// What subs.js sends.
let good: [String: Any] = ["text": "Hello", "x": 10, "y": 20, "w": 50, "h": 18, "font": ["size": 16, "weight": 700, "italic": false, "family": "Arial, sans-serif"],
                           "color": [255, 255, 0, 1], "shadows": [[1, 1, 2, 0, 0, 0, 1], [1, 2]], "bg": [8, 8, 8, 0.75], "bgRect": [6, 20, 58, 18],
                           "radius": 4, "clip": [0, 0, 40, 40]]
let l = SubtitleLine(good)
check(l?.text == "Hello" && l?.rect == CGRect(x: 10, y: 20, width: 50, height: 18) && l?.size == 16 && l?.weight == 700, "reads a line")
check(l?.shadows.count == 1 && l?.bg == [8, 8, 8, 0.75] && l?.bgRect == CGRect(x: 6, y: 20, width: 58, height: 18) && l?.clip == CGRect(x: 0, y: 0, width: 40, height: 40),
      "keeps well-formed shadows, background and clip; drops a malformed shadow")
var bad = good; bad["x"] = Double.nan
check(SubtitleLine(bad) == nil, "refuses a line with a non-number place")
bad = good; bad["text"] = ""
check(SubtitleLine(bad) == nil, "refuses a line without text")
bad = good; bad["font"] = ["size": 1e9]; bad["text"] = String(repeating: "x", count: 5000)
check(SubtitleLine(bad).map { $0.size == 400 && $0.text.count == 500 } == true, "caps the font size and the text length")
check(SubtitleLine(good)!.font(1).familyName == "Arial", "the first installed family of the CSS list: \(SubtitleLine(good)!.font(1).familyName ?? "")")
var sys = good; sys["font"] = ["size": 16, "family": "\"YouTube Noto\", sans-serif"]
check(SubtitleLine(sys)!.font(2).pointSize == 32, "a missing web font falls back to the system font, scaled")

// Drawing: the background is painted, clipped, at the line's place in the panel.
let v = SubtitleView(frame: NSRect(x: 0, y: 0, width: 100, height: 60))
v.lines = [l!]; v.scale = 1; v.origin = .zero
let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds)!
v.cacheDisplay(in: v.bounds, to: rep)
let k = CGFloat(rep.pixelsWide) / v.bounds.width
func px(_ x: CGFloat, _ y: CGFloat) -> NSColor { rep.colorAt(x: Int(x * k), y: Int(y * k))! }
check(px(8, 36).alphaComponent > 0.7 && px(8, 36).redComponent < 0.1, "background drawn under the text")
check(px(50, 30).alphaComponent == 0, "nothing drawn outside the clip")
check(px(90, 10).alphaComponent == 0, "nor around the line")

print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
