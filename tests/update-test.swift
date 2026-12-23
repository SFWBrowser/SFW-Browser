// Checks automatic updates against a local server. Two roles: the test itself, and (when it runs from the little app
// run-update-test.sh makes) the app that gets updated, which logs the version it runs as. No window, nothing in the Dock.
import Cocoa
import CryptoKit
let config = Bundle.main.object(forInfoDictionaryKey: "SFWBTest") as? String   // the test's folder, in the app's Info.plist
let T = URL(fileURLWithPath: config ?? CommandLine.arguments[1])
let defaults = UserDefaults(suiteName: "sfwb-update-test")!
let supportDir = T.appendingPathComponent("support")
defaults.set("off", forKey: "vpn")
let safariUA = "SFWB-Test-UA", downloadsTitle = "Downloads"   // these too: what the files under test use from main.swift
func esc(_ s: String) -> String { s }
extension Notification.Name { static let sfwbDownloads = Notification.Name("sfwbDownloads") }
final class SettingsController: NSWindowController { static let shared = SettingsController() }
setvbuf(stdout, nil, _IONBF, 0)
let base = URL(string: "http://127.0.0.1:" + (try! String(contentsOf: T.appendingPathComponent("port"), encoding: .utf8)))!
let U = Updates.shared
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
func text(_ name: String) -> String { (try? String(contentsOf: T.appendingPathComponent(name), encoding: .utf8)) ?? "" }
func spin(_ s: Double) { RunLoop.main.run(until: Date().addingTimeInterval(s)) }
Updates.base = base
VideoDownloader.route = { .direct }

