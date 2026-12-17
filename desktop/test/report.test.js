// Report a Problem: the JSON body, the GitHub issue address and the failure wording. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib');

test('report body: email and page only when given, the honeypot always empty', () => {
  assert.deepEqual(lib.reportBody({ message: 'The video stutters', email: 'me@example.com', version: '0.4.0', os: 'Windows 11 (10.0.22631) x64', page: 'https://example.com/' }),
    { message: 'The video stutters', email: 'me@example.com', source: 'app', version: '0.4.0', os: 'Windows 11 (10.0.22631) x64', page: 'https://example.com/', website: '' });
  const bare = lib.reportBody({ message: 'The video stutters', email: '', version: '0.4.0', os: 'Linux 6.8.0 x64', page: null });
  assert.deepEqual(Object.keys(bare), ['message', 'source', 'version', 'os', 'website']);
});

test('os label and email check', () => {
  assert.equal(lib.osLabel('win32', '10.0.22631', 'x64'), 'Windows 11 (10.0.22631) x64');
  assert.equal(lib.osLabel('win32', '10.0.19045', 'x64'), 'Windows 10 (10.0.19045) x64');
  assert.equal(lib.osLabel('linux', '6.8.0-45-generic', 'x64'), 'Linux 6.8.0-45-generic x64');
  assert.equal(lib.osLabel('darwin', '15.2.0', 'arm64'), 'macOS 15.2.0 arm64');
  assert.ok(lib.emailOK('') && lib.emailOK('a@b.co'));
  assert.ok(!lib.emailOK('a@b') && !lib.emailOK('a b@c.de'));
});

test('GitHub issue address: the form fields, encoded, title on one line', () => {
  const msg = 'Pages go blank & sound stops.\nSteps: open a video, press Ctrl+F; 100% of the time. Emoji 🦎 too.';
  const u = new URL(lib.githubIssueURL(msg, '0.4.0', 'Windows 11 (10.0.22631) x64'));
  assert.equal(u.origin + u.pathname, 'https://github.com/SFWBrowser/SFW-Browser/issues/new');
  const q = Object.fromEntries(u.searchParams);
  assert.deepEqual(q, { template: 'problem.yml', title: 'Pages go blank & sound stops. Steps: open a video, press Ctr',
    what: msg, version: '0.4.0', os: 'Windows 11 (10.0.22631) x64', source: 'app' });
  assert.ok(!lib.githubIssueURL('a & b c d e f', '1', 'x').includes(' '), 'spaces encoded');
  assert.doesNotThrow(() => lib.githubIssueURL('broken \ud800 surrogate text', '1', 'x'));
});

test('GitHub issue address: a long message is trimmed to fit', () => {
  const long = 'Ünïcode 🦎 and plain words. '.repeat(800);
  const s = lib.githubIssueURL(long, '0.4.0', 'Linux 6.8.0 x64');
  assert.ok(s.length <= lib.MAX_ISSUE_URL && s.length > lib.MAX_ISSUE_URL - 200, 'length ' + s.length);
  const q = new URL(s).searchParams;
  assert.ok(q.get('what').endsWith('…') && long.startsWith(q.get('what').slice(0, -1)));
  assert.equal(q.get('version'), '0.4.0');
  assert.equal(q.get('source'), 'app');
});

test('failure wording', () => {
  assert.match(lib.reportError(503, 'mail-not-configured'), /isn't set up/);
  assert.match(lib.reportError(429, 'rate-limited'), /Too many reports/);
  assert.match(lib.reportError(429, 'busy'), /busy today/, 'the daily cap for everyone, not this network');
  assert.match(lib.reportError(400, 'invalid'), /didn't accept/);
  assert.match(lib.reportError(0, null), /couldn't be reached/);
  assert.match(lib.reportError(0, null, true), /in time/);
  assert.match(lib.reportError(500, undefined), /error 500/);
});
