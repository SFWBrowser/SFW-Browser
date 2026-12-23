// Updates: which version is newer, and which update.json is trusted. The whole update runs on Windows and Linux in
// .github/workflows/update-test.yml (update-ci.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../lib');

test('versions in order, a test build before its release', () => {
  for (const [a, b] of [['0.6.1', '0.6.0'], ['0.10.0', '0.9.9'], ['1.0.0', '0.99.99'], ['0.6.1', '0.6.1-test']]) {
    assert.ok(lib.newerVersion(a, b), `${a} is newer than ${b}`);
    assert.ok(!lib.newerVersion(b, a), `${b} isn't newer than ${a}`);
  }
  assert.ok(!lib.newerVersion('0.6.1', '0.6.1'));
});

test('update.json: only what the key signed, and only what reads as one', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  const file = { name: 'SFW-Browser-Setup-1.2.3.exe', size: 5, sha256: 'a'.repeat(64) };
  const make = (m, k = privateKey) => { const signed = JSON.stringify(m); return JSON.stringify({ signed, signature: crypto.sign(null, Buffer.from(signed), k).toString('base64') }); };
  const good = make({ version: '1.2.3', files: { win: file } });
  assert.equal(lib.updateManifest(good, key).files.win.name, file.name);
  assert.equal(lib.updateManifest(good, lib.UPDATE_KEY), null, 'another key');
  assert.equal(lib.updateManifest(good.replace('1.2.3', '1.2.4'), key), null, 'changed after signing');
  assert.equal(lib.updateManifest(make({ version: '1.2.3', files: { win: { ...file, name: '../x.exe' } } }), key), null, 'a name with a path');
  assert.equal(lib.updateManifest(make({ version: '1.2', files: { win: file } }), key), null, 'a version that is none');
  for (const junk of ['', '{}', 'null', '<html>']) assert.equal(lib.updateManifest(junk, key), null);
});

test('the macOS app trusts the same key', () => {
  assert.ok(fs.readFileSync(path.join(__dirname, '../../updates.swift'), 'utf8').includes(`static var key = "${lib.UPDATE_KEY}"`));
});