if config != nil {   // the app
    Updates.key = text("key")
    func log(_ s: String) { let h = try! FileHandle(forWritingTo: T.appendingPathComponent("log")); h.seekToEndOfFile(); h.write(Data((s + "\n").utf8)); h.closeFile() }
    let mode = text("mode")
    if Updates.installAtLaunch() { log("installs \(Updates.current)"); exit(0) }
    log("runs \(Updates.current)")
    if mode == "busy" { U.mayRestart = { false } }
    DispatchQueue.main.async { U.start() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { log("ends \(Updates.current) \(U.status)"); exit(0) }
    app.run()
}

var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
func wait(_ s: Double = 20, _ ok: () -> Bool) -> Bool { let end = Date().addingTimeInterval(s); while Date() < end { if ok() { return true }; spin(0.05) }; return ok() }
typealias M = UpdateManifest
check(M.newer("0.6.1", than: "0.6.0") && M.newer("0.10.0", than: "0.9.9") && M.newer("0.6.1", than: "0.6.1-test") && !M.newer("0.6.1", than: "0.6.1")
    && !M.newer("0.6.0", than: "0.6.1-test") && !M.newer("0.6.1-test", than: "0.6.1"), "versions in order")

let key = Curve25519.Signing.PrivateKey(), www = T.appendingPathComponent("www")
let pub = key.publicKey.rawRepresentation.base64EncodedString()
Updates.key = pub
try! pub.write(to: T.appendingPathComponent("key"), atomically: true, encoding: .utf8)
/// Publishes `zip` as version `v`, signed with `by`.
func publish(_ v: String, _ zip: String, sha: String? = nil, by: Curve25519.Signing.PrivateKey = key, tamper: Bool = false) {
    let f = www.appendingPathComponent(zip), size = try! Data(contentsOf: f).count
    let m = "{\"version\":\"\(v)\",\"files\":{\"mac\":{\"name\":\"\(zip)\",\"size\":\(size),\"sha256\":\"\(sha ?? VideoDownloader.sha256(f)!)\"}}}"
    let sig = try! by.signature(for: Data(m.utf8)).base64EncodedString()
    let out = try! JSONSerialization.data(withJSONObject: ["signed": tamper ? m.replacingOccurrences(of: v, with: "9.9.9") : m, "signature": sig])
    try! out.write(to: www.appendingPathComponent("update.json"))
}
func settled() -> Updates.State { spin(0.05); U.check(); _ = wait { switch U.state { case .checking, .downloading, .idle: return false; default: return true } }; return U.state }
func failed(_ s: Updates.State, _ word: String) -> Bool { if case .failed(let w) = s { return w.contains(word) && Updates.waiting == nil }; return false }

// The checks, without installing.
Updates.current = "1.0.0"
Updates.app = T.appendingPathComponent("none.app")
VideoDownloader.route = { .held }
U.check()
check(U.state == .held && !text("requests").contains("update.json"), "held VPN: nothing is asked")
VideoDownloader.route = { .direct }
check(settled() == .latest, "no update.json yet: nothing to update")
publish("1.0.1", "good.zip", by: Curve25519.Signing.PrivateKey())
check(failed(settled(), "signed"), "signed with another key: refused")
publish("1.0.1", "good.zip", tamper: true)
check(failed(settled(), "signed"), "changed after signing: refused")
publish("1.0.0", "good.zip")
check(settled() == .latest, "the same version: nothing to do")
publish("0.9.0", "good.zip")
check(settled() == .latest, "an older one: nothing to do")
check(!text("requests").contains(".zip"), "none of those downloaded anything")
publish("1.0.1", "good.zip", sha: String(repeating: "0", count: 64))
check(failed(settled(), "checks"), "another checksum: deleted")
publish("1.0.1", "broken.zip")
check(failed(settled(), "checks"), "an app whose signature is broken: deleted")
publish("1.0.2", "good.zip")
check(failed(settled(), "checks"), "an app of another version than it says: deleted")

// The app updates itself. It is started and starts itself again through LaunchServices, as when a user opens it.
let host = T.appendingPathComponent("Apps/SFW Browser.app"), fm = FileManager.default
func run(_ mode: String, old: Bool = true) {
    if old { try? fm.removeItem(at: host); try! fm.copyItem(at: T.appendingPathComponent("old/SFW Browser.app"), to: host) }
    try! mode.write(to: T.appendingPathComponent("mode"), atomically: true, encoding: .utf8)
    try! "".write(to: T.appendingPathComponent("log"), atomically: true, encoding: .utf8)
    spin(1)   // the last run has quit, but LaunchServices may not know yet
    let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/open"); p.arguments = ["-g", host.path]; try! p.run(); p.waitUntilExit()
}
func ended(_ v: String) -> Bool { wait(25) { text("log").contains("ends \(v)") } }
defaults.removeObject(forKey: "updateTried")
publish("1.0.1", "good.zip")
run("")
check(ended("1.0.1") && text("log").hasPrefix("runs 1.0.0\nruns 1.0.1\n"), "found at launch: installed, and opened again\n\(text("log"))")
check(!fm.fileExists(atPath: supportDir.appendingPathComponent("update").path), "nothing left behind")
run("busy")
check(ended("1.0.0") && text("log").contains("1.0.1 is ready"), "in use: it waits\n\(text("log"))")
run("busy", old: false)
check(ended("1.0.1") && text("log").hasPrefix("installs 1.0.0\nruns 1.0.1\n"), "and goes in at the next launch, before anything opens\n\(text("log"))")
// A folder the app can't change.
defaults.removeObject(forKey: "updateTried")
run("busy")
_ = ended("1.0.0")
try! fm.setAttributes([.posixPermissions: 0o555], ofItemAtPath: host.deletingLastPathComponent().path)
run("busy", old: false)
check(ended("1.0.0") && text("log").hasPrefix("runs 1.0.0\n"), "can't be replaced: the browser opens as it was (tried \(defaults.string(forKey: "updateTried") ?? "-"))\n\(text("log"))")
run("", old: false)
check(ended("1.0.0") && text("log").hasPrefix("runs 1.0.0\nends"), "and isn't tried again by itself\n\(text("log"))")
try! fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: host.deletingLastPathComponent().path)
defaults.removePersistentDomain(forName: "sfwb-update-test")
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
