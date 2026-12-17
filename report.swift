// "Report a Problem": a small window that sends a message to the project's report service, or opens a GitHub issue
// with the message filled in. The request takes the pages' route: through the VPN when it's on, held while it's down.
import Cocoa

enum Report {
    /// SFWB_REPORT_URL points it at a local stub, for the tests only.
    static var endpoint = URL(string: ProcessInfo.processInfo.environment["SFWB_REPORT_URL"] ?? "https://sfwbrowser.vercel.app/api/report")!
    static let issues = "https://github.com/SFWBrowser/SFW-Browser/issues/new"
    static let maxURL = 7000
    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev" }
    static var os: String {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        #if arch(arm64)
        let arch = "arm64"
        #else
        let arch = "x86_64"
        #endif
        return "macOS \(v.majorVersion).\(v.minorVersion)\(v.patchVersion > 0 ? ".\(v.patchVersion)" : "") \(arch)"
    }

    /// The JSON the service takes. "website" is its honeypot and stays empty.
    static func body(message: String, email: String, page: URL?) -> Data {
        var b = ["message": message, "source": "app", "version": version, "os": os, "website": ""]
        if !email.isEmpty { b["email"] = email }
        if let page { b["page"] = page.absoluteString }
        return try! JSONSerialization.data(withJSONObject: b, options: [.sortedKeys])
    }

    static func emailOK(_ s: String) -> Bool {
        s.isEmpty || s.range(of: #"^[^@\s]+@[^@\s]+\.[^@\s]+$"#, options: .regularExpression) != nil
    }

    /// A new issue on the problem form, filled in. The message is cut short (with "…") to keep the address under `maxURL`.
    static func githubURL(message: String, version: String = version, os: String = os) -> URL {
        let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: plain) ?? "" }
        let title = String(message.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(60))
        func make(_ m: String) -> String {
            "\(issues)?template=problem.yml&title=\(enc(title))&what=\(enc(m))&version=\(enc(version))&os=\(enc(os))&source=app"
        }
        var s = make(message), cut = message
        while s.count > maxURL && !cut.isEmpty {
            cut = String(cut.dropLast((s.count - maxURL) / 12 + 1))   // a character is at most 12 characters encoded, mostly
            s = make(cut + "…")
        }
        return URL(string: s)!
    }

    enum Outcome: Equatable { case sent, failed(String) }

    static let held = "The VPN isn't connected, so nothing was sent without it. Try again once it's connected, or set the VPN to Off."

    static func send(_ body: Data, done: @escaping (Outcome) -> Void) {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 15
        c.timeoutIntervalForResource = 15
        guard let session = NetworkRoute.session(for: endpoint, c) else { return DispatchQueue.main.async { done(.failed(held)) } }
        var r = URLRequest(url: endpoint, timeoutInterval: 15)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = body
        session.dataTask(with: r) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            let outcome: Outcome = status == 200 && json?["ok"] as? Bool == true ? .sent
                : .failed(reason(status: status, error: json?["error"] as? String, timedOut: (error as? URLError)?.code == .timedOut))
            DispatchQueue.main.async { done(outcome) }
        }.resume()
        session.finishTasksAndInvalidate()
    }

    /// Why it wasn't sent, in plain words. Status 0: no answer at all.
    static func reason(status: Int, error: String?, timedOut: Bool = false) -> String {
        switch (status, error) {
        case (_, "mail-not-configured"): return "The report service isn't set up to deliver messages right now."
        case (_, "busy"): return "Reports are busy today. Try again tomorrow."
        case (_, "rate-limited"), (429, _): return "Too many reports came from your network in a short time. Try again later."
        case (_, "invalid"), (400, _): return "The report service didn't accept it. Check the email address, if you gave one."
        case (0, _): return timedOut ? "The report service didn't answer in time." : "The report service couldn't be reached. Check your internet connection."
        default: return "The report service had a problem (error \(status))."
        }
    }
}

final class ReportController: NSWindowController, NSWindowDelegate, NSTextViewDelegate, NSTextFieldDelegate {
    static var shared: ReportController?
    static var openExternal: (URL) -> Void = { NSWorkspace.shared.open($0) }
    /// Opens the window (or brings it forward). Only a web page's address can be included.
    static func show(page: URL?) {
        let c = shared ?? ReportController()
        shared = c
        c.page = ["http", "https"].contains(page?.scheme ?? "") ? page : nil
        c.update()
        c.showWindow(nil)
        c.window?.makeFirstResponder(c.message)
        NSApp.activate(ignoringOtherApps: true)
    }

    let message: NSTextView
    let email = NSTextField()
    let includePage = NSButton(checkboxWithTitle: "Include the current page address", target: nil, action: nil)
    let pageNote = NSTextField(labelWithString: "")
    let count = NSTextField(labelWithString: "")
    let sendButton = NSButton(title: "Send", target: nil, action: nil)
    var page: URL?
    var text: String { message.string.trimmingCharacters(in: .whitespacesAndNewlines) }
    var mail: String { email.stringValue.trimmingCharacters(in: .whitespaces) }

