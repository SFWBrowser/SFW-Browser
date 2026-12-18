// The shield's panel: ad blocker, VPN, secure DNS and hiding from screen sharing at hand, opened from the toolbar shield.
// It grows out of the shield (NSPopover), then its rows drop in one after another.
import AppKit
import QuartzCore

final class ShieldPanel: NSViewController {
    private let adSwitch = NSSwitch(), siteSwitch = NSSwitch(), shareSwitch = NSSwitch()
    private let siteLabel = NSTextField(labelWithString: "")
    private let adStatus = NSTextField(labelWithString: "")
    private let vpnPopup = NSPopUpButton(), dnsPopup = NSPopUpButton()
    private let vpnStatus = NSTextField(wrappingLabelWithString: "")
    private var rows: [NSView] = []
    private let url: () -> URL?
    private let toggleSite: () -> Void

    init(url: @escaping () -> URL?, toggleSite: @escaping () -> Void) {
        self.url = url
        self.toggleSite = toggleSite
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    override func loadView() {
        func caption(_ s: String) -> NSTextField {
            let l = NSTextField(labelWithString: s.uppercased())
            l.font = .systemFont(ofSize: 10, weight: .semibold)
            l.textColor = .secondaryLabelColor   // made 4.5:1 or more below, with the other small print
            return l
        }
        func row(_ title: String, _ sw: NSSwitch, _ action: Selector) -> NSStackView {
            sw.target = self
            sw.action = action
            sw.controlSize = .small
            let l = NSTextField(labelWithString: title)
            l.font = .systemFont(ofSize: 13)
            let r = NSStackView(views: [l, NSView(), sw])
            r.distribution = .fill
            return r
        }
        siteLabel.font = .systemFont(ofSize: 13)
        siteLabel.lineBreakMode = .byTruncatingMiddle
        siteSwitch.target = self
        siteSwitch.action = #selector(siteToggled)
        siteSwitch.controlSize = .small
        let siteRow = NSStackView(views: [siteLabel, NSView(), siteSwitch])
        for l in [adStatus, vpnStatus] { l.font = .systemFont(ofSize: 11); l.textColor = .secondaryLabelColor }
        for (p, titles, action) in [(vpnPopup, VPNMode.allCases.map(\.title), #selector(vpnChanged)),
                                    (dnsPopup, DNSChoice.all.map(\.name), #selector(dnsChanged))] {
            // The short name only ("Cloudflare WARP"), the rest of the title as the item's tooltip: the panel is narrow.
            for t in titles {
                p.addItem(withTitle: String(t.components(separatedBy: ": ")[0]))
                p.lastItem?.toolTip = t
            }
            p.target = self
            p.action = action
            p.controlSize = .small
            p.font = .systemFont(ofSize: 12)
        }
        let more = NSButton(title: "", target: self, action: #selector(openSettings))
        more.isBordered = false
        more.attributedTitle = NSAttributedString(string: "All settings…", attributes: [
            .font: NSFont.systemFont(ofSize: 12), .foregroundColor: Brand.ink, .underlineStyle: NSUnderlineStyle.single.rawValue])

        rows = [caption("Ad blocker"), row("Block ads", adSwitch, #selector(adToggled)), siteRow, adStatus,
                caption("VPN"), vpnPopup, vpnStatus,
                caption("Secure DNS"), dnsPopup,
                caption("Screen sharing"), row("Hide from screen sharing", shareSwitch, #selector(shareToggled)), more]
        let stack = NSStackView(views: rows)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        for v in [rows[1], siteRow, vpnPopup, dnsPopup, vpnStatus, rows[10]] {
            v.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -32).isActive = true
        }
        for c in [rows[4], rows[7], rows[9]] { stack.setCustomSpacing(4, after: c) }
        stack.setCustomSpacing(16, after: adStatus)
        stack.setCustomSpacing(16, after: vpnStatus)
        stack.setCustomSpacing(16, after: dnsPopup)
        stack.setCustomSpacing(12, after: rows[10])
        stack.edgeInsets = NSEdgeInsets(top: 14, left: 16, bottom: 12, right: 16)
        stack.widthAnchor.constraint(equalToConstant: 300).isActive = true
        stack.wantsLayer = true
        Brand.deepenNotes(in: stack)   // the captions and status lines: 4.5:1 or more in light and dark
        view = stack
        for n in [Notification.Name.sfwbAdBlock, .sfwbVPN, .sfwbScreenShare] {
            NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: n, object: nil)
        }
    }

    override func viewWillAppear() {
        super.viewWillAppear()
        refresh()
        ShieldPanel.dropIn(rows)
    }

    /// Rows drop in one after another, as the popover grows out of its button; not with Reduce Motion. Plugin popups too.
    static func dropIn(_ rows: [NSView]) {
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { return }
        for (i, r) in rows.enumerated() {
            r.wantsLayer = true
            guard let l = r.layer else { continue }
            let t = CACurrentMediaTime() + 0.05 + Double(i) * 0.025
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = 0; fade.toValue = 1
            let drop = CASpringAnimation(keyPath: "transform.translation.y")
            drop.fromValue = 8; drop.toValue = 0
            drop.damping = 16; drop.stiffness = 220; drop.mass = 0.6
            fade.duration = 0.22
            drop.duration = drop.settlingDuration
            for a in [fade, drop] as [CAAnimation] {
                a.beginTime = t
                a.fillMode = .backwards
                a.timingFunction = CAMediaTimingFunction(name: .easeOut)
                l.add(a, forKey: a === fade ? "fade" : "drop")
            }
        }
    }

    @objc func refresh() {
        guard isViewLoaded else { return }
        let u = url(), site = AdBlock.site(u)
        adSwitch.state = AdBlock.enabled ? .on : .off
        siteLabel.stringValue = site.map { "On \($0)" } ?? "On this page"
        siteSwitch.state = AdBlock.active(for: u) ? .on : .off
        siteSwitch.isEnabled = AdBlock.enabled && site != nil
        siteLabel.textColor = siteSwitch.isEnabled ? .labelColor : .disabledControlTextColor
        let when = AdBlock.lastUpdate.map { RelativeDateTimeFormatter().localizedString(for: $0, relativeTo: Date()) }
        adStatus.stringValue = AdBlock.enabled ? "\(AdBlock.status)\(AdBlock.updating ? "" : when.map { ", lists updated \($0)" } ?? "")" : "Off on every site"
        vpnPopup.selectItem(at: VPNMode.allCases.firstIndex(of: VPN.shared.mode) ?? 0)
        vpnStatus.stringValue = VPN.shared.status
        dnsPopup.selectItem(at: DNSChoice.all.firstIndex { $0.id == DNSChoice.current.id } ?? 0)
        shareSwitch.state = ScreenShare.hidden ? .on : .off
        vpnPopup.isEnabled = NetworkRoute.supported
        dnsPopup.isEnabled = NetworkRoute.supported
        if !NetworkRoute.supported { vpnStatus.stringValue = NetworkRoute.needs }
    }

    @objc func adToggled() { AdBlock.enabled = adSwitch.state == .on }
    @objc func siteToggled() { toggleSite() }
    @objc func shareToggled() { ScreenShare.hidden = shareSwitch.state == .on }
    @objc func vpnChanged() { VPN.shared.mode = VPNMode.allCases[vpnPopup.indexOfSelectedItem] }
    @objc func dnsChanged() { DNSChoice.current = DNSChoice.all[dnsPopup.indexOfSelectedItem] }
    @objc func openSettings() {
        view.window?.close()
        SettingsController.shared.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}
