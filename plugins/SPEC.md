# Plugins, version 1

Both apps (macOS in Swift, Windows and Linux in Electron) read the same plugin folders, so one plugin
works everywhere. Version 1 ships three official plugins, Fast Downloads (aria2), Video Downloader (yt-dlp) and
Video+ player, and lays the ground for third-party plugins and a catalog later.

## Layout

```
plugins/<id>/
  plugin.json     manifest
  icon.svg        toolbar icon, single colour, drawn with currentColor
  popup.html      optional: the small panel the toolbar icon opens
  popup.js, ...   optional: files the popup loads (relative paths only)
```

`plugin.json`:

```json
{
  "id": "fast-downloads",
  "name": "Fast Downloads",
  "version": "1.0.0",
  "description": "Splits downloads into parts, resumes them and, if you turn it on, opens magnet links and torrents.",
  "author": "SFW Browser",
  "official": true,
  "defaultEnabled": true,
  "icon": "icon.svg",
  "popup": "popup.html",
  "permissions": ["downloads", "helper"],
  "settings": [
    { "key": "split", "type": "number", "label": "Parts per download", "default": 8, "min": 1, "max": 16 },
    { "key": "torrents", "type": "boolean", "label": "Open magnet links and torrents", "default": false }
  ],
  "helpers": {
    "aria2c": { "mac": "...", "win": "...", "linux": "..." }
  }
}
```

- `id`: lowercase letters, digits and dashes. Folder name must equal it.
- `official: true` plugins live in the app bundle (`plugins/` in Resources) and carry native code in the host
  (a Swift file and a desktop JS module named after the id). Other plugins may not declare `helper` or
  `downloads` and get only `storage` and `activeTab` (version 1).
- A boolean setting may carry `"warning"`: text shown with Turn On Anyway / Cancel when the user turns it on.
- Optional `"popupSize": [width, height]`, default `[320, 380]`; `"popupSizeMac"` where the browser can use the system sound.
- `helpers`: per platform, the name of the bundled binary in the app's helpers folder (built and checksum-pinned by
  `build.sh` / `desktop/scripts/helpers.js`, like wireproxy and Tor). The one exception is Video Downloader, whose
  helpers are too big to bundle: it downloads them when it's turned on, pinned by checksums compiled into the app
  (see below); it has no `helpers` entry.

## Host behaviour (both apps)

- **Plugins page** (`sfwb://plugins`, menu Settings > Plugins, also a link in Settings): one card per plugin with
  icon, name, version, description, an on/off switch, its settings (rendered from `settings`), and "Show only
  enabled". Catalog search, install and remove come later; leave the layout room for them. A plugin with a download
  of its own (Video Downloader) shows it on its card while it's on and not ready: a line of text, a progress bar,
  Cancel (turns the plugin back off) or, after an error, Try Again.
- **State** in the app's data folder, `plugins.json`: `{ "<id>": { "enabled": bool, "settings": {...} } }`.
  Missing entries use `defaultEnabled` and each setting's `default`.
- **Toolbar**: each enabled plugin with a popup gets its icon next to the shield. Clicking it opens the popup with
  the same morph animation the shield panel uses (honour Reduce Motion). The popup runs as a page of its own, with
  no access to tabs or Node, and talks to the host only through `window.sfwb`:
  - `sfwb.storage.get(key)`, `sfwb.storage.set(key, value)`: per-plugin JSON storage, kept in `plugins.json`
    under `<id>.storage`
  - `sfwb.settings.get()`: the plugin's settings
  - `sfwb.on(event, fn)`: host events for this plugin (official plugins: download progress)
  - `sfwb.call(name, args)`: official plugins only, calls into their host module
- **Disabling** a plugin removes its icon, stops its helper and restores the app's own behaviour (for Fast
  Downloads: the current built-in download manager handles downloads).
- **Panic** closes plugin popups like the other popovers and keeps helpers running silently (no sounds, no
  notifications while panicked).
- **Network**: every helper uses the same route as pages. VPN on and connected: through the tunnel (wireproxy
  offers an HTTP proxy; Tor offers HTTPTunnelPort, or use SOCKS where the helper supports it). VPN chosen but down:
  hold (don't start transfers; resume when it's up). VPN off: direct.

## Fast Downloads (id `fast-downloads`, aria2)

- When enabled, every download the browser would start goes to aria2c over JSON-RPC on 127.0.0.1 with a random
  port and a random `--rpc-secret`, `--rpc-listen-all=false`. Split and connections from settings (default 8),
  `--continue=true`, cookies, referrer and user agent of the page passed through so signed-in downloads work.
