/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorMessage, isCancelled } from './errors.ts';
import { listSummary, plural } from './format.ts';
import { matchRank, nameMatches, normalizeQuery } from './search.ts';
import { toggled } from './sets.ts';

test('plural picks the word for the count', () => {
  assert.equal(plural(1, 'file'), '1 file');
  assert.equal(plural(0, 'file'), '0 files');
  assert.equal(plural(3, 'folder has', 'folders have'), '3 folders have');
});

test('listSummary names the first two and counts the rest', () => {
  assert.equal(listSummary(['a']), 'a');
  assert.equal(listSummary(['a', 'b']), 'a, b');
  assert.equal(listSummary(['a', 'b', 'c', 'd']), 'a, b +2 more');
});

test('errorMessage reads a rejection', () => {
  assert.equal(errorMessage(new Error('Disk full')), 'Disk full');
  assert.equal(errorMessage('plain'), 'plain');
  assert.equal(errorMessage({}, 'Wrong password.'), 'Wrong password.');
  assert.equal(errorMessage(null), 'null');
  assert.equal(isCancelled({ code: 'E_CANCELLED' }), true);
  assert.equal(isCancelled(new Error('x')), false);
});

test('toggled adds or removes without changing the original', () => {
  const start = new Set(['a']);
  assert.deepEqual([...toggled(start, 'b')], ['a', 'b']);
  assert.deepEqual([...toggled(start, 'a')], []);
  assert.deepEqual([...start], ['a']);
});

test('search matches names containing the text, ignoring case and outer spaces', () => {
  const q = normalizeQuery('  ABC-12 ');
  assert.equal(q, 'abc-12');
  assert.equal(nameMatches('ABC-123.mp4', q), true);
  assert.equal(nameMatches('xabc-12y', q), true);
  assert.equal(nameMatches('ABD-123.mp4', q), false);
  assert.equal(nameMatches('anything', normalizeQuery('   ')), true);
});

test('matchRank puts whole names first, then starts', () => {
  const names = ['My Camera', 'Camera roll', 'camera'];
  assert.deepEqual([...names].sort((a, b) => matchRank(a, 'camera') - matchRank(b, 'camera')), ['camera', 'Camera roll', 'My Camera']);
});
