// The browser's bookmarks: a tree in order, with the bookmarks bar and Other Bookmarks at its root, saved as bookmarks.json.
import Foundation

extension Notification.Name { static let sfwbBookmarks = Notification.Name("sfwbBookmarks") }

final class BookmarkNode: Codable {
    var id = UUID()
    var title: String
    var url: String?                  // nil for a folder
    var children: [BookmarkNode]?     // nil for a link
    var date = Date()
    var isFolder: Bool { children != nil }
    init(title: String, url: String) { self.title = title; self.url = url }
    init(folder title: String) { self.title = title; children = [] }
    /// The links in and under this folder, in order.
    var links: [BookmarkNode] { children.map { $0.flatMap { $0.isFolder ? $0.links : [$0] } } ?? [] }
    func contains(_ n: BookmarkNode) -> Bool { children?.contains { $0 === n || $0.contains(n) } ?? false }
}

final class Bookmarks {
    static let shared = Bookmarks(file: supportDir.appendingPathComponent("bookmarks.json"))
    private(set) var bar = BookmarkNode(folder: "Bookmarks Bar"), other = BookmarkNode(folder: "Other Bookmarks")
    var roots: [BookmarkNode] { [bar, other] }
    private struct Store: Codable { var bar: BookmarkNode; var other: BookmarkNode }
    private struct OldEntry: Codable { var title: String; var url: String; var folder: String; var date: Date }
    private let file: URL
    static let queue = DispatchQueue(label: "sfwb.bookmarks")

    init(file: URL) {
        self.file = file
        guard let d = try? Data(contentsOf: file) else { return }
        if let s = try? JSONDecoder().decode(Store.self, from: d) {
            bar = s.bar; other = s.other
        } else if let old = try? JSONDecoder().decode([OldEntry].self, from: d) {
            // The first format was a flat list with folder paths ("Chrome/Work"). Everything goes on the bar in the same
            // order, in the same folders; the old file is kept beside it.
            try? d.write(to: file.deletingLastPathComponent().appendingPathComponent("bookmarks-v1.json"))
            for e in old {
                let n = BookmarkNode(title: e.title, url: e.url)
                n.date = e.date
                folder(path: e.folder).children!.append(n)
            }
            save()
        }
    }

    var links: [BookmarkNode] { bar.links + other.links }
    func find(url: String) -> BookmarkNode? { links.first { $0.url == url } }
    func node(id: UUID) -> BookmarkNode? {
        func walk(_ n: BookmarkNode) -> BookmarkNode? { n.id == id ? n : n.children?.lazy.compactMap(walk).first }
        return roots.lazy.compactMap(walk).first
    }
    func parent(of n: BookmarkNode) -> BookmarkNode? {
        func walk(_ f: BookmarkNode) -> BookmarkNode? {
            guard let c = f.children else { return nil }
            return c.contains { $0 === n } ? f : c.lazy.compactMap(walk).first
        }
        return roots.lazy.compactMap(walk).first
    }
    /// Every folder, depth first, with its depth: for folder pickers.
    var folders: [(node: BookmarkNode, depth: Int)] {
        func walk(_ f: BookmarkNode, _ d: Int) -> [(node: BookmarkNode, depth: Int)] {
            [(f, d)] + (f.children ?? []).filter(\.isFolder).flatMap { walk($0, d + 1) }
        }
        return roots.flatMap { walk($0, 0) }
    }
    /// The folder at a "/"-separated path on the bar, made where missing.
    func folder(path: String) -> BookmarkNode {
        var f = bar
        for name in path.split(separator: "/").map(String.init) {
            if let sub = f.children!.first(where: { $0.isFolder && $0.title == name }) { f = sub; continue }
            let sub = BookmarkNode(folder: name)
            f.children!.append(sub)
            f = sub
        }
        return f
    }

    // MARK: changes (each one saves and tells the windows)

    func insert(_ n: BookmarkNode, into folder: BookmarkNode, at index: Int? = nil) {
        folder.children!.insert(n, at: min(index ?? .max, folder.children!.count))
        changed()
    }
    @discardableResult
    func add(title: String, url: String, to folder: BookmarkNode? = nil, at index: Int? = nil) -> BookmarkNode {
        let n = BookmarkNode(title: title.isEmpty ? url : title, url: url)
        insert(n, into: folder ?? bar, at: index)
        return n
    }
    @discardableResult
    func addFolder(_ title: String, to folder: BookmarkNode, at index: Int? = nil) -> BookmarkNode {
        let n = BookmarkNode(folder: title.isEmpty ? "New Folder" : title)
        insert(n, into: folder, at: index)
        return n
    }
    /// Moves a node into a folder, before the item now at `index`. False when it can't go there (a root, or into itself).
    @discardableResult
    func move(_ n: BookmarkNode, to folder: BookmarkNode, at index: Int? = nil) -> Bool {
        guard folder.isFolder, n !== folder, !n.contains(folder), let p = parent(of: n), let i = p.children!.firstIndex(where: { $0 === n })
        else { return false }
        var at = min(index ?? .max, folder.children!.count)
        if p === folder { if at > i { at -= 1 }; if at == i { return true } }
        p.children!.remove(at: i)
        folder.children!.insert(n, at: min(at, folder.children!.count))
        changed()
        return true
    }
    /// Removes a node, returning where it was so it can be put back.
    @discardableResult
    func remove(_ n: BookmarkNode) -> (parent: BookmarkNode, index: Int)? {
        guard let p = parent(of: n), let i = p.children!.firstIndex(where: { $0 === n }) else { return nil }
        p.children!.remove(at: i)
        changed()
        return (p, i)
    }
    /// After a node's title or address was edited in place.
    func changed() {
        save()
        NotificationCenter.default.post(name: .sfwbBookmarks, object: nil)
    }
    /// Bookmarks from another browser go into a folder named after it on the bar, keeping their folders. Known addresses are skipped.
    func add(_ imported: [ImportedBookmark], from browser: String) -> Int {
        var have = Set(links.compactMap(\.url)), n = 0
        for b in imported where !have.contains(b.url) {
            folder(path: b.folder.isEmpty ? browser : "\(browser)/\(b.folder)").children!.append(BookmarkNode(title: b.title, url: b.url))
            have.insert(b.url)
            n += 1
        }
        changed()
        return n
    }
    private func save() {
        guard let d = try? JSONEncoder().encode(Store(bar: bar, other: other)) else { return }
        let f = file
        Bookmarks.queue.async { try? d.write(to: f, options: .atomic) }
    }
}