- Downloads land in the user's Downloads folder; the browser's Downloads page shows aria2 downloads with progress,
  speed, pause, resume, cancel, show in folder. Paused and unfinished downloads survive an app restart (aria2
  `--save-session` / `--input-file` in the app's data folder).
- Torrents and magnet links: off by default. When the user turns the setting on, warn once: "Torrent peers connect
  directly, not through the VPN, so they see your real address. Many work networks also flag torrent traffic."
  Off: magnet links do nothing (or offer to turn the setting on). Never through Tor. `--seed-time=0` by default.
- Disabled: everything goes back to the built-in downloader.

## Video Downloader (id `video-downloader`, yt-dlp, ffmpeg)

- **Off by default.** yt-dlp and ffmpeg aren't in the app. The first time it's turned on (and whenever they're
  missing or the pinned version changed), the host downloads two archives for its platform from the GitHub release
  `helpers-video-1` of SFWBrowser/SFW-Browser (made and uploaded by `scripts/video-helpers.sh`): macOS (universal),
  Windows x64, Linux x64; other platforms show "Video Downloader isn't available for this computer yet." Each
  archive is checked against a size and SHA-256 compiled into the app (`VIDEO_HELPERS` in `desktop/lib.js`, the
  same table in `videodownloader.swift`; never a checksum fetched at runtime), then unpacked with the system's
  `tar` into `<data>/helpers/video/<version>/` (macOS: Application Support/SFW Browser; desktop: userData), with
  their licence and source files beside them (`yt-dlp-LICENSE.txt`, `ffmpeg-LICENSE.txt`, `ffmpeg-SOURCE.txt`). A
  `.verified` file, written last, names the archives; other versions are deleted. Only then is the plugin active.
- The download takes the pages' route, like the helpers' own transfers (below): through the VPN's local proxy when
  it's on and up, held ("Waiting for the VPN to connect") while it's on but down, direct only when it's off; a route
  change restarts it. It goes into a temporary `.download-<random>` folder that is deleted when it fails, is
  cancelled or ends (and at the next start after a quit). An archive that doesn't match is deleted, with "The
  download didn't match its checksum, so it was deleted. Try again later." On macOS the helpers run from the support
  folder: they're signed ad hoc, URLSession sets no quarantine flag, and the host strips any anyway (Gatekeeper
  stops quarantined programs that aren't notarized).
- Turning it off keeps the downloaded helpers (turning it on again needs no download).
- A small floating "Download video" button over a video that is playing (top-right corner of the video, appears
  on hover and fades after 1.5 s, works in full screen, honours Reduce Motion). Its script runs in an isolated world
  (macOS `WKContentWorld` "sfwb-video", Electron world 1001) inside a closed shadow root; the page can't see or
  call it. The host takes the frame's address from the frame itself, and refuses non-http(s) frames.
- Click: quality menu from `yt-dlp -J` (Best, each height when there are several, Audio only when offered apart).
  yt-dlp asks the page URL first, then the video's own `src` (a plain `<video src>` file is then saved as is),
  with the page's user agent, referer and cookies (a 0600 Netscape cookies file in a private temp folder, deleted
  after each run). ffmpeg merges into MP4. yt-dlp runs with `--ignore-config --no-plugin-dirs`, never
  self-updates, and is updated with the app (a new pinned version).
- Protected video is refused with "This video is protected and can't be saved." and never worked around: the page
  used Encrypted Media Extensions (`encrypted` event, `mediaKeys`), the site is a known DRM site (Netflix,
  Disney+, Prime Video and others: yt-dlp isn't even asked), yt-dlp reports DRM, or every format has `has_drm`.
- **Offline library**: the plugin's popup lists saved videos (thumbnail, title, site, size), plays them in a tab
  without network (`sfwb://offline/<id>`, Range requests served from the disk), shows the file in the folder,
  deletes (second click confirms). Files in Movies/SFW Browser (macOS) or Videos/SFW Browser (Windows, Linux).
- Network: the pages' route, as Fast Downloads: yt-dlp always gets an explicit `--proxy` (the secure-DNS proxy or
  the VPN's HTTP proxy; `""` for direct, so no proxy comes from the environment), HLS through yt-dlp's own
  downloader. With the VPN on but down, nothing starts ("Waiting for the VPN to connect") and running downloads
  restart on the new route when it changes.
- Disabled: no button in pages loaded after (open pages lose theirs), no yt-dlp runs, the library isn't served.

## Hide from screen sharing (built in, not a plugin)

A Settings switch, "Hide from screen sharing and recordings", off by default. On: the browser's windows,
popovers and panels don't appear in screen sharing, screenshots or recordings (macOS `NSWindow.sharingType = .none`
on every window the app opens; Electron `setContentProtection(true)` on every BrowserWindow). Linux can't do this:
the switch is greyed out there. The setting notes that
some apps on recent macOS versions capture the screen in a way that still shows the window. Also a shortcut-free
menu item and a row in the shield panel.

