// Turns Adblock Plus filter lists (EasyList and friends) into WebKit content-blocker rules.
// Only what WebKit can enforce natively is kept; scriptlets, redirects and procedural selectors are dropped.
import Foundation

enum FilterConverter {
    typealias Rule = [String: Any]

    struct Output {
        var blocks: [Rule] = []          // network blocks and site-specific element hiding
        var exceptions: [Rule] = []      // must come after the blocks they cancel
        var skipped = 0
    }

    static let types: [String: String] = [
        "script": "script", "image": "image", "stylesheet": "style-sheet", "css": "style-sheet", "font": "font",
        "media": "media", "xmlhttprequest": "raw", "xhr": "raw", "other": "other", "subdocument": "document",
        "frame": "document", "popup": "popup", "websocket": "websocket", "ping": "ping", "object": "other",
    ]
    // ping, websocket and other keep their own WebKit types (macOS 12+): as "raw" they also matched every XHR and fetch,
    // so EasyPrivacy's `*$ping,third-party` blocked all third-party XHR, the video segments of HLS players included.
    static let ignorableOptions: Set<String> = ["important", "collapse", "~collapse", "all", "match-case"]
    static let badSelector = [":-abp-", ":contains(", ":xpath(", ":style(", ":remove(", ":upward(", ":matches-", ":has-text(",
                              ":min-text-length", ":watch-attr", ":others(", ":if(", ":if-not(", ":nth-ancestor(", "+js("]

