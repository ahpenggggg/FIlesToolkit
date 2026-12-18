/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakdown, percent, trail } from './model.ts';

test('breakdown sorts types and adds what the scan could not see', () => {
  const slices = breakdown(
    { total: 1000, free: 200 },
    {
      bytes: 500,
      categories: [
        { key: 'photos', bytes: 100, files: 10 },
        { key: 'videos', bytes: 400, files: 2 },
        { key: 'audio', bytes: 0, files: 0 },
      ],
    },
  );
  assert.deepEqual(
    slices.map((s) => [s.key, s.bytes]),
    [
      ['videos', 400],
      ['photos', 100],
      ['system', 300],
    ],
  );
});

test('no hidden slice when the scan saw everything', () => {
  assert.equal(breakdown({ total: 100, free: 50 }, { bytes: 60, categories: [{ key: 'other', bytes: 60, files: 1 }] }).length, 1);
});

test('percent rounds and shows slivers', () => {
  assert.equal(percent(1, 1000), '<1');
  assert.equal(percent(255, 1000), '26');
  assert.equal(percent(5, 0), '0');
});

test('trail lists the folders down to the path', () => {
  assert.deepEqual(trail('/s/0', 'Internal storage', '/s/0/Download/FFF'), [
    { path: '/s/0', name: 'Internal storage' },
    { path: '/s/0/Download', name: 'Download' },
    { path: '/s/0/Download/FFF', name: 'FFF' },
  ]);
  assert.equal(trail('/s/0', 'Internal storage', '/s/0').length, 1);
});
