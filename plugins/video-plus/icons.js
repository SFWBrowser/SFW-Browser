// The floating buttons, in the order they show: id, name, and the drawing (16 x 16, strokes). Also used by the desktop
// app's button windows; the Mac app has the same as system symbols (videoplus.swift).
const MEDIA_BUTTONS = [
  ['play', 'Play or pause', '<path class="f" d="M5 3l8 5-8 5z"/>'],
  ['back', 'Back 10 seconds', '<path d="M3.2 5.2A5.6 5.6 0 1 1 2.4 8.6M3 2.4v3h3"/>'],
  ['forward', 'Forward 10 seconds', '<path d="M12.8 5.2A5.6 5.6 0 1 0 13.6 8.6M13 2.4v3h-3"/>'],
  ['mute', 'Mute', '<path d="M2 6.2v3.6h2.4L7.6 12.6V3.4L4.4 6.2zM10.2 6l4 4M14.2 6l-4 4"/>'],
  ['down', 'Volume down', '<path d="M2 6.2v3.6h2.4L7.6 12.6V3.4L4.4 6.2zM10.2 8h4"/>'],
  ['up', 'Volume up', '<path d="M2 6.2v3.6h2.4L7.6 12.6V3.4L4.4 6.2zM10.2 8h4M12.2 6v4"/>'],
];
const MEDIA_PAUSE = '<path d="M5.5 3.5v9M10.5 3.5v9"/>', MEDIA_SOUND = '<path d="M2 6.2v3.6h2.4L7.6 12.6V3.4L4.4 6.2zM10 5.8a3 3 0 0 1 0 4.4M12 4a5.6 5.6 0 0 1 0 8"/>';
const mediaIcon = d => `<svg viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