    init() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 400), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        w.title = "Report a Problem"
        w.isReleasedWhenClosed = false
        let scroll = NSTextView.scrollableTextView()
        message = scroll.documentView as! NSTextView
        super.init(window: w)
        w.delegate = self

        message.font = .systemFont(ofSize: 13)
        message.isRichText = false
        message.allowsUndo = true
        message.textContainerInset = NSSize(width: 4, height: 6)
        message.delegate = self
        message.setAccessibilityLabel("What happened?")
        scroll.borderType = .bezelBorder
        scroll.heightAnchor.constraint(equalToConstant: 120).isActive = true
        email.placeholderString = "you@example.com"
        email.delegate = self
        email.setAccessibilityLabel("Email for a reply, optional")
        pageNote.lineBreakMode = .byTruncatingMiddle
        for l in [pageNote, count] { l.font = .systemFont(ofSize: 11); l.textColor = Brand.note }
        func label(_ s: String) -> NSTextField { let l = NSTextField(labelWithString: s); l.font = .systemFont(ofSize: 13, weight: .medium); return l }
        let sentWith = NSTextField(labelWithString: "Also sent: SFW Browser \(Report.version), \(Report.os)")
        sentWith.font = .systemFont(ofSize: 11)
        sentWith.textColor = Brand.note
        sentWith.isSelectable = true
        let fields = NSStackView(views: [label("What happened?"), scroll, count,
                                         label("Email for a reply (optional)"), email,
                                         includePage, pageNote, sentWith])
        fields.orientation = .vertical
        fields.alignment = .leading
        fields.spacing = 6
        fields.setCustomSpacing(12, after: count)
        fields.setCustomSpacing(12, after: email)
        fields.setCustomSpacing(2, after: includePage)
        fields.setCustomSpacing(12, after: pageNote)
        for v in [scroll, email] { v.widthAnchor.constraint(equalTo: fields.widthAnchor).isActive = true }
        pageNote.widthAnchor.constraint(equalTo: fields.widthAnchor).isActive = true

        let intro = NSTextField(wrappingLabelWithString: "Tell us what went wrong. It goes to the people who make SFW Browser; nothing else is sent.")
        intro.font = .systemFont(ofSize: 12)
        intro.textColor = Brand.note
        let head = NSStackView(views: [Brand.heading("Report a problem", size: 24, color: .labelColor), NSView(), Brand.mascotView(height: 42, facingLeft: true)])
        head.alignment = .bottom

        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancelNow))
        cancel.keyEquivalent = "\u{1b}"
        sendButton.target = self
        sendButton.action = #selector(sendNow)
        sendButton.keyEquivalent = "\r"
        sendButton.keyEquivalentModifierMask = .command   // Return alone makes a new line in the message
        sendButton.toolTip = "Send (⌘Return)"
        sendButton.bezelColor = Brand.accent
        let buttons = NSStackView(views: [NSView(), cancel, sendButton])

        let panel = GlassPanel(fields, inset: 14)
        let stack = NSStackView(views: [head, intro, panel, buttons])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.setCustomSpacing(4, after: head)
        stack.edgeInsets = NSEdgeInsets(top: 28, left: 20, bottom: 18, right: 20)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let root = Brand.dress(w)
        root.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: root.leadingAnchor), stack.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            stack.topAnchor.constraint(equalTo: root.topAnchor), stack.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            stack.widthAnchor.constraint(equalToConstant: 480),
        ] + [head, intro, panel, buttons].map { $0.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -40) })
        update()
        w.setContentSize(root.fittingSize)
        w.center()
    }
    required init?(coder: NSCoder) { fatalError() }

    func update() {
        let short = 10 - text.count
        count.stringValue = short > 0 ? "At least 10 characters: \(short) more." : "\(text.count) characters"
        let badMail = !Report.emailOK(mail)
        email.textColor = badMail ? .systemRed : .labelColor
        includePage.isEnabled = page != nil
        if page == nil { includePage.state = .off }
        pageNote.stringValue = page?.absoluteString ?? "No web page is open."
        sendButton.isEnabled = short <= 0 && !badMail && sendButton.title == "Send"
    }
    func textDidChange(_ n: Notification) { update() }
    func controlTextDidChange(_ n: Notification) { update() }
    /// Tab leaves the message for the next field, as in a form.
    func textView(_ v: NSTextView, doCommandBy sel: Selector) -> Bool {
        if sel == #selector(NSResponder.insertTab(_:)) { window?.selectNextKeyView(nil); return true }
        if sel == #selector(NSResponder.insertBacktab(_:)) { window?.selectPreviousKeyView(nil); return true }
        return false
    }

    @objc func cancelNow() { window?.performClose(nil) }

    @objc func sendNow() {
        update()
        guard sendButton.isEnabled else { return }
        let sent = text
        sendButton.title = "Sending…"
        sendButton.isEnabled = false
        Report.send(Report.body(message: sent, email: mail, page: includePage.state == .on ? page : nil)) { [weak self] in self?.finished($0, sent) }
    }

    func finished(_ outcome: Report.Outcome, _ sent: String) {
        sendButton.title = "Send"
        update()
        guard let w = window else { return }
        let a = NSAlert()
        a.icon = Brand.mascot   // faces right, into the alert
        switch outcome {
        case .sent:
            a.messageText = "Thanks, your report was sent"
            a.informativeText = "If you gave an email address, you may get a reply. You can also post it on GitHub, where anyone can follow it."
            a.addButton(withTitle: "Okay")
            a.addButton(withTitle: "Report on GitHub too")
            a.beginSheetModal(for: w) { r in
                if r == .alertSecondButtonReturn { Self.openExternal(Report.githubURL(message: sent)) }
                self.message.string = ""
                self.includePage.state = .off
                self.update()
                w.close()
            }
        case .failed(let why):
            a.messageText = "Your report couldn't be sent"
            a.informativeText = why + "\n\nYou can report it on GitHub instead, with your message filled in."
            a.addButton(withTitle: "Report on GitHub")
            a.addButton(withTitle: "Close")
            a.beginSheetModal(for: w) { r in
                guard r == .alertFirstButtonReturn else { return }   // Close keeps the message, to try again
                Self.openExternal(Report.githubURL(message: sent))
                w.close()
            }
        }
    }
}
