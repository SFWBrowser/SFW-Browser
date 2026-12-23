// SFW Browser login autofill. Runs in its own content world: the page can't call the native handler.
// Focus a username or password field on a site with saved passwords: a small list of accounts appears; pick one to fill.
(() => {
  if (window.__sfwbLogin) return;
  window.__sfwbLogin = true;
  const H = window.webkit && webkit.messageHandlers && webkit.messageHandlers.sfwbLogin;
  if (!H) return;

  let accounts = null;   // asked once per page
  let host = null, field = null, filling = false;

  const visible = i => i.offsetParent !== null || i.getClientRects().length > 0;
  const textual = i => i instanceof HTMLInputElement && /^(text|email|tel|)$/.test(i.type) && visible(i);
  const isUser = i => textual(i) && /user|e-?mail|login|account|ident/i.test(
    [i.name, i.id, i.autocomplete, i.placeholder, i.getAttribute('aria-label')].join(' '));

  function fieldsFor(el) {
    const scope = el.form || document;
    const pw = [...scope.querySelectorAll('input[type=password]')].find(visible) || null;
    let user = null;
    if (el.type === 'password') {
      const before = [...scope.querySelectorAll('input')].filter(i => textual(i) && (i.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
      user = before[before.length - 1] || null;
    } else user = el;
    return { user, pw: el.type === 'password' ? el : pw };
  }

  function set(i, v) {
    if (!i) return;
    i.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v);
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function close() { if (host) host.remove(); host = null; }

  function show(el, list) {
    close();
    field = el;
    host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed' });
    const r = el.getBoundingClientRect();
    host.style.cssText = `position:fixed;z-index:2147483647;left:${r.left}px;top:${r.bottom + 4}px;`;
    // No innerHTML, and <style> only where there's nothing else: strict sites (Trusted Types, style-src) refuse them, also from here.
    const css = `
      div{font:13px -apple-system,system-ui;background:Canvas;color:CanvasText;border:1px solid #8886;border-radius:8px;
          box-shadow:0 6px 20px #0004;padding:4px;min-width:${Math.max(180, r.width)}px;color-scheme:light dark}
      button{display:block;width:100%;text-align:left;font:inherit;color:inherit;background:none;border:0;padding:6px 8px;border-radius:5px;cursor:default}
      button:hover{background:#8883} small{display:block;opacity:.55;padding:2px 8px 4px}`;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } catch { root.appendChild(document.createElement('style')).textContent = css; }   // WebKit before 16.4
    const box = root.appendChild(document.createElement('div'));
    box.appendChild(document.createElement('small')).textContent = 'Saved logins';
    for (const a of list) {
      const b = document.createElement('button');
      b.textContent = a || '(no username)';
      // Real clicks only: a page script can't pick an account by faking events.
      b.addEventListener('mousedown', e => e.preventDefault());
      b.addEventListener('click', async e => {
        if (!e.isTrusted) return;
        const pw = await H.postMessage({ fill: a });
        const f = fieldsFor(field);
        close();
        filling = true;   // moving through the fields to fill them doesn't open the list again
        try {
          if (f.user && a) set(f.user, a);
          if (f.pw && pw) set(f.pw, pw);
        } finally { filling = false; }
      });
      box.appendChild(b);
    }
    document.documentElement.appendChild(host);
  }

  document.addEventListener('focusin', async e => {
    const el = e.target;
    if (filling || !(el instanceof HTMLInputElement) || !e.isTrusted) return;
    const login = el.type === 'password' || isUser(el) || (textual(el) && el.form && el.form.querySelector('input[type=password]'));
    if (!login) return close();
    if (accounts === null) { try { accounts = await H.postMessage({ accounts: 1 }) || []; } catch { accounts = []; } }
    if (accounts.length && document.activeElement === el) show(el, accounts);
  }, true);
  document.addEventListener('focusout', () => setTimeout(() => { if (document.activeElement !== field) close(); }, 150), true);
  addEventListener('scroll', close, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }, true);
})();
