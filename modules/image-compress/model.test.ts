/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_EDGE, downscaleTarget, levelFor, tally, type JobStatus } from './model.ts';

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

test('only JPEGs over the limit are downscaled, keeping their shape', () => {
  assert.deepEqual(downscaleTarget({ format: 'jpeg', width: 4000, height: 6000 }), { width: 1707, height: MAX_EDGE });
  assert.deepEqual(downscaleTarget({ format: 'jpeg', width: 4032, height: 3024 }), { width: MAX_EDGE, height: 1920 });
  assert.equal(downscaleTarget({ format: 'jpeg', width: 2560, height: 1440 }), null);
  assert.equal(downscaleTarget({ format: 'png', width: 6000, height: 4000 }), null);
  assert.equal(downscaleTarget({ format: 'jpeg', width: 0, height: 0 }), null);
});
