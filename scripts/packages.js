#!/usr/bin/env node
// Writes the package managers' files for a published release into <folder>: Homebrew (homebrew/, the SFWBrowser/homebrew-tap
// repository), winget (winget/, for a pull request to microsoft/winget-pkgs) and Chocolatey (chocolatey/, for choco pack).
// The checksums come from the release's SHA256SUMS.txt. Usage: node scripts/packages.js 0.9.0 <folder> [date]
const fs = require('node:fs'), path = require('node:path');
const [version, out, date = new Date().toISOString().slice(0, 10)] = process.argv.slice(2), REPO = 'https://github.com/SFWBrowser/SFW-Browser', SITE = 'https://sfwbrowser.vercel.app/';
if (!/^\d+\.\d+\.\d+$/.test(version || '') || !out) throw new Error('usage: packages.js <version> <folder> [date]');
// The package's own page on chocolatey.org: Markdown, 4,000 characters at most. An approved version's text can't be changed, only the next one's.
const chocoPage = version => `**A see-through browser for the corner of your screen.** SFW Browser (SafeForWork Browser) shows the page and nothing else. Fade the window until the work behind it shows through, keep it on top, and press the panic key when someone walks up.

![SFW Browser over a spreadsheet: the toolbar slides in from the top edge, a tab switches, then the toolbar hides again](https://cdn.jsdelivr.net/gh/SFWBrowser/SFW-Browser@v${version}/docs/tour.gif)

## What it does

- **See-through.** A slider fades the whole window. Subtitles can stay solid while the rest fades.
- **Panic key.** Alt+Shift+Z works while another app is in front: the video pauses, the sound goes off and the window is gone. Press it again and everything comes back.
- **Fill the window.** A site's fullscreen button fills the browser window instead of your screen.
- **Disguise.** Notes, Spreadsheet, Calculator or Calendar: another name and icon on the taskbar.
- **Always on top**, with a pin to turn it on and off. Clicks can go through to the app behind.
- **Free VPN, no account.** On by default, for the browser's own traffic only: Cloudflare WARP, or Tor.
- **Ad blocker and secure DNS**, built in.
- **Video downloads.** An optional plugin saves the video you are watching for later.
- **Bring your data.** Bookmarks, history, cookies and passwords from Chrome, Edge, Firefox and others. Nothing leaves your computer.

## Good to know

- It installs for the current user only.
- The browser also updates itself.
- Free and open source (MIT). No ads, no account.

[Website](${SITE}) | [The 38-second tour](https://www.youtube.com/watch?v=ZT64StA84pI) | [Source code](${REPO}) | [Report a problem](${REPO}/issues)

For employees, by employee.`;
const NAME = 'SFW Browser', SHORT = 'Small see-through browser that hides with a panic key';
const LONG = `SafeForWork Browser shows the page and nothing else. The toolbar waits at the top edge, the whole window can fade until what is behind it shows through, it stays above every other window, and a panic key makes it disappear. Traffic goes through a free VPN, and ads are blocked before they load.`;
const files = (mac, win) => ({
  'homebrew/Casks/sfw-browser.rb': `cask "sfw-browser" do
  version "${version}"
  sha256 "${mac}"

  url "${REPO}/releases/download/v#{version}/SFW-Browser-macOS-#{version}.zip"
  name "${NAME}"
  desc "${SHORT}"
  homepage "${SITE}"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: :ventura

  app "SFW Browser.app"

  # The app isn't notarized by Apple, so macOS would refuse to open it. The checksum above is what vouches for it.
  preflight_steps do
    run "/usr/bin/xattr", args: ["-dr", "com.apple.quarantine", "{{staged_path}}/SFW Browser.app"]
  end

  uninstall quit: "app.sfwb.browser"

  zap trash: [
    "~/Library/Application Support/SFW Browser",
    "~/Library/Caches/app.sfwb.browser",
    "~/Library/HTTPStorages/app.sfwb.browser",
    "~/Library/HTTPStorages/app.sfwb.browser.binarycookies",
    "~/Library/Preferences/app.sfwb.browser.plist",
    "~/Library/Saved Application State/app.sfwb.browser.savedState",
    "~/Library/WebKit/app.sfwb.browser",
  ]
end
`,
  [`winget/manifests/s/SFWBrowser/SFWBrowser/${version}/SFWBrowser.SFWBrowser.yaml`]: `# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.1.10.0.schema.json
PackageIdentifier: SFWBrowser.SFWBrowser
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.10.0
`,
  [`winget/manifests/s/SFWBrowser/SFWBrowser/${version}/SFWBrowser.SFWBrowser.installer.yaml`]: `# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.1.10.0.schema.json
PackageIdentifier: SFWBrowser.SFWBrowser
PackageVersion: ${version}
MinimumOSVersion: 10.0.0.0
InstallerType: nullsoft
Scope: user
InstallModes:
- interactive
- silent
- silentWithProgress
InstallerSwitches:
  Custom: /currentuser
UpgradeBehavior: install
ReleaseDate: ${date}
Installers:
- Architecture: x64
  InstallerUrl: ${REPO}/releases/download/v${version}/SFW-Browser-Setup-${version}.exe
  InstallerSha256: ${win.toUpperCase()}
ManifestType: installer
ManifestVersion: 1.10.0
`,
  [`winget/manifests/s/SFWBrowser/SFWBrowser/${version}/SFWBrowser.SFWBrowser.locale.en-US.yaml`]: `# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultLocale.1.10.0.schema.json
PackageIdentifier: SFWBrowser.SFWBrowser
PackageVersion: ${version}
PackageLocale: en-US
Publisher: ${NAME}
PublisherUrl: https://github.com/SFWBrowser
PublisherSupportUrl: ${REPO}/issues
PrivacyUrl: ${SITE}privacy.html
PackageName: ${NAME}
PackageUrl: ${SITE}
License: MIT
LicenseUrl: ${REPO}/blob/main/LICENSE
ShortDescription: ${SHORT}
Description: ${LONG}
Moniker: sfw-browser
Tags:
- always-on-top
- browser
- picture-in-picture
- privacy
- transparent
- video
ReleaseNotesUrl: ${REPO}/releases/tag/v${version}
ManifestType: defaultLocale
ManifestVersion: 1.10.0
`,
  'chocolatey/sfw-browser.nuspec': `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://schemas.microsoft.com/packaging/2015/06/nuspec.xsd">
  <metadata>
    <id>sfw-browser</id>
    <version>${version}</version>
    <packageSourceUrl>${REPO}/blob/main/scripts/packages.js</packageSourceUrl>
    <owners>SFWBrowser</owners>
    <title>${NAME}</title>
    <authors>${NAME}</authors>
    <projectUrl>${SITE}</projectUrl>
    <iconUrl>${SITE}media/icon-180.png</iconUrl>
    <copyright>${date.slice(0, 4)} ${NAME}</copyright>
    <licenseUrl>${REPO}/blob/main/LICENSE</licenseUrl>
    <requireLicenseAcceptance>false</requireLicenseAcceptance>
    <projectSourceUrl>${REPO}</projectSourceUrl>
    <bugTrackerUrl>${REPO}/issues</bugTrackerUrl>
    <tags>sfw-browser browser always-on-top transparent privacy video</tags>
    <summary>${SHORT}</summary>
    <description>${chocoPage(version)}</description>
    <releaseNotes>${REPO}/releases/tag/v${version}</releaseNotes>
  </metadata>
  <files><file src="tools\\**" target="tools" /></files>
</package>
`,
  'chocolatey/tools/chocolateyinstall.ps1': `$ErrorActionPreference = 'Stop'
Install-ChocolateyPackage -PackageName $env:ChocolateyPackageName -FileType 'exe' -SilentArgs '/S /currentuser' -ValidExitCodes @(0) \`
  -Url64bit '${REPO}/releases/download/v${version}/SFW-Browser-Setup-${version}.exe' \`
  -Checksum64 '${win}' -ChecksumType64 'sha256'
`,
  'chocolatey/tools/chocolateyuninstall.ps1': `$ErrorActionPreference = 'Stop'
[array]$key = Get-UninstallRegistryKey -SoftwareName 'SFW Browser*'
if ($key.Count -eq 1) {
  $file = $key[0].UninstallString -replace '^"([^"]+)".*$', '$1'
  Uninstall-ChocolateyPackage -PackageName $env:ChocolateyPackageName -FileType 'exe' -SilentArgs '/S /currentuser' -ValidExitCodes @(0) -File $file
} elseif ($key.Count -eq 0) { Write-Warning 'SFW Browser is already uninstalled.' }
else { Write-Warning 'More than one match was found, so nothing was uninstalled.' }
`,
});
(async () => {
  const r = await fetch(`${REPO}/releases/download/v${version}/SHA256SUMS.txt`);
  if (!r.ok) throw new Error(`v${version} has no SHA256SUMS.txt (${r.status})`);
  const sums = Object.fromEntries((await r.text()).trim().split('\n').map(l => l.trim().split(/\s+\*?/).reverse()));
  const sum = n => { if (!/^[0-9a-f]{64}$/.test(sums[n] || '')) throw new Error('no checksum for ' + n); return sums[n]; };
  for (const [f, text] of Object.entries(files(sum(`SFW-Browser-macOS-${version}.zip`), sum(`SFW-Browser-Setup-${version}.exe`)))) {
    fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
    fs.writeFileSync(path.join(out, f), text);
    console.log(f);
  }
})();
