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

`npm start` first copies `fill.js`, `login.js` and `adskip.js` from the folder above into `inject/`, so both
versions use the same scripts. Set `SFWB_USER_DATA=/some/folder` to keep settings, history and passwords somewhere
other than the usual place (handy for trying things out).

## Build

```sh
npm run dist:win     # dist/SFW-Browser-Setup-0.3.3.exe, an installer with a setup wizard (x64)
npm run dist:linux   # dist/SFW-Browser-0.3.3.AppImage (x64)
```

Both first run `scripts/helpers.js`, which puts the VPN's helpers in `helpers/<win|mac|linux>/`: wireproxy (userspace
WireGuard for Cloudflare WARP, ISC licence), built from source with Go, and Tor from the Tor Project's expert bundle,
checked against pinned checksums. Building needs Go and an internet connection the first time.

Nothing is signed. The Windows installer builds on macOS and Linux too, and so does the AppImage on macOS.
Windows SmartScreen warns about unsigned installers: click More info, then Run anyway.

## Test

```sh
npm test             # unit tests: address completion, ad blocker allow list, password CSV, the importer
npm run test:app     # runs the app through Playwright and checks it end to end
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
| `preload.js` | Runs in every frame: gives `sfwb://` pages their bridge, and gives websites `fill.js`, `login.js` and `adskip.js` |
| `adblock.js` | The ad blocker: Ghostery's engine with EasyList, EasyPrivacy, AdGuard Turkish and uBlock Origin's rules for YouTube |
| `import.js` | Reads bookmarks, history, cookies and passwords from Chromium-based browsers and from Firefox and its forks |
| `lib.js` | Address completion, the allow list check, password CSV, DNS choices, panic shortcut rules |
| `pages/` | The toolbar, find bar, history, bookmarks, downloads, settings and import pages, served as `sfwb://…` |

Each window is a frameless `BaseWindow` holding one `WebContentsView` per tab, plus two more for the toolbar and the
find bar, which are shown over the page. Only `sfwb://` pages can call the main process; websites can't open them.

Data lives in the user data folder (`%APPDATA%\SFW Browser` on Windows, `~/.config/SFW Browser` on Linux):
`settings.json`, `history.json`, `bookmarks.json`, `adblock-engine.bin`, and `passwords.bin`, which is encrypted with
the system's key store (DPAPI on Windows, the keyring on Linux).

## Differences from the macOS version

- Shortcuts use Ctrl, as in Chrome on Windows. There is no menu bar: right-click the tab bar for New Tab, Reopen Closed
  Tab, History, Bookmarks, Downloads, Find on Page, import and export, and Settings.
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
  around it, and WebRTC is kept inside the tunnel so sites can't see your address that way.
