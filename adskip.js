// SFW Browser video-ad skipper, for ads that come from the site itself and so get past the filter lists.
// It mutes an ad that starts, jumps to its end and presses Skip; the real video then plays.
(() => {
  if (window.__sfwbAdSkip || window.top !== window) return;
  window.__sfwbAdSkip = true;
  const host = location.hostname;
  const youtube = /(^|\.)youtube\.com$/.test(host);
  const skipButtons = '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .videoAdUiSkipButton, [class*="skip-ad"], [class*="skipAd"], [class*="ad-skip"]';
  function tick() {
    if (document.hidden) return;   // out of sight (minimized, a background tab): checked again the moment it shows
    if (youtube) {
      const ad = document.querySelector('.html5-video-player.ad-showing video');
      if (ad && isFinite(ad.duration) && ad.duration > 0) { ad.muted = true; ad.currentTime = ad.duration; }
    }
    const b = document.querySelector(skipButtons);
    if (b && b.offsetParent !== null) b.click();
  }
  const t = setInterval(tick, 250);
  document.addEventListener('visibilitychange', tick);
  addEventListener('pagehide', () => clearInterval(t));
  if (youtube) {
    // Ad slots and banners around the player.
    const css = document.createElement('style');
    css.textContent = 'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer, #player-ads, .ytp-ad-overlay-container, ytd-promoted-sparkles-web-renderer { display: none !important; }';
    (document.head || document.documentElement).appendChild(css);
  }
})();
