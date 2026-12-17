# SFW Browser for Windows and Linux

The Windows and Linux version of SFW Browser, built with Electron. It does what the macOS version in the folder
above does (see `../README.md` for the features); this file covers how to run, build and test it.

## Run

Needs Node.js 22.13 or later (the tests use `node:sqlite`).

```sh
npm install
npm start                      # runs the app from this folder
npm start -- https://example.com   # opens these addresses instead of the last session
```

`npm start` first copies `fill.js`, `login.js`, `adskip.js` and `subs.js` from the folder above into `inject/`, so both
versions use the same scripts. Set `SFWB_USER_DATA=/some/folder` to keep settings, history and passwords somewhere
other than the usual place (handy for trying things out).

## Build

```sh
npm run dist:win     # dist/SFW-Browser-Setup-0.4.2.exe, an installer with a setup wizard (x64)
npm run dist:linux   # dist/SFW-Browser-0.4.2.AppImage (x64)
```

Both first run `scripts/helpers.js`, which puts the VPN's helpers in `helpers/<win|mac|linux>/`: wireproxy (userspace
WireGuard for Cloudflare WARP, ISC licence), built from source with Go, and Tor from the Tor Project's expert bundle,
checked against pinned checksums. Building needs Go and an internet connection the first time.

Nothing is signed. The Windows installer builds on macOS and Linux too, and so does the AppImage on macOS.
Windows SmartScreen warns about unsigned installers: click More info, then Run anyway.

## Test

```sh
npm test             # unit tests: address completion, ad blocker allow list, password CSV, the importer, the bookmarks tree, Report a Problem
npm run test:app     # runs the app through Playwright and checks it end to end
npm run test:subs    # "Keep subtitles opaque" end to end, offline (local pages; every other host name is refused)
npm run test:report  # Report a Problem end to end, offline, against a local stub of the report service
npm run test:hardening  # permissions, the VPN holding pages, panic, session saving and accessibility fixes, offline
node test/vpn.e2e.js # the VPN: traffic leaves through WARP, then Tor (needs the internet and npm run helpers)
```

`test:app` needs Playwright (`npm install --no-save playwright`, or point `PLAYWRIGHT` at an installed copy). It
serves its test pages on 127.0.0.1 and downloads only the ad blocker's scriptlet resources from GitHub.
The importer test builds fake Chrome, Opera and Firefox profiles (Windows and Linux layouts) in a temporary folder and
encrypts their cookies and passwords with a test key.

## How it is put together

| File | What it does |
|---|---|
| `main.js` | Windows, tabs, the hover toolbar, shortcuts, panic, downloads, storage, and the API of the browser's own pages |
| `preload.js` | Runs in every frame: gives `sfwb://` pages their bridge, and gives websites `fill.js`, `login.js`, `adskip.js` and `subs.js` |
| `adblock.js` | The ad blocker: Ghostery's engine with EasyList, EasyPrivacy, AdGuard Turkish and uBlock Origin's rules for YouTube |
| `import.js` | Reads bookmarks, history, cookies and passwords from Chromium-based browsers and from Firefox and its forks |
| `lib.js` | Address completion, the allow list check, password CSV, DNS choices, panic shortcut rules, the bookmarks tree |
| `pages/` | The toolbar (with the bookmarks bar and the star), find bar, history, bookmark manager, downloads, settings and import pages, served as `sfwb://…` |

Each window is a frameless `BaseWindow` holding one `WebContentsView` per tab, plus two more for the toolbar and the
find bar, which are shown over the page. Only `sfwb://` pages can call the main process; websites can't open them.

Data lives in the user data folder (`%APPDATA%\SFW Browser` on Windows, `~/.config/SFW Browser` on Linux):
`settings.json`, `history.json`, `bookmarks.json`, `adblock-engine.bin`, and `passwords.bin`, which is encrypted with
the system's key store (DPAPI on Windows, the keyring on Linux). `bookmarks.json` is a tree whose root is the bookmarks
bar (folders have `children`, order is the array order). The first start after an update from the old flat list puts
bookmarks without a folder on the bar and turns folder paths such as `Chrome/Work` into nested folders, and keeps the
old file as `bookmarks-v1.json`.

## Differences from the macOS version

- Shortcuts use Ctrl, as in Chrome on Windows: Ctrl in place of ⌘ in the shortcut table in `../README.md`, with these
  differences:

  | Shortcut | Action |
  |---|---|
  | Ctrl+Alt+Up / Ctrl+Alt+Down | More opaque / more transparent (⌥⌘↑ / ⌥⌘↓ on macOS) |
  | Ctrl+Alt+T | Keep on top (⌥⌘T on macOS) |
  | Alt+Left / Alt+Right | Back / forward |

  There is no menu bar: right-click the tab bar for New Tab, Reopen Closed
  Tab, History, Bookmark Manager, Show/Hide Bookmarks Bar, Downloads, Find on Page, import and export, and Settings.
  Double-click the empty tab bar to maximize the window, and again to restore it.
- Opacity works on Windows; on Linux the window manager decides, and the slider may do nothing.
- Chrome 127 and later lock cookies on Windows with app-bound encryption ("v20"), which only Chrome itself can read.
  The importer counts them and asks you to sign in again on those sites. Passwords are usually still readable.
- Passwords from Firefox-based browsers come in through a CSV export, as on macOS. Safari and Arc are macOS only.
- On Linux, Chromium cookies and passwords are read with the keyring's key (`secret-tool`) or Chromium's built-in one.
- On Linux the browser runs through XWayland under Wayland, so the hover toolbar, moving the window and keep-on-top
  work. Some desktops only deliver the global panic shortcut while one of the browser's windows has focus.
- Ubuntu 23.10 and later block the sandbox that AppImages of Chromium-based apps use; if it doesn't start, see
  Ubuntu's notes on unprivileged user namespaces (AppArmor). The browser doesn't turn the sandbox off by itself.
- With the VPN on, pages wait until the tunnel is up (a few seconds for WARP, up to a minute for Tor) rather than load
  around it, and WebRTC is kept inside the tunnel so sites can't see your address that way. If the tunnel can't connect
  or drops, pages keep waiting (the shield turns red and its panel offers Retry); only turning the VPN off lets them go
  out directly.
- Sites get no camera, microphone, location, notifications or clipboard reading, and aren't asked about them; links to
  other apps don't open, except `mailto:`.
- If the system won't take the panic shortcut, Settings says so, and the shortcut still works while the browser is in
  front.
