// Checks the bookmark tree: migration from the flat list, order, moves, import. See tests/run-bookmarks-test.sh.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
let supportDir = URL(fileURLWithPath: CommandLine.arguments[1])
let file = supportDir.appendingPathComponent("bookmarks.json")
func flush() { Bookmarks.queue.sync {} }
func titles(_ f: BookmarkNode) -> [String] { f.children!.map(\.title) }

// Version 1: a flat list with folder paths.
let old = """
[{"title":"A","url":"https://a.test/","folder":"","date":0},
 {"title":"W1","url":"https://w1.test/","folder":"Chrome/Work","date":0},
 {"title":"B","url":"https://b.test/","folder":"","date":0},
 {"title":"W2","url":"https://w2.test/","folder":"Chrome/Work","date":0},
 {"title":"V","url":"https://v.test/","folder":"Chrome/Work/Video","date":0}]
"""
try! old.write(to: file, atomically: true, encoding: .utf8)
var b = Bookmarks(file: file)
flush()
check(titles(b.bar) == ["A", "Chrome", "B"], "migrated bar keeps order: \(titles(b.bar))")
let work = b.folder(path: "Chrome/Work")
check(titles(work) == ["W1", "W2", "Video"], "migrated folder: \(titles(work))")
check(b.links.count == 5, "no bookmark lost")
check(FileManager.default.fileExists(atPath: supportDir.appendingPathComponent("bookmarks-v1.json").path), "old file kept")

// Reloads the new format.
b = Bookmarks(file: file)
check(titles(b.bar) == ["A", "Chrome", "B"] && b.links.map(\.title) == ["A", "W1", "W2", "V", "B"], "reloads the tree")

// Moves within a folder, between folders, and refusals.
let a = b.bar.children![0], bb = b.bar.children![2], chrome = b.bar.children![1]
check(b.move(a, to: b.bar, at: 3) && titles(b.bar) == ["Chrome", "B", "A"], "move to the end")
check(b.move(a, to: b.bar, at: 0) && titles(b.bar) == ["A", "Chrome", "B"], "move to the front")
check(b.move(bb, to: b.bar, at: 1) && titles(b.bar) == ["A", "B", "Chrome"], "move before a sibling")
check(b.move(a, to: b.folder(path: "Chrome/Work"), at: 1) && titles(b.folder(path: "Chrome/Work")) == ["W1", "A", "W2", "Video"], "move into a folder at an index")
check(!b.move(chrome, to: b.folder(path: "Chrome/Work/Video")), "a folder can't go into itself")
check(!b.move(b.bar, to: b.other), "a root can't move")
check(b.move(chrome, to: b.other) && titles(b.other) == ["Chrome"] && titles(b.bar) == ["B"], "move a folder to Other Bookmarks")

// Remove and put back.
let w2 = b.find(url: "https://w2.test/")!
let was = b.remove(w2)!
check(b.find(url: "https://w2.test/") == nil, "removed")
b.insert(w2, into: was.parent, at: was.index)
check(titles(b.parent(of: w2)!) == ["W1", "A", "W2", "Video"], "undo puts it back in place")

// New bookmarks and folders.
let f = b.addFolder("News", to: b.bar, at: 0)
b.add(title: "", url: "https://n.test/", to: f)
check(titles(b.bar) == ["News", "B"] && f.children!.first?.title == "https://n.test/", "add folder and link")
check(b.folders.map { "\($0.depth)\($0.node.title)" } == ["0Bookmarks Bar", "1News", "0Other Bookmarks", "1Chrome", "2Work", "3Video"], "folder list")

// Import: into a folder named after the browser, known addresses skipped.
let n = b.add([ImportedBookmark(title: "B again", url: "https://b.test/", folder: ""),
               ImportedBookmark(title: "S", url: "https://s.test/", folder: "Favorites")], from: "Safari")
check(n == 1 && titles(b.folder(path: "Safari/Favorites")) == ["S"], "import")
flush()
check(Bookmarks(file: file).links.count == b.links.count, "saved")

// Saves come out in order, the last one written: a burst of changes ends with the last state on disk.
for i in 0..<50 { b.add(title: "Burst \(i)", url: "https://burst\(i).test/") }
flush()
check(Bookmarks(file: file).links.count == b.links.count, "the last of many quick saves is on disk")

// A damaged file (cut short) is set aside before anything can overwrite it, not lost at the next save.
let good = try! Data(contentsOf: file)
try! good.prefix(good.count - 10).write(to: file)
b = Bookmarks(file: file)
check(b.links.isEmpty, "a damaged file loads as empty")
let kept = (try! FileManager.default.contentsOfDirectory(atPath: supportDir.path)).filter { $0.hasPrefix("bookmarks.json.corrupt-") }
check(kept.count == 1, "the damaged file is kept aside: \(kept)")
b.add(title: "After", url: "https://after.test/")
flush()
check(kept.first.map { (try? Data(contentsOf: supportDir.appendingPathComponent($0))) == good.prefix(good.count - 10) } == true,
      "the kept file is untouched by the next save")

print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
