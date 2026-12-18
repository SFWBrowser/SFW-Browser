// The browser's own download manager and the Downloads page (sfwb://downloads). With Fast Downloads on, the downloads
// WebKit starts go to aria2 instead, and the page lists those too.
import Cocoa
import WebKit

/// Where downloads land.
var downloadsFolder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]

final class Downloads: NSObject, WKDownloadDelegate, WKScriptMessageHandler {
    static let shared = Downloads()
    final class Item {
        var name: String; var dest: URL?; var state = "Downloading"
        var progress: Progress?
        init(name: String) { self.name = name }
    }
    private(set) var items: [Item] = []
    private var byDownload: [ObjectIdentifier: Item] = [:]
    private var observers: [NSKeyValueObservation] = []
    private var pending = false

    /// A download WebKit started. `url`: where it ended up after redirects, when known.
    func track(_ d: WKDownload, url: URL? = nil) {
        if FastDownloads.shared.take(d, url: url) { return }
        d.delegate = self
        let item = Item(name: d.originalRequest?.url?.lastPathComponent ?? "download")
        item.progress = d.progress
        items.append(item)
        byDownload[ObjectIdentifier(d)] = item
        observers.append(d.progress.observe(\.fractionCompleted) { [weak self] _, _ in self?.changed() })
        changed()
    }
    func download(_ d: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = downloadsFolder
        let base = (suggestedFilename as NSString).deletingPathExtension, ext = (suggestedFilename as NSString).pathExtension
        var dest = dir.appendingPathComponent(suggestedFilename), n = 1
        while FileManager.default.fileExists(atPath: dest.path) {
            dest = dir.appendingPathComponent(ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)"); n += 1
        }
        if let item = byDownload[ObjectIdentifier(d)] { item.dest = dest; item.name = dest.lastPathComponent }
        changed()
        completionHandler(dest)
    }
    func downloadDidFinish(_ d: WKDownload) { byDownload[ObjectIdentifier(d)]?.state = "Done"; changed() }
    func download(_ d: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        byDownload[ObjectIdentifier(d)]?.state = "Failed"; changed()
    }
    // Coalesce progress updates into at most a few page refreshes a second.
    private func changed() {
        guard !pending else { return }
        pending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            self.pending = false
            NotificationCenter.default.post(name: .sfwbDownloads, object: nil)
        }
    }
    // The downloads page asks to show a file (by its index in the list, never a path), the folder, or to pause, resume,
    // cancel or show an aria2 download (by its id).
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        // Only the browser's own pages (loaded with an sfwb:// base URL) may ask; websites can't get that origin.
        guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == "sfwb", let body = m.body as? [String: Any] else { return }
        if let i = body["reveal"] as? Int, items.indices.contains(i), let d = items[i].dest {
            NSWorkspace.shared.activateFileViewerSelecting([d])
        } else if body["folder"] != nil {
            NSWorkspace.shared.open(downloadsFolder)
        } else if let op = body["fd"] as? String, ["pause", "resume", "cancel", "reveal"].contains(op), let id = body["id"] as? String {
            FastDownloads.shared.call(op, ["id": id]) { _, _ in }
        }
    }
    func rows() -> String {
        let rows = items.enumerated().reversed().map { i, it -> String in
            let status = it.state == "Downloading" ? "\(Int((it.progress?.fractionCompleted ?? 0) * 100))%" : it.state
            return "<a onclick='webkit.messageHandlers.sfwb.postMessage({reveal:\(i)})'><span class=n>\(esc(it.name))</span><span class=s>\(status)</span></a>"
        }.joined()
        let all = FastDownloads.shared.rows() + rows
        return all.isEmpty ? "<p class=empty>No downloads yet.</p>" : all
    }
    func html() -> String {
        """
        <!doctype html><html><head><meta charset=utf-8><title>\(downloadsTitle)</title><style>
        :root { color-scheme: light dark; }
        body { font: 13px -apple-system, system-ui; margin: 0 auto; max-width: 760px; padding: 24px; }
        h1 { font-size: 15px; display: flex; justify-content: space-between; align-items: center; }
        button { font: inherit; }
        a, .fd { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 6px 8px; border-radius: 6px; cursor: default; }
        a:hover, .fd:hover { background: #8882; } .n { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
        .s { opacity: .6; } .empty { opacity: .6; }
        .fd button { font-size: 12px; } .fd progress { flex-basis: 100%; height: 4px; }
        </style></head><body>
        <h1>Downloads <button onclick='webkit.messageHandlers.sfwb.postMessage({folder:1})'>Open Downloads Folder</button></h1>
        <div id=list>\(rows())</div></body></html>
        """
    }
}
