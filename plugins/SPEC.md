# Plugins, version 1

Both apps (macOS in Swift, Windows and Linux in Electron) read the same plugin folders, so one plugin
works everywhere. Version 1 ships two official plugins, Fast Downloads (aria2) and Video Downloader
(yt-dlp), and lays the ground for third-party plugins and a catalog later.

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
- Optional `"popupSize": [width, height]`, default `[320, 380]`.
- `helpers`: per platform, the name of the bundled binary in the app's helpers folder (built and checksum-pinned by
  `build.sh` / `desktop/scripts/helpers.js`, like wireproxy and Tor). Helpers are never downloaded at runtime.

## Host behaviour (both apps)

- **Plugins page** (`sfwb://plugins`, menu Settings > Plugins, also a link in Settings): one card per plugin with
  icon, name, version, description, an on/off switch, its settings (rendered from `settings`), and "Show only
  enabled". Catalog search, install and remove come later; leave the layout room for them.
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

- A small floating "Download video" button over a video that is playing (top-right corner of the video, appears
  on hover, disappears in fill-window mode until hovered, hidden while panicked, honours Reduce Motion).
- Click: quality menu (Best, 1080p, 720p, 480p, Audio only); yt-dlp fetches the page URL (with the page's cookies
  for signed-in sites, via a temporary cookies file deleted afterwards) and ffmpeg merges. Plain `<video src>`
  files that aren't blob: URLs may go to Fast Downloads directly when that plugin is on.
- DRM-protected video (Encrypted Media Extensions in use) shows "This video is protected and can't be saved"
  and never tries to bypass it.
- **Offline library**: the plugin's popup lists saved videos (thumbnail, title, site, size), plays them in a tab
  without network (`sfwb://offline/<id>`), shows the file in the folder, deletes. Files in Movies/SFW Browser (macOS)
  or Videos/SFW Browser (Windows, Linux).
- Network: same route as pages (yt-dlp `--proxy`). yt-dlp is updated with the app, never self-updates.

## Hide from screen sharing (built in, not a plugin)

A Settings switch, "Hide from screen sharing and recordings", off by default. On: the browser's windows,
popovers and panels don't appear in screen sharing, screenshots or recordings (macOS `NSWindow.sharingType = .none`
on every window the app opens; Electron `setContentProtection(true)` on every BrowserWindow). Linux can't do this:
the switch is greyed out there. The setting notes that
some apps on recent macOS versions capture the screen in a way that still shows the window. Also a shortcut-free
menu item and a row in the shield panel.

## Fast Downloads popup contract

`sfwb.call('list')` returns `{ status, downloads: [{ id, name, state, done, total, speed, error }] }`, state one of
`active | waiting | paused | held | complete | error`. Calls `pause`, `resume`, `cancel`, `reveal` take `{ id }`;
`openFolder` takes nothing. The `progress` event carries the same object as `list`. aria2 starts with
`--pause=true` and uses the VPN's HTTP proxy with `--proxy-method=tunnel`; under Tor, magnets are ignored,
.torrent files are only saved, and restored torrents stay paused.
