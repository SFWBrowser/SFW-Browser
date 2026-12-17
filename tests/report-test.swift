// Checks Report a Problem: the GitHub issue address, the JSON body, and sending to a local stub. See tests/run-report-test.sh.
import Foundation
// vpn.swift and dns.swift come along: reports take the pages' route, held while the VPN is chosen but down.
let defaults = UserDefaults(suiteName: "sfwb-report-test")!
let supportDir = URL(fileURLWithPath: NSTemporaryDirectory())
defaults.set("off", forKey: "vpn")

var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }
let stub = CommandLine.arguments[1]

// The JSON body: email and page only when given, the honeypot always empty.
func json(_ d: Data) -> [String: String] { (try? JSONSerialization.jsonObject(with: d)) as? [String: String] ?? [:] }
let page = URL(string: "https://example.com/watch?v=1")!
let full = json(Report.body(message: "The video stutters", email: "me@example.com", page: page))
check(full == ["message": "The video stutters", "email": "me@example.com", "source": "app", "version": Report.version,
               "os": Report.os, "page": "https://example.com/watch?v=1", "website": ""], "body with email and page: \(full)")
let bare = json(Report.body(message: "The video stutters", email: "", page: nil))
check(bare["email"] == nil && bare["page"] == nil && bare["website"] == "" && bare["source"] == "app" && bare.count == 5, "body without them: \(bare)")
check(Report.os.hasPrefix("macOS ") && (Report.os.hasSuffix(" arm64") || Report.os.hasSuffix(" x86_64")), "os: \(Report.os)")
check(Report.emailOK("") && Report.emailOK("a@b.co") && !Report.emailOK("a@b") && !Report.emailOK("a b@c.de"), "email check")

// The GitHub address: the form's fields, encoded.
func query(_ u: URL) -> [String: String] {
    Dictionary(URLComponents(url: u, resolvingAgainstBaseURL: false)!.queryItems!.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
}
let msg = "Pages go blank & sound stops.\nSteps: open a video, press ⌘F; 100% of the time. Emoji 🦎 too."
let u = Report.githubURL(message: msg, version: "0.4.0", os: "macOS 26.2 arm64")
let q = query(u)
check(u.absoluteString.hasPrefix("https://github.com/SFWBrowser/SFW-Browser/issues/new?template=problem.yml&title="), "issue form address: \(u.absoluteString.prefix(70))")
check(q["what"] == msg && q["version"] == "0.4.0" && q["os"] == "macOS 26.2 arm64" && q["source"] == "app" && q["template"] == "problem.yml", "fields round-trip")
check(q["title"] == "Pages go blank & sound stops. Steps: open a video, press ⌘F;", "title: first 60 characters on one line: \(q["title"]!)")
check(!u.absoluteString.contains("&sound") && !u.absoluteString.contains(" "), "& and spaces encoded")
let long = String(repeating: "Ünïcode 🦎 and plain words. ", count: 800)
let lu = Report.githubURL(message: long, version: "0.4.0", os: "macOS 26.2 arm64")
let lq = query(lu)
check(lu.absoluteString.count <= Report.maxURL && lu.absoluteString.count > Report.maxURL - 200, "long message trimmed to \(lu.absoluteString.count) characters")
check(lq["what"]!.hasSuffix("…") && long.hasPrefix(String(lq["what"]!.dropLast())), "trimmed message is a prefix with …")
check(lq["version"] == "0.4.0" && lq["source"] == "app", "fields after the message survive trimming")

// Sending, against the stub. Never the real service.
func why(_ o: Report.Outcome?) -> String { if case .failed(let s)? = o { return s }; return "" }
func send(_ path: String) -> Report.Outcome {
    Report.endpoint = URL(string: stub + path)!
    var result: Report.Outcome?
    Report.send(Report.body(message: "The video stutters", email: "", page: nil)) { result = $0 }
    let end = Date().addingTimeInterval(20)
    while result == nil && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    return result ?? .failed("no answer")
}
check(send("/ok") == .sent, "200 {ok:true}: sent (the stub checked the JSON and Content-Type)")
let mail = send("/mail")
check(why(mail).contains("isn't set up"), "503 mail-not-configured: \(mail)")
let busy = send("/busy")
check(why(busy).contains("Too many reports"), "429 rate-limited: \(busy)")
let capped = send("/full")
check(why(capped).contains("busy today"), "429 busy (daily cap): \(capped)")
let gone = send("/nothing-here")
check(why(gone).contains("error 404"), "other status: \(gone)")
Report.endpoint = URL(string: "http://127.0.0.1:9/api/report")!   // nothing listens there
var down: Report.Outcome?
Report.send(Data("{}".utf8)) { down = $0 }
while down == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
check(why(down).contains("couldn't be reached"), "network failure: \(down!)")
check(Report.reason(status: 0, error: nil, timedOut: true).contains("in time"), "timeout wording")

// VPN chosen but not connected: nothing goes out without it (local addresses stay direct, as for pages).
if NetworkRoute.supported {
    defaults.set("warp", forKey: "vpn")
    Report.endpoint = URL(string: "https://sfwbrowser.vercel.app/api/report")!
    var held: Report.Outcome?
    Report.send(Data("{}".utf8)) { held = $0 }
    while held == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    check(held == .failed(Report.held), "held while the VPN is down: \(held!)")
    check(send("/ok") == .sent, "a local address still goes direct while the VPN is down")
    defaults.removePersistentDomain(forName: "sfwb-report-test")
}

print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
