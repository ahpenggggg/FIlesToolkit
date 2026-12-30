import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pictureUri, previewKind } from './preview.ts';

test('photos and videos have previews, whatever the case of the extension', () => {
  assert.equal(previewKind('IMG_1.JPG'), 'photo');
  assert.equal(previewKind('clip.mp4'), 'video');
  assert.equal(previewKind('notes.pdf'), null);
  assert.equal(previewKind('README'), null);
});

test('picture addresses keep odd names intact and change with the file', () => {
  const file = { path: '/storage/emulated/0/A b/50% #1?.jpg', modified: 1700, size: 42 };
  assert.equal(pictureUri(file), 'file:///storage/emulated/0/A%20b/50%25%20%231%3F.jpg?v=1700-42');
  assert.notEqual(pictureUri(file), pictureUri({ ...file, size: 43 }));
});
