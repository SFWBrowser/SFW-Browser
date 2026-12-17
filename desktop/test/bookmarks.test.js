// The bookmarks tree: migration from the flat list, order, moves, remove and undo. Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../lib');

const titles = n => n.children.map(c => c.title);
const v1 = [
  { title: 'A', url: 'https://a.com/', folder: '', date: 1 },
  { title: 'C1', url: 'https://c1.com/', folder: 'Chrome/Bookmarks bar/Work', date: 2 },
  { title: 'B', url: 'https://b.com/', date: 3 },
  { title: 'C2', url: 'https://c2.com/', folder: 'Chrome', date: 4 },
  { title: 'F', url: 'https://f.com/', folder: 'Firefox', date: 5 },
  { title: 'C3', url: 'https://c3.com/', folder: 'Chrome/Bookmarks bar/Work', date: 6 },
];

test('migration: nothing is lost, un-foldered items go on the bar, folder paths become folders in first-seen order', () => {
  const root = lib.bmMigrate(structuredClone(v1));
  assert.equal(root.id, 'bar');
  assert.deepEqual(titles(root), ['A', 'Chrome', 'B', 'Firefox']);
  const chrome = root.children[1];
  assert.deepEqual(titles(chrome), ['Bookmarks bar', 'C2']);
  assert.deepEqual(titles(chrome.children[0]), ['Work']);
  assert.deepEqual(titles(chrome.children[0].children[0]), ['C1', 'C3']);
  const links = lib.bmLinks(root);
  assert.deepEqual(links.map(l => l.url).sort(), v1.map(b => b.url).sort());
  assert.equal(links.find(l => l.title === 'C3').date, 6, 'dates are kept');
  const ids = [];
  const walk = n => { for (const c of n.children) { ids.push(c.id); if (c.children) walk(c); } };
  walk(root);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.deepEqual(lib.bmMigrate(null).children, []);
  assert.deepEqual(lib.bmMigrate([{ title: 'x' }, null]).children, [], 'entries without an address are skipped');
});

test('migration: a version 2 tree is kept, missing ids are filled in above the highest', () => {
  const tree = { title: 'Bookmarks bar', children: [{ id: '7', title: 'x', url: 'https://x/' }, { title: 'F', children: [{ title: 'y', url: 'https://y/' }] }] };
  const root = lib.bmMigrate(tree);
  assert.equal(root, tree);
  assert.equal(root.children[0].id, '7');
  assert.ok(Number(root.children[1].id) > 7 && Number(root.children[1].children[0].id) > 7);
  assert.notEqual(root.children[1].id, root.children[1].children[0].id);
  assert.ok(root.next > Number(root.children[1].children[0].id));
});

test('add and move keep explicit order; drop indexes count the dragged item', () => {
  const root = lib.bmMigrate([]);
  const [a, b, c] = ['a', 'b', 'c'].map(t => lib.bmAdd(root, 'bar', { title: t, url: `https://${t}/` }));
  const f = lib.bmAdd(root, 'bar', { title: 'F', children: [] }, 0);
  assert.deepEqual(titles(root), ['F', 'a', 'b', 'c']);
  assert.ok(lib.bmMove(root, c.id, 'bar', 1));          // drop before a
  assert.deepEqual(titles(root), ['F', 'c', 'a', 'b']);
  assert.ok(lib.bmMove(root, c.id, 'bar', 4));          // drop after b (the end)
  assert.deepEqual(titles(root), ['F', 'a', 'b', 'c']);
  assert.ok(lib.bmMove(root, a.id, 'bar', 3));          // drop before c, from the left
  assert.deepEqual(titles(root), ['F', 'b', 'a', 'c']);
  assert.ok(lib.bmMove(root, b.id, f.id));              // into a folder, at its end
  assert.deepEqual(titles(root), ['F', 'a', 'c']);
  assert.deepEqual(titles(f), ['b']);
  assert.ok(lib.bmMove(root, a.id, f.id, 0));
  assert.deepEqual(titles(f), ['a', 'b']);
  assert.ok(lib.bmMove(root, b.id, 'bar', 0), 'out of a folder onto the bar');
  assert.deepEqual(titles(root), ['b', 'F', 'c']);
  assert.equal(lib.bmAdd(root, a.id, { title: 'z', url: 'https://z/' }), null, 'a link is not a folder');
});

test('a folder cannot move into itself or its subfolders', () => {
  const root = lib.bmMigrate([]);
  const f = lib.bmAdd(root, 'bar', { title: 'F', children: [] });
  const g = lib.bmAdd(root, f.id, { title: 'G', children: [] });
  assert.equal(lib.bmMove(root, f.id, f.id), false);
  assert.equal(lib.bmMove(root, f.id, g.id), false);
  assert.equal(lib.bmMove(root, 'bar', f.id), false, 'the bar itself stays put');
  assert.equal(lib.bmMove(root, 'nope', 'bar'), false);
  assert.ok(lib.bmMove(root, g.id, 'bar', 0));
  assert.deepEqual(titles(root), ['G', 'F']);
});

test('remove and restore put a folder back where it was, with its contents', () => {
  const root = lib.bmMigrate(structuredClone(v1));
  const chrome = root.children[1], n = lib.bmLinks(root).length;
  const removed = lib.bmRemove(root, chrome.id);
  assert.deepEqual(titles(root), ['A', 'B', 'Firefox']);
  assert.equal(lib.bmLinks(root).length, n - 3);
  lib.bmRestore(root, removed);
  assert.deepEqual(titles(root), ['A', 'Chrome', 'B', 'Firefox']);
  assert.equal(lib.bmLinks(root).length, n);
  assert.equal(lib.bmRemove(root, 'bar'), null);
});

test('folder paths are reused and the links feed address completion', () => {
  const root = lib.bmMigrate(structuredClone(v1));
  assert.equal(lib.bmFolderPath(root, 'Chrome/Bookmarks bar/Work'), root.children[1].children[0].children[0]);
  assert.equal(lib.bmFolderPath(root, ''), root);
  const urls = lib.bmLinks(root).map(l => l.url);
  assert.equal(lib.complete('c3', urls), '.com');
});
