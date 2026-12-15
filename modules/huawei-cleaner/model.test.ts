import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crumbs, displayName, isProtected, upFrom } from './model.ts';

const roots = [
  { path: '/storage/emulated/0', name: 'Internal storage' },
  { path: '/storage/1234-ABCD', name: 'SD card' },
];

test('the path bar goes Storage › volume › folders', () => {
  assert.deepEqual(crumbs(null, roots), [{ label: 'Storage', path: null }]);
  assert.deepEqual(crumbs('/storage/emulated/0/DCIM/Camera', roots), [
    { label: 'Storage', path: null },
    { label: 'Internal storage', path: '/storage/emulated/0' },
    { label: 'DCIM', path: '/storage/emulated/0/DCIM' },
    { label: 'Camera', path: '/storage/emulated/0/DCIM/Camera' },
  ]);
  assert.deepEqual(crumbs('/storage/1234-ABCD', roots).map((c) => c.label), ['Storage', 'SD card']);
});

test('up from a volume is the list of volumes', () => {
  assert.equal(upFrom('/storage/emulated/0', roots), null);
  assert.equal(upFrom('/storage/emulated/0/DCIM', roots), '/storage/emulated/0');
  assert.equal(upFrom('/storage/1234-ABCD/Music/A', roots), '/storage/1234-ABCD/Music');
});

test('volumes and the Android folder are never deleted', () => {
  assert.equal(isProtected('/storage/emulated/0', roots), true);
  assert.equal(isProtected('/storage/emulated/0/Android', roots), true);
  assert.equal(isProtected('/storage/emulated/0/Android/media/com.app', roots), true);
  assert.equal(isProtected('/storage/emulated/0/AndroidStuff', roots), false);
  assert.equal(isProtected('/storage/emulated/0/DCIM/a.jpg', roots), false);
  assert.equal(isProtected('/somewhere/else/a.jpg', roots), true);
});

test('Trash copies show the name they had', () => {
  assert.equal(displayName({ name: '..trashed-1798905126-IMG_00014.jpg.hwbk', copy: true }), 'IMG_00014.jpg');
  assert.equal(displayName({ name: '..trashed-1799773995-self (3).jpg.hwbk', copy: true }), 'self (3).jpg');
  assert.equal(displayName({ name: 'IMG_1.jpg', copy: false }), 'IMG_1.jpg');
});
