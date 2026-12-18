// The files the browser keeps its data in.
import Foundation

/// Reads one of the browser's files with `decode`; nil when it doesn't exist. A file that exists but can't be read that
/// way (cut short by a crash, damaged by a sync tool) is renamed to <name>.corrupt-<date> first, so the next save can't
/// overwrite what may still be recovered from it, and the rename is logged.
func readKept<T>(_ file: URL, _ decode: (Data) throws -> T?) -> T? {
    guard let d = try? Data(contentsOf: file) else { return nil }
    if let v = try? decode(d) { return v }
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyyMMdd-HHmmss"
    let kept = file.deletingLastPathComponent().appendingPathComponent(file.lastPathComponent + ".corrupt-" + f.string(from: Date()))
    do {
        try FileManager.default.moveItem(at: file, to: kept)
        NSLog("%@ couldn't be read: kept as %@", file.lastPathComponent, kept.lastPathComponent)
    } catch {
        NSLog("%@ couldn't be read, nor kept aside: %@", file.lastPathComponent, error.localizedDescription)
    }
    return nil
}
