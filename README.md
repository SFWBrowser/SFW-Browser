<p align="center">
  <a href="https://sfwbrowser.vercel.app"><img src="docs/sfwb-loop.gif" alt="SFWB logo: a chameleon walks in front of the SFWB wordmark, turns to look at you and changes from skin to frosted glass" width="660"></a>
</p>

<h1 align="center">SFW Browser</h1>

<p align="center">
  <b>Safe for Work Browser: a see-through browser for the corner of your screen.</b><br>
  Only the page shows. Fade it over your work, keep it on top, and make it vanish with the panic key.
</p>

<p align="center">
  <a href="https://sfwbrowser.vercel.app"><img alt="Website" src="https://img.shields.io/badge/website-sfwbrowser.vercel.app-0d1117?style=for-the-badge&logo=vercel&logoColor=white"></a>
  <a href="https://github.com/SFWBrowser/SFW-Browser/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/SFWBrowser/SFW-Browser?style=for-the-badge&label=download&color=2ea043"></a>
  <a href="https://community.chocolatey.org/packages/sfw-browser"><img alt="Chocolatey package" src="https://img.shields.io/chocolatey/v/sfw-browser?style=for-the-badge&label=chocolatey&logo=chocolatey&logoColor=white&color=80B5E3"></a>
</p>

<p align="center">
  <img alt="macOS 13+" src="https://img.shields.io/badge/macOS-13%2B-000000?logo=apple&logoColor=white">
  <img alt="Windows 10+" src="https://img.shields.io/badge/Windows-10%2B%20x64-0078D6">
  <img alt="Linux" src="https://img.shields.io/badge/Linux-AppImage%20x64-FCC624?logo=linux&logoColor=black">
  <img alt="Swift" src="https://img.shields.io/badge/macOS-Swift%20%2B%20WebKit-F05138?logo=swift&logoColor=white">
  <img alt="Electron" src="https://img.shields.io/badge/Windows%20%26%20Linux-Electron-47848F?logo=electron&logoColor=white">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

<p align="center">
  <a href="#why">Why</a> ·
  <a href="#features">Features</a> ·
  <a href="#compared-with-other-floating-browsers">Comparison</a> ·
  <a href="#install">Install</a> ·
  <a href="#shortcuts">Shortcuts</a> ·
  <a href="#build">Build</a> ·
  <a href="#known-limitations">Limitations</a>
</p>

<p align="center"><img src="docs/tour.gif" alt="SafeForWork Browser over a spreadsheet: the toolbar slides in from the top edge, a tab switch, then it hides again" width="860"></p>

<p align="center"><a href="https://sfwbrowser.vercel.app/#tour"><b>Watch the 38-second tour, with sound</b></a></p>

## Why

A normal browser window is loud: tabs, an address bar, bookmarks, a bright frame. Put a video or an article in
the corner of your screen and it takes over the room.

SFW Browser (SafeForWork Browser, SFWB) shows the page and nothing else. The toolbar waits at the top edge until your pointer gets
there. The whole window can fade until the spreadsheet behind it shows through, stay above every other window, and
disappear with a panic key when someone walks up. Its traffic goes through a free VPN, and ads are blocked before they
load.

## Features