    static func convert(_ text: String) -> Output {
        var out = Output()
        var generic: [String] = []
        var genericExceptions = Set<String>()
        for raw in text.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("!") || line.hasPrefix("[") { continue }
            guard line.allSatisfy(\.isASCII) else { out.skipped += 1; continue }
            if ["#?#", "#$#", "#@$#", "#@?#", "#%#", "$$", "#+js"].contains(where: line.contains) { out.skipped += 1; continue }

            // Element hiding: [domains]##selector, [domains]#@#selector
            if let r = line.range(of: "#@#") ?? line.range(of: "##") {
                let domains = String(line[..<r.lowerBound]), sel = String(line[r.upperBound...])
                let exception = line[r] == "#@#"
                guard !sel.isEmpty, !badSelector.contains(where: sel.contains) else { out.skipped += 1; continue }
                if domains.isEmpty {
                    if exception { genericExceptions.insert(sel) } else { generic.append(sel) }
                    continue
                }
                guard !exception, let cond = domainCondition(domains.split(separator: ",").map(String.init)) else { out.skipped += 1; continue }
                var trigger: Rule = ["url-filter": ".*"]
                trigger[cond.key] = cond.value
                out.blocks.append(["trigger": trigger, "action": ["type": "css-display-none", "selector": sel]])
                continue
            }

            // Network filters
            var s = Substring(line)
            let exception = s.hasPrefix("@@")
            if exception { s = s.dropFirst(2) }
            if s.hasPrefix("/") && s.count > 2 && (s.hasSuffix("/") || s.contains("/$")) { out.skipped += 1; continue }   // /regular expressions/
            var options: [String] = []
            if let d = s.lastIndex(of: "$"), !s[s.index(after: d)...].contains("/") || s[s.index(after: d)...].contains("domain=") {
                options = s[s.index(after: d)...].split(separator: ",").map { $0.lowercased() }
                s = s[..<d]
            }
            var trigger: Rule = [:]
            var resourceTypes: [String] = []
            var whole = false
            var ok = true
            for o in options {
                if o == "third-party" || o == "3p" { trigger["load-type"] = ["third-party"] }
                else if o == "~third-party" || o == "1p" || o == "first-party" { trigger["load-type"] = ["first-party"] }
                else if o == "document" || o == "doc" { whole = true }
                else if let t = types[o] { if !resourceTypes.contains(t) { resourceTypes.append(t) } }
                else if o.hasPrefix("domain=") {
                    guard let cond = domainCondition(o.dropFirst(7).split(separator: "|").map(String.init)) else { ok = false; break }
                    trigger[cond.key] = cond.value
                }
                else if o == "match-case" { trigger["url-filter-is-case-sensitive"] = true }
                else if ignorableOptions.contains(o) { continue }
                else { ok = false; break }   // redirect, csp, removeparam, ~script, elemhide, …
            }
            guard ok, let filter = urlFilter(String(s)) else { out.skipped += 1; continue }
            if whole {
                // @@||site^$document: no blocking at all on that site.
                guard exception, let host = plainHost(String(s)) else { out.skipped += 1; continue }
                out.exceptions.append(["trigger": ["url-filter": ".*", "if-domain": ["*" + host]], "action": ["type": "ignore-previous-rules"]])
                continue
            }
            trigger["url-filter"] = filter
            if !resourceTypes.isEmpty { trigger["resource-type"] = resourceTypes }
            let rule: Rule = ["trigger": trigger, "action": ["type": exception ? "ignore-previous-rules" : "block"]]
            if exception { out.exceptions.append(rule) } else { out.blocks.append(rule) }
        }
        // Generic element hiding, a few hundred selectors to a rule.
        let sels = generic.filter { !genericExceptions.contains($0) }
        for i in stride(from: 0, to: sels.count, by: 250) {
            out.blocks.append(["trigger": ["url-filter": ".*"],
                               "action": ["type": "css-display-none", "selector": sels[i..<min(i + 250, sels.count)].joined(separator: ", ")]])
        }
        return out
    }

    /// "a.com,b.com" → if-domain; "~a.com,~b.com" → unless-domain; a mix can't be said in WebKit's terms.
    static func domainCondition(_ list: [String]) -> (key: String, value: [String])? {
        let list = list.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        guard !list.isEmpty else { return nil }
        let neg = list.filter { $0.hasPrefix("~") }.map { String($0.dropFirst()) }
        let pos = list.filter { !$0.hasPrefix("~") }
        guard neg.isEmpty || pos.isEmpty else { return nil }
        let names = pos.isEmpty ? neg : pos
        guard names.allSatisfy({ n in !n.contains("*") && !n.contains("/") && n.contains(".") && n.allSatisfy { $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" } })
        else { return nil }
        return (pos.isEmpty ? "unless-domain" : "if-domain", names.map { "*" + $0.lowercased() })
    }

    static func plainHost(_ s: String) -> String? {
        guard s.hasPrefix("||") else { return nil }
        var h = s.dropFirst(2)
        if h.hasSuffix("^") { h = h.dropLast() }
        return h.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" }) && h.contains(".") ? h.lowercased() : nil
    }

    /// ABP pattern → the regular-expression subset WebKit accepts (no alternation, no counted repetition).
    static func urlFilter(_ p: String) -> String? {
        var s = Substring(p)
        var out = ""
        if s.hasPrefix("||") { out = "^[a-z][a-z0-9.+-]*:(//)?([^/]+\\.)?"; s = s.dropFirst(2) }
        else if s.hasPrefix("|") { out = "^"; s = s.dropFirst() }
        var tail = ""
        if s.hasSuffix("|") { tail = "$"; s = s.dropLast() }
        while s.hasPrefix("*") { s = s.dropFirst() }
        while s.hasSuffix("*") { s = s.dropLast() }
        if s.isEmpty { return out.isEmpty && tail.isEmpty ? ".*" : nil }
        for c in s {
            switch c {
            case "*": out += ".*"
            case "^": out += "[/:?&=]"
            case ".", "+", "?", "(", ")", "[", "]", "{", "}", "\\", "$", "|": out += "\\" + String(c)
            default: out.append(c)
            }
        }
        return out + tail
    }

    /// Splits converted rules into lists WebKit can compile (at most 150 000 rules each); every list repeats the exceptions.
    static func chunks(_ o: Output, size: Int = 40_000) -> [[Rule]] {
        let exc = Array(o.exceptions.prefix(50_000))
        if o.blocks.isEmpty { return [] }
        return stride(from: 0, to: o.blocks.count, by: size).map { Array(o.blocks[$0..<min($0 + size, o.blocks.count)]) + exc }
    }
}