## Video+ player (id `video-plus`)

On by default. `page.js` runs in every frame of the websites, in a script world of the browser's own, and tells the host
which video or audio the person uses; its header lists the messages. The host (`videoplus.swift`,
`desktop/video-plus.js`) keeps one media in use for the whole browser:

- **Which one.** Only a media the person started (a press on it or on its player), or the page's main video playing with
  sound for a minute or more that isn't an ad, can become the one in use, and something silent never takes over from
  what is playing. When it goes (its tab closes, the page changes), another chosen one that is playing takes its place;
  a paused one doesn't, so the buttons never start something else.
- **Floating buttons** (none until picked): play/pause, back and forward 10 seconds, mute, volume down and up. Each is a
  small window of its own over all others and on every desktop, never takes the focus, is dragged anywhere and remembers
  its place. Their opacity and their opacity under the pointer are separate settings. They go with the panic key and with
  the last browser window.
- **Going on where it was left** (on): videos of two minutes or more, except live ones and addresses that name a time.
  Kept in `watched.json`, at most 1000, by a hash of the address, so the file names no site; nothing from private tabs;
  cleared with the history.
- **Skip intros** (on): presses the site's own button when one shows over the video. **Next episode** (off): when an
  episode ends, follows the page's link to the next one. Neither guesses: a site without them is left alone.
- **Speed**, 0.25 to 3, for each tab. **Skip silent parts** (off): plays them at 4 to 8 times the speed. **Noise removal**
  (off, 3 levels): a spectral gate on the page's own sound. Both need the sound of the player: Chromium gives it for
  files of the same site and streaming players, WebKit only for files; protected videos never. Where it isn't given, the
  panel says so. WebKit's playback also stops at each change of speed once a page listens to its sound, so on the Mac
  silent parts are skipped only with the next one.
- **Use the system sound** (Mac, macOS 14.2 or later, off; still being tried, so the released app doesn't offer it): both work on every site, because the browser takes the sound
  of its own pages from macOS instead (a CoreAudio process tap, `systemsound.swift`). Turning it on first shows what that
  means: macOS asks for the System Audio Recording permission, and shows a recording indicator while it listens. It
  listens only while a video plays that needs it, hears only this browser, and keeps nothing.

## Video+ player popup contract

`sfwb.call('state')` returns `{ media: { title, playing, live, sound } or null, rate, prefs, cannot }`, `sound` one of
`ok | blocked | asking | null`, `cannot` (Mac only) the names of preferences that don't work there. `set` takes
`{ key, value }` (a preference), `rate` takes `{ rate }` (the tab in use); both return the same object, and so does the
`state` event.

## Fast Downloads popup contract

`sfwb.call('list')` returns `{ status, downloads: [{ id, name, state, done, total, speed, error }] }`, state one of
`active | waiting | paused | held | complete | error`. Calls `pause`, `resume`, `cancel`, `reveal` take `{ id }`;
`openFolder` takes nothing. The `progress` event carries the same object as `list`. aria2 starts with
`--pause=true` and uses the VPN's HTTP proxy with `--proxy-method=tunnel`; under Tor, magnets are ignored,
.torrent files are only saved, and restored torrents stay paused.

## Video Downloader popup contract

`sfwb.call('list')` returns `{ setup, status, jobs: [{ id, title, site, quality, state, done, total, speed, error }],
videos: [{ id, title, site, size, thumb, added }] }`, job state one of `active | waiting | paused | held | error`,
`thumb` a data: URL or `""`, videos newest first. `setup` is the helpers' download, `{ state, text, done, total }`
(bytes), state one of `held | downloading | installing | error | unsupported | ready`; until it's `ready` the popup
shows `text`, a progress bar while downloading, Cancel (held or downloading) or Try Again (error), and says what is
downloaded and under which licences. Calls `pause`, `resume`, `cancel` take a job's `{ id }`; `play`, `reveal`,
`delete` a video's; `openFolder`, `retrySetup` and `cancelSetup` (the plugin turns off) take nothing. The `progress`
event carries the same object as `list`.
