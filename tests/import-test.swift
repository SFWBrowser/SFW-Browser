// swiftc ../import.swift import-test.swift -o /tmp/import-test && /tmp/import-test <fixture home>   (see tests/run-import-test.sh)
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }

let home = URL(fileURLWithPath: CommandLine.arguments[1])
let all = BrowserSource.discover(home: home)
check(all.map(\.name) == ["Chrome (Personal)", "Chrome (Work)", "Zen", "Safari"], "discovers profiles: \(all.map(\.name))")

let chrome = all[0].read(Set(DataKind.allCases), chromiumPassword: Data("testpass".utf8))
check(chrome.problems.isEmpty, "chrome reads without problems \(chrome.problems)")
check(chrome.bookmarks.map(\.url) == ["https://example.com/", "https://tube.test/"], "chrome bookmarks")
check(chrome.bookmarks.last?.folder == "Bookmarks bar/Video", "chrome bookmark folder")
check(chrome.history.map(\.url) == ["https://example.com/"], "chrome history skips hidden")
check(abs(chrome.history[0].date.timeIntervalSince1970 - 1_700_000_000) < 1, "chrome history date")
check(chrome.cookies.count == 1 && chrome.cookies[0].value == "secret-session", "chrome cookie decrypted, hash prefix dropped, expired skipped")
check(chrome.cookies.first?.isHTTPOnly == true && chrome.cookies.first?.isSecure == true, "chrome cookie flags")
check(chrome.logins == [ImportedLogin(url: "https://example.com/login", username: "alice", password: "pa,ss\"word")], "chrome password decrypted")

let wrong = all[0].read([.cookies], chromiumPassword: Data("nope".utf8))
check(wrong.cookies.isEmpty, "wrong key yields no garbage cookies")

let zen = all[2].read(Set(DataKind.allCases))
check(zen.bookmarks.map(\.title) == ["Zen bookmark"] && zen.bookmarks[0].folder == "toolbar", "zen bookmarks")
check(zen.history.first?.title == "Zen page", "zen history")
check(zen.cookies.first?.value == "zv" && zen.cookies.first?.sameSitePolicy == .sameSiteStrict, "zen cookie (ms expiry, strict)")
check(all[2].unsupported(.passwords) != nil, "zen passwords point to CSV")

let safari = all[3].read([.bookmarks, .history, .cookies])
check(safari.bookmarks.map(\.title) == ["Apple"] && safari.bookmarks[0].folder == "Favorites", "safari bookmarks")
check(safari.history.first?.url == "https://apple.test/", "safari history")
check(safari.cookies.map(\.value) == ["av"] && safari.cookies[0].isSecure && safari.cookies[0].isHTTPOnly, "safari binarycookies")

let csv = "name,url,username,password,note\nex,https://a.test/,\"bob, jr\",\"p\"\"w\nx\",\n"
check(PasswordCSV.parse(csv) == [ImportedLogin(url: "https://a.test/", username: "bob, jr", password: "p\"w\nx")], "csv quoted fields")
let ff = "\"url\",\"username\",\"password\",\"httpRealm\"\n\"https://f.test\",\"u\",\"pw\",\n"
check(PasswordCSV.parse(ff).first?.password == "pw", "firefox csv")
let round = [ImportedLogin(url: "https://r.test/", username: "x,y", password: "q\"z")]
check(PasswordCSV.parse(PasswordCSV.write(round)) == round, "csv round trip")

print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
