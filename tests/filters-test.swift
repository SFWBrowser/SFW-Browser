// Converts filter lists given as arguments and compiles them with WebKit, finding any rule WebKit rejects.
// Without arguments, checks a few rules by hand.
import Foundation
import WebKit

var failures = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { failures += 1 } }

let store = WKContentRuleListStore(url: FileManager.default.temporaryDirectory.appendingPathComponent("sfwb-rules-test-\(getpid())"))!

func compile(_ rules: [FilterConverter.Rule]) -> Error? {
    let json = String(data: try! JSONSerialization.data(withJSONObject: rules), encoding: .utf8)!
    var err: Error?, done = false
    store.compileContentRuleList(forIdentifier: "t", encodedContentRuleList: json) { _, e in err = e; done = true }
    while !done { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
    return err
}
/// Finds the rules WebKit rejects, by halving.
func bad(_ rules: [FilterConverter.Rule]) -> [FilterConverter.Rule] {
    guard compile(rules) != nil else { return [] }
    if rules.count == 1 { return rules }
    let m = rules.count / 2
    return bad(Array(rules[..<m])) + bad(Array(rules[m...]))
}

let args = CommandLine.arguments.dropFirst()
if args.isEmpty {
    let o = FilterConverter.convert("""
    ! comment
    ||ads.example.com^
    ||track.test^$third-party,script
    /banner/*/ad.
    @@||ads.example.com/ok.js
    example.org##.sponsored
    ~news.test##.promo
    ##.ad-box
    #@#.ad-box
    ###top-ad
    a.com,~b.com##.mixed
    ||x.test^$redirect=noop.js
    ||y.test^$domain=foo.com|bar.com
    @@||friend.test^$document
    example.com#?#div:-abp-has(.ad)
    """)
    check(o.blocks.count == 7, "blocks: \(o.blocks.count)")
    check(o.exceptions.count == 2, "exceptions: \(o.exceptions.count)")
    check(o.skipped == 3, "skipped mixed domains, redirect, procedural: \(o.skipped)")
    let generic = o.blocks.last.flatMap { ($0["action"] as? [String: Any])?["selector"] as? String }
    check(generic == "#top-ad", "generic hide without the excepted selector: \(generic ?? "nil")")
    check(FilterConverter.urlFilter("||ads.example.com^") == "^[a-z][a-z0-9.+-]*:(//)?([^/]+\\.)?ads\\.example\\.com[/:?&=]", "domain anchor")
    let ping = FilterConverter.convert("*$ping,third-party").blocks.first?["trigger"] as? [String: Any]
    check(ping?["resource-type"] as? [String] == ["ping"], "$ping stays ping, not raw (raw would block all XHR)")
    check(compile(o.blocks + o.exceptions) == nil, "WebKit compiles the sample")

    // Hiding exceptions: site#@#selector, $generichide and $elemhide.
    let h = FilterConverter.convert("""
    ##.banner
    ##.box
    shop.test#@#.banner
    a.test,b.test,c.test##.promo
    b.test#@#.promo
    ~d.test##.wide
    @@||nohide.test^$generichide
    @@||plain.test^$elemhide
    plain.test##.local
    ||ads.test^
    """)
    func rule(_ sel: String) -> [String: Any]? { h.blocks.first { ($0["action"] as? [String: Any])?["selector"] as? String == sel }?["trigger"] as? [String: Any] }
    check(rule(".banner")?["unless-domain"] as? [String] == ["*nohide.test", "*plain.test", "*shop.test"], "site#@#sel: the generic rule skips that site: \(rule(".banner") ?? [:])")
    check(rule(".box")?["unless-domain"] as? [String] == ["*nohide.test", "*plain.test"], "$generichide and $elemhide sites skip generic hiding: \(rule(".box") ?? [:])")
    check(rule(".promo")?["if-domain"] as? [String] == ["*a.test", "*c.test"], "site#@#sel leaves that site out of a site rule: \(rule(".promo") ?? [:])")
    check(rule(".wide")?["unless-domain"] as? [String] == ["*d.test", "*nohide.test", "*plain.test"], "~site##sel counts as generic: \(rule(".wide") ?? [:])")
    check(rule(".local") == nil, "$elemhide drops the site's own hiding rules")
    check(h.blocks.contains { ($0["trigger"] as? [String: Any])?["url-filter"] as? String == FilterConverter.urlFilter("||ads.test^") }, "network rules stay")
    check(h.exceptions.isEmpty && h.skipped == 0, "no ignore-previous-rules (it would unblock the site's ads too): \(h.exceptions.count), skipped \(h.skipped)")
    check(compile(h.blocks + h.exceptions) == nil, "WebKit compiles the hiding exceptions")
} else {
    for path in args {
        let text = try! String(contentsOfFile: path, encoding: .utf8)
        let t0 = Date()
        let o = FilterConverter.convert(text)
        let chunks = FilterConverter.chunks(o)
        print("\((path as NSString).lastPathComponent): \(o.blocks.count) rules, \(o.exceptions.count) exceptions, \(o.skipped) skipped, \(chunks.count) lists, converted in \(String(format: "%.1f", Date().timeIntervalSince(t0)))s")
        for (i, c) in chunks.enumerated() {
            let t1 = Date()
            if let e = compile(c) {
                print("  list \(i) failed: \(e.localizedDescription)")
                for r in bad(c).prefix(10) { print("   bad:", String(data: try! JSONSerialization.data(withJSONObject: r), encoding: .utf8)!) }
                failures += 1
            } else { print("  list \(i) compiled in \(String(format: "%.1f", Date().timeIntervalSince(t1)))s") }
        }
    }
}
print(failures == 0 ? "all passed" : "\(failures) failed")
exit(failures == 0 ? 0 : 1)
