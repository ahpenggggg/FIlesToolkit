import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CleanItem } from './engine.ts';
import { REVIEW_BYTES, apkLabel, defaultSelection, displayName, isRestorable, needsReview, resultRows } from './model.ts';

function item(over: Partial<CleanItem>): CleanItem {
  return { path: '/storage/emulated/0/a', name: 'a', kind: 'temp', isDirectory: false, size: 10, files: 1, modified: 0, ...over };
}

const MB = 1024 * 1024;

test('only items over 50 MB need checking first', () => {
  assert.equal(needsReview(item({ size: 50 * MB })), false);
  assert.equal(needsReview(item({ size: 50 * MB + 1 })), true);
  assert.equal(REVIEW_BYTES, 50 * MB);
});

test('everything up to 50 MB is selected; bigger items are not', () => {
  const small = item({ path: '/s', size: 3 * MB });
  const big = item({ path: '/b', size: 60 * MB, kind: 'orphanApp', isDirectory: true });
  assert.deepEqual([...defaultSelection([small, big])], ['/s']);
});

test('only files in Trash can be restored', () => {
  assert.equal(isRestorable(item({ name: '.trashed-1999999999-IMG_2.jpg', kind: 'trash' })), true);
  assert.equal(isRestorable(item({ name: '..trashed-1798905126-IMG_00014.jpg.hwbk', kind: 'trash' })), true);
  assert.equal(isRestorable(item({ name: '.trashed-1700000000-IMG_1.jpg', kind: 'expiredTrash' })), true);
  assert.equal(isRestorable(item({ name: '.pending-1700000000-VID.mp4', kind: 'expiredPending' })), false);
  assert.equal(isRestorable(item({ name: 'report.tmp', kind: 'temp' })), false);
});

test('big files in Trash stay in the Trash section, unselected', () => {
  const big = item({ path: '/t', name: '..trashed-1999999999-VID.mp4.hwbk', kind: 'trash', size: 300 * MB });
  const rows = resultRows([big, item({ path: '/x', size: 60 * MB })]);
  const row = rows.find((r) => r.type === 'item' && r.item.path === '/t');
  assert.equal(row?.type === 'item' && row.section, 'trash');
  assert.equal(row?.type === 'item' && row.review, false);
  assert.equal(defaultSelection([big]).has('/t'), false);
});

test('MediaStore prefixes are dropped from names', () => {
  assert.equal(displayName(item({ name: '.trashed-1700000000-IMG_1.jpg', kind: 'expiredTrash' })), 'IMG_1.jpg');
  assert.equal(displayName(item({ name: '.trashed-1999999999-IMG_2.jpg', kind: 'trash' })), 'IMG_2.jpg');
  assert.equal(displayName(item({ name: '..trashed-1798905126-IMG_00014.jpg.hwbk', kind: 'trash' })), 'IMG_00014.jpg');
  assert.equal(displayName(item({ name: '..trashed-1799773995-self (3).jpg.hwbk', kind: 'trash' })), 'self (3).jpg');
  assert.equal(displayName(item({ name: '.pending-1700000000-VID.mp4', kind: 'expiredPending' })), 'VID.mp4');
  assert.equal(displayName(item({ name: 'report.tmp' })), 'report.tmp');
});

test('big items are listed once, first, to check; the rest by kind, biggest first', () => {
  const rows = resultRows([
    item({ path: '/t1', size: 5 }),
    item({ path: '/big', size: 80 * MB, kind: 'temp' }),
    item({ path: '/e', size: 0, kind: 'emptyFolder', isDirectory: true }),
    item({ path: '/t2', size: 9 }),
  ]);
  assert.deepEqual(
    rows.map((r) => (r.type === 'head' ? `head:${r.section}:${r.count}` : r.item.path)),
    ['head:review:1', '/big', 'head:temp:2', '/t2', '/t1', 'head:emptyFolder:1', '/e'],
  );
  assert.equal(rows.filter((r) => r.type === 'item' && r.review).length, 1);
});

test('APKs are never locked for checking; only those whose app is installed are selected', () => {
  const installed = item({ path: '/i.apk', kind: 'apk', size: 90 * MB, apk: { app: 'Maps', version: '11.2', status: 'installed' } });
  const newer = item({ path: '/n.apk', kind: 'apk', apk: { app: 'Maps', version: '12.0', status: 'newer' } });
  const missing = item({ path: '/m.apk', kind: 'apk', apk: { app: 'Game', version: '1.0', status: 'notInstalled' } });
  const bundle = item({ path: '/b.xapk', kind: 'apk', apk: { app: null, version: null, status: 'unknown' } });
  assert.equal(needsReview(installed), false);
  assert.deepEqual([...defaultSelection([installed, newer, missing, bundle])], ['/i.apk']);
  assert.equal(apkLabel(installed), 'Maps 11.2 · Installed');
  assert.equal(apkLabel(bundle), "Can't check");
  assert.equal(apkLabel(item({ name: 'a.tmp' })), null);
});
