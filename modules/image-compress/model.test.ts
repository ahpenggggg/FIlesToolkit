/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { levelFor, tally, type JobStatus } from './model.ts';

test('effort picks the oxipng preset', () => {
  assert.equal(levelFor('standard'), 2);
  assert.equal(levelFor('thorough'), 4);
});

test('tally counts results and the bytes saved', () => {
  const items = [
    { id: 'a', size: 1000 },
    { id: 'b', size: 500 },
    { id: 'c', size: 300 },
    { id: 'd', size: 200 },
  ];
  const status: Record<string, JobStatus> = {
    a: { kind: 'done', newSize: 800 },
    b: { kind: 'skipped', reason: 'Already as small as it gets' },
    c: { kind: 'failed', reason: 'x' },
    d: { kind: 'working' },
  };
  assert.deepEqual(tally(items, status), { done: 1, skipped: 1, failed: 1, saved: 200, finished: 3 });
});
