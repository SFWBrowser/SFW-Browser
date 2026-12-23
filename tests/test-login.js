// Checks login.js: accounts appear on focus, a real click fills both fields, a scripted click does nothing.
// PLAYWRIGHT=<path to playwright> CHROMIUM=<path to Chromium> node test-login.js
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const page = await browser.newPage();
  // Stand-in for WebKit's reply-capable message handler.
  await page.addInitScript(() => {
    window.__asked = [];
    window.webkit = { messageHandlers: { sfwbLogin: { postMessage: async m => {
      window.__asked.push(m);
      if (m.accounts) return ['alice@example.com', 'bob'];
      if (m.fill === 'bob') return 's3cret';
      return null;
    } } } };
  });
  await page.addInitScript({ path: path.join(__dirname, '..', 'login.js') });
  await page.goto('file://' + path.join(__dirname, 'login.html'));
  await page.click('#search');
  await page.waitForTimeout(100);
  ok(await page.evaluate(() => document.documentElement.lastElementChild.tagName) === 'BODY', 'no list on a search box');
  await page.click('#email');
  await page.waitForTimeout(100);
  const box = await page.evaluate(() => { const h = document.documentElement.lastElementChild; const r = h.getBoundingClientRect();
    return h.tagName === 'DIV' ? { x: r.left, y: r.top, h: r.height } : null; });
  ok(box && box.h > 40, 'list of accounts appears under the email field');
  // A page script trying to click inside the list can't reach it (closed shadow root), and a scripted click on the host does nothing.
  await page.evaluate(() => document.documentElement.lastElementChild.click());
  ok(await page.inputValue('#pw') === '', 'scripted click fills nothing');
  // Second entry (bob): header ~22px, each row ~28px.
  await page.mouse.click(box.x + 30, box.y + 22 + 28 + 14);
  await page.waitForTimeout(100);
  ok(await page.inputValue('#email') === 'bob', 'real click fills the username');
  ok(await page.inputValue('#pw') === 's3cret', 'real click fills the password');
  ok(await page.evaluate(() => document.documentElement.lastElementChild.tagName) === 'BODY', 'list closes after filling');
  // Straight from one field to the next: the first one's closing timer (150 ms) must leave the new list open.
  const open = () => page.evaluate(() => document.documentElement.lastElementChild.tagName === 'DIV');
  await page.focus('#email');
  await page.waitForTimeout(300);
  await page.focus('#pw');
  await page.waitForTimeout(400);
  ok(await open(), 'the list stays when moving to the password field');
  await page.focus('#search');
  await page.waitForTimeout(400);
  ok(!await open(), 'the list closes when moving to another field');
  // A strict site: Trusted Types and no inline styles.
  await page.route('https://strict.test/', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body><input id="email" name="email"><input id="pw" type="password">',
    headers: { 'content-security-policy': "require-trusted-types-for 'script'; trusted-types 'none'; style-src 'none'" } }));
  await page.goto('https://strict.test/');
  await page.click('#email');
  await page.waitForTimeout(100);
  ok(await page.evaluate(() => { const h = document.documentElement.lastElementChild; return h.tagName === 'DIV' && h.getBoundingClientRect().height > 80 && h.getBoundingClientRect().top > 5; }), 'the list appears on a strict site too');
  await browser.close();
  console.log(fails ? fails + ' failed' : 'all passed');
  process.exit(fails ? 1 : 0);
})();