- **Nothing but the page.** Tabs and the toolbar appear when the pointer touches the top edge and leave with it.
- **See-through.** The opacity slider fades the whole window. It never goes below a floor you set in Settings
  (50% by default, down to 10%), so the window can't be faded out of sight. Not on Linux yet, see
  [Known limitations](#known-limitations).
- **Subtitles stay readable.** With "Keep subtitles opaque" on, the subtitles a site draws over its video stay fully
  opaque while the rest of the window fades (YouTube, Video.js, JW Player, Plyr, ArtPlayer, WebVTT tracks and most
  other players). Subtitles burned into the picture fade with it.
- **Another opacity under the pointer.** In the opacity panel: keep the window faint, and clearer (as much as you
  choose) while the pointer is over it.
- **Let clicks through.** Also in the opacity panel: clicks and scrolling go to the app behind while the window stays on
  top. Only the opacity button stays clickable, so you can turn it off. It's never on when the browser starts.
- **Keep on top.** The pin keeps the window above every other window.
- **Panic key.** A global shortcut (⌥⇧Z on macOS, Alt+Shift+Z on Windows and Linux by default) that works while
  another app is in front. Pick what it does: pause and mute, then minimize; pause, mute and cover the window with
  another page (Google, a site of your choice or a local HTML file); or quit at once. Popovers, dialogs and the
  other windows go too, and the window title never shows the page. Press it again to undo the first two: what was
  on screen comes back, and only the videos that were playing play again. If the system or another app takes the
  key, the browser says so. On macOS, hiding to the Dock first shrinks the window to a single point, so the Dock's
  animation shows nothing of the page.
- **Disguise.** Settings › Panic key: another icon and name in the Dock (the taskbar on Windows) once the panic key is
  pressed, or all the time. Notes, Spreadsheet, Calculator and Calendar are built in, or choose a picture of your own.
  The menu bar on a Mac keeps the browser's name, and some Linux desktops keep the browser's icon.
- **Pauses when the sound output changes.** Headphones unplugged or another speaker takes over: what plays stops instead
  of carrying on out loud. On by default, in Settings.
- **Fill window with video.** A site's fullscreen button fills the browser window instead of the screen. The
  site's own controls and subtitles come along; the rest of the page is hidden.
- **Built-in VPN, free and without an account.** On by default: the browser's traffic, and only the browser's,
  goes through Cloudflare WARP. Settings also offers Tor (most private, slower), or off. If a network blocks WARP's
  port, the next port and address are tried, and a dropped tunnel reconnects by itself. While the VPN is
  connecting or reconnecting, pages wait instead of loading without it (the shield turns red); only Off browses
  directly. With the VPN on, WebRTC can't show sites your real address, and on macOS site names are looked up
  inside the tunnel. The window and the panic key don't wait for the VPN, and after sleep the tunnel is checked at
  once. On macOS the VPN and secure DNS need macOS 14 or later.
- **Secure DNS.** Sites are looked up over DNS over HTTPS (AdGuard DNS by default, which also drops ad servers;
  Mullvad, Cloudflare, Google and Quad9 are in Settings), so the network's DNS and DNS-based blocks don't apply.
  Where a network blocks the service, its own DNS answers for a minute at a time, so sites don't each wait for it.
- **Ad blocker.** EasyList, EasyPrivacy and AdGuard Turkish, refreshed every few days. YouTube's own video ads
  are muted and skipped.
- **Shield panel.** The shield in the toolbar opens one panel for the ad blocker (everywhere, or just this site,
  for the sites you want to support), the VPN and secure DNS.
- **Bring your data.** On first launch it imports bookmarks, history, cookies (you stay signed in) and passwords
  from Chrome, Edge, Brave, Opera, Vivaldi, Arc, Chromium, Firefox, Zen, LibreWolf, Waterfox, Floorp and Safari,
  with a checkbox for each (passwords start unticked). Nothing leaves your computer.
- **Passwords** are kept in the system's key store (Keychain, DPAPI, the Linux keyring). Pick a saved login when
  you click a username or password field; a login saved for an https site is never offered on a plain http page.
  Export them again as CSV (on macOS after your Mac password or Touch ID).
- **Bookmarks.** A bookmarks bar with folders: drag bookmarks to reorder them or drop them on a folder, and drag
  links from a page onto the bar. The star in the address field picks the folder; the Bookmark Manager has the
  folder tree, search and renaming.
- **Report a problem.** From the tab bar's right-click menu or Settings: write what went wrong, add an email if you
  want a reply, and it reaches us. Afterwards you can also open a GitHub issue already filled in with the same text.
- **Plugins.** The Plugins page (in Settings, the tab bar's menu, and SFW Browser › Plugins… on macOS) lists them
  with an on/off switch and their settings; an enabled plugin with a panel gets an icon next to the shield. Version 1
  ships **Fast Downloads**, on by default: downloads are split into up to 16 parts, can be paused and resumed (also
  after quitting) and go through the VPN like pages; while the VPN is connecting they wait. Magnet links and torrents
  are off until you turn them on: torrent peers connect directly, not through the VPN, so they see your real address,
  and torrents never run over Tor. Turn the plugin off and the browser's own downloader takes over again.
  **Video Downloader**, off by default, puts a Download video button over a playing video, saves it in the quality you
  pick and keeps a library you can watch offline. Turning it on downloads yt-dlp and FFmpeg once (73 to 99 MB). It goes
  through the VPN too. Protected (DRM) videos can't be saved, and some sites don't work with it.
  **Video+ player**, on by default, goes on where you left a video, presses a site's Skip Intro button for you, changes
  the speed (0.25 to 3 times), and can go to the next episode, remove background noise and skip silent parts. Its media
  buttons (play, back, forward, mute, volume) float over every window, each on its own: pick the ones you want in its
  panel, drag them anywhere, and set how faint they are. They only ever work on the video you're using, never another
  one. Where you left videos is kept on your computer without the sites' names, never for private tabs, and goes with
  Clear History. Noise removal needs the player's sound: on the Mac that leaves out most streaming players, and skipping
  silent parts isn't there yet.
- **Hide from screen sharing.** A switch in Settings and in the shield's panel keeps the browser's windows out of
  screen sharing, screenshots and recordings on macOS and Windows. Some apps on recent macOS versions capture the
  screen in a way that still shows the window; Linux has no way to do this.
- **Mobile sites.** The phone button in the toolbar (Ctrl+Shift+M, ⇧⌘M on macOS) shows a site's version for phones in
  that tab, and makes a wide window as narrow as a phone. Press it again for the usual site and width. Tabs a page opens
  from it are mobile too, new tabs aren't, and the choice comes back with your tabs after a restart.
- **Private tabs.** Ctrl+Shift+N opens one, tinted purple. Its cookies, storage and cache stay in memory and go with
  the last private tab; it leaves nothing in the history, the restored session or Reopen Closed Tab. It uses the VPN and
  the ad blocker like any tab. Settings can have the panic key close private tabs for good. Files and bookmarks you
  save stay; Fast Downloads leaves its downloads to the built-in downloader.
- **Automatic updates.** When a new version is out, the browser installs it as it opens and comes back with your tabs.
  If you're already using it, the update waits for the next launch. Every update's signature is checked before it is
  installed. You can turn this off in Settings.
- **Tabs, history, downloads and find on page**, with Chrome's shortcuts. Restored tabs load when you first open
  them. A bookmarks or history file that can't be read is set aside as `<name>.corrupt-<date>`, never overwritten.
- **Changelog:** https://sfwbrowser.vercel.app/changelog.html

## Screens

<table>
  <tr>
    <td width="50%"><img src="docs/transparency.gif" alt="The opacity slider fading the window until the spreadsheet behind it shows through"></td>
    <td width="50%"><img src="docs/panic.gif" alt="The panic key covering a playing video with a blank page, then bringing it back"></td>
  </tr>
  <tr>
    <td align="center"><sub>Fade it over your work</sub></td>
    <td align="center"><sub>Panic key, and it's gone</sub></td>
  </tr>
  <tr>
    <td><img src="docs/fill.gif" alt="Fill window mode: the player grows to fill the whole window"></td>
    <td><img src="docs/settings.png" alt="Settings: VPN, panic key and action, lowest opacity"></td>
  </tr>
  <tr>
    <td align="center"><sub>The video fills the window, subtitles included</sub></td>
    <td align="center"><sub>Settings</sub></td>
  </tr>
</table>

## Compared with other floating browsers

| | SFW Browser | opabrow | Flot | Pennywise |
|-|-|-|-|-|
| Last release | December 2026 | August 2026 | September 2024 | June 2019 |
| macOS, Windows, Linux | ✅ | ✅ | ✅ | ✅ |
| Always on top, clicks go through | ✅ | ✅ | ✅ | ✅ |
| See-through on macOS and Windows | ✅ | ✅ | ✅ | ✅ |
| See-through on Linux | ❌ [next](https://github.com/SFWBrowser/SFW-Browser/issues/3) | ❌ | ✅ | ❌ |
| Panic key that works from any app | ✅ | ❌ | ❌ | ❌ |
| Subtitles stay solid while the video fades | ✅ | ❌ | ❌ | ❌ |
| Ad blocker | ✅ | ❌ | ✅ basic | ❌ |
| Built-in VPN and secure DNS | ✅ | ❌ | ❌ | ❌ |
| Hidden from screen sharing | ✅ macOS, Windows | ❌ | ❌ | ❌ |
| Private tabs | ✅ | ❌ | ❌ | ❌ |
| Mobile view of a site | ✅ | ✅ | ❌ | ❌ |
| License | MIT | MPL-2.0 | MIT | MIT |

Checked on 25 December 2026 from each project's README and source code (opabrow 1.0.0, Flot 3.0.0, Pennywise 0.8.0). Something wrong or out of date? Open an issue and we'll fix it.

## Install

With one command. It downloads the latest release, checks it against its SHA-256 and installs it, without the first-run
warnings of macOS and Windows:

```sh
# macOS, with Homebrew
brew install --cask sfwbrowser/tap/sfw-browser

# macOS or Linux, without a package manager
curl -fsSL https://sfwbrowser.vercel.app/install.sh | sh
```

```powershell
# Windows, in PowerShell
irm https://sfwbrowser.vercel.app/install.ps1 | iex
```

On Windows with [Chocolatey](https://community.chocolatey.org/packages/sfw-browser), in PowerShell as administrator:

```powershell
choco install sfw-browser
```

The scripts are [`site/install.sh`](site/install.sh) and [`site/install.ps1`](site/install.ps1).

Or by hand: download the file for your system from the [latest release](https://github.com/SFWBrowser/SFW-Browser/releases/latest),
or from [sfwbrowser.vercel.app](https://sfwbrowser.vercel.app), which picks the right one.

| System | File | First run |
| --- | --- | --- |
| macOS 13+, Apple silicon and Intel | `SFW-Browser-macOS-<version>.zip` | Unzip, drag to Applications, then right-click › Open once |
| Windows 10/11, x64 | `SFW-Browser-Setup-<version>.exe` | A setup wizard; SmartScreen: More info › Run anyway |
| Windows, without installing | `SFW-Browser-Portable-<version>.zip` | Unzip it anywhere, open `SFW Browser.exe` |
| Linux, x64 | `SFW-Browser-<version>.AppImage` | `chmod +x SFW-Browser-*.AppImage` and run it |

The portable version keeps settings, tabs, history and bookmarks in its `data` folder, so it can live on a USB stick.
Windows locks cookies and saved passwords to the computer they were saved on: on another one you sign in again, and the
first computer's are still there when you come back to it. It tells you when a new version is out; to update, replace
everything but the `data` folder. The Linux AppImage needs no installing either, but keeps its data in your home folder.

The apps are not signed with a paid certificate, which is why macOS and Windows ask once. If macOS still refuses:

```sh
xattr -dr com.apple.quarantine "/Applications/SFW Browser.app"
```

## Shortcuts

Chrome's shortcuts. On macOS use ⌘ where this table says Ctrl.

| Shortcut | Action |
|---|---|
| Ctrl+T / Ctrl+Shift+T | New tab / reopen closed tab |
| Ctrl+Shift+N | New private tab |
| Ctrl+N | New window |
| Ctrl+W / Ctrl+Shift+W | Close tab / close window |
| Ctrl+L, F6 | Address bar |
| Ctrl+R, F5 / Ctrl+Shift+R | Reload / reload ignoring cache |
| Ctrl+F, Ctrl+G, F3, Shift+F3 | Find on page, next, previous |
| Ctrl+D / Ctrl+Shift+O | Bookmark this page / Bookmark Manager (also ⌥⌘B on macOS) |
| Ctrl+Shift+B | Show or hide the bookmarks bar |
| Ctrl+H / Ctrl+J | History / downloads (⌘Y / ⌘J on macOS) |
| Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1 … Ctrl+9 | Switch tabs |
| Ctrl+= / Ctrl+- / Ctrl+0 | Zoom |
| Ctrl+Shift+F | Fill window with video (Esc to leave) |
| Ctrl+Shift+M | Mobile site / desktop site |
| F11 | Real fullscreen |
| Alt+← / Alt+→ | Back / forward |
| Ctrl+, | Settings |
| Ctrl+Alt+↑ / Ctrl+Alt+↓, Ctrl+Alt+T (⌥⌘↑ / ⌥⌘↓, ⌥⌘T on macOS) | More opaque / more transparent, keep on top |
| ⌘H, ⌥⌘H, ⌘M (macOS) | Hide, hide others, minimize |

Ctrl-click (⌘-click) a link to open it in a background tab; middle-click a tab to close it. Right-click the tab
bar for New Tab, Reopen Closed Tab, History, Bookmark Manager, the bookmarks bar, Downloads, Find on Page and Mobile Site.

## Build

The macOS app is native Swift and WebKit, in the repository's root:

```sh
./build.sh            # installs "SFW Browser.app" into /Applications
./build.sh ~/Desktop  # or into another folder
```

It needs the Xcode command line tools (`swiftc`), and Go for the VPN helper (without Go it builds without the VPN).

The Windows and Linux app is Electron, in [`desktop/`](desktop/README.md):

```sh
cd desktop
npm install
npm start            # run it
npm run dist:win     # dist/SFW-Browser-Setup-<version>.exe and SFW-Browser-Portable-<version>.zip
npm run dist:linux   # dist/SFW-Browser-<version>.AppImage
```

Pushing a `v*` tag builds all three on GitHub Actions and attaches them to a release.

The VPN uses [wireproxy](https://github.com/whyvl/wireproxy) (ISC licence), built from source, and
[Tor](https://www.torproject.org) from the Tor Project's expert bundle, checked against pinned checksums. Both ship
inside the app with their licences.

Fast Downloads uses [aria2](https://github.com/aria2/aria2) (GPL-2.0-or-later) as a separate program inside the app,
with the GPL text and a link to its source. Windows uses the official release, Linux a pinned static build, and on
macOS `build.sh` builds it from the pinned release tarball with Apple's TLS (about a minute per architecture the
first time, then cached). All are checked against pinned SHA-256 checksums.

Video Downloader's [yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense, with the Python packages its build bundles
under their own licences) and [FFmpeg](https://ffmpeg.org) (LGPL) aren't in the app: it downloads them when the plugin
is turned on, from the release `helpers-video-1`, checks each archive against a SHA-256 compiled into the app, and keeps
them with their licence and source files. `scripts/video-helpers.sh` makes those archives.

## Tests

```sh
tests/run-import-test.sh       # importer, against fake browser profiles
tests/run-filters-test.sh      # filter-list converter
tests/run-bookmarks-test.sh    # bookmark tree: migration, order, moves, import
tests/run-subtitles-test.sh    # opaque subtitles: coordinates, parsing, drawing
tests/run-report-test.sh       # Report a Problem: GitHub link, JSON, sending to a local stub
tests/run-plugins-test.sh      # plugins, Fast Downloads and screen-share hiding, offline (./build.sh first)
tests/run-video-test.sh        # Video Downloader, offline (scripts/video-helpers.sh first)
tests/run-plus-test.sh         # Video+ player, offline
tests/run-dns-test.sh          # DNS over HTTPS (needs the internet)
tests/run-vpn-test.sh          # WARP, Tor and the WebRTC guard end to end (needs the internet; ./build.sh first)
cd desktop && npm test && npm run test:app && npm run test:subs && npm run test:plugins && npm run test:video && npm run test:plus && node test/vpn.e2e.js
```

## Known limitations

- The macOS build is tested most. Windows builds have been used on real machines; the Linux AppImage comes from CI
  and has seen the least use.
- **On Linux the window can't be see-through yet:** the opacity slider does nothing there. It's the next milestone on
  the roadmap ([#3](https://github.com/SFWBrowser/SFW-Browser/issues/3)). Staying on top works.
- On Linux some desktops only deliver the panic key while a browser window has focus. Ubuntu 23.10 and later may block the AppImage sandbox (see Ubuntu's notes on unprivileged user
  namespaces).
- Chrome 127 and later lock cookies on Windows so that only Chrome can read them; after importing, sign in again
  on those sites. Passwords usually still come across.
- WARP is Cloudflare's free service and some networks block it. Pages then wait and Settings says so; pick Tor, or
  Off to browse without the VPN.

Something wrong? [Open an issue](https://github.com/SFWBrowser/SFW-Browser/issues).

## License

[MIT](LICENSE). The Bagel Fat One font in `brand/` is under the SIL Open Font License 1.1 (`brand/bagel-fat-one-OFL.txt`). Cloudflare WARP, Tor, EasyList, EasyPrivacy and AdGuard are separate projects by their owners and
are not affiliated with SafeForWork Browser.
