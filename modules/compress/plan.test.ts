import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VideoAsset } from './engine.ts';
import { hdrLabel, outputSize, skipReason } from './plan.ts';

function video(over: Partial<VideoAsset>): VideoAsset {
  return {
    id: 'v', uri: 'content://v', name: 'v.mp4', size: 60e6, width: 1920, height: 1080, durationMs: 30_000,
    readable: true, fps: 30, videoBitrate: 16e6, rotation: 0, codedWidth: 1920, codedHeight: 1080,
    probedDurationMs: 30_000, cloudOnly: false, ...over,
  } as VideoAsset;
}

test('keeps the original resolution', () => {
  assert.deepEqual(outputSize(video({})), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize(video({ codedWidth: 3840, codedHeight: 2160 })), { width: 3840, height: 2160 });
  assert.deepEqual(outputSize(video({ codedWidth: 640, codedHeight: 360 })), { width: 640, height: 360 });
});

test('applies rotation and rounds odd sides down to even', () => {
  assert.deepEqual(outputSize(video({ rotation: 90 })), { width: 1080, height: 1920 });
  assert.deepEqual(outputSize(video({ codedWidth: 1080, codedHeight: 2400, rotation: 270 })), { width: 2400, height: 1080 });
  assert.deepEqual(outputSize(video({ codedWidth: 853, codedHeight: 481 })), { width: 852, height: 480 });
});

test('unreadable videos are skipped, HDR ones are not', () => {
  assert.equal(skipReason(video({})), null);
  assert.equal(skipReason(video({ hdr: true })), null);
  assert.match(skipReason(video({ readable: false })) ?? '', /read/);
});

test('HDR is kept only in H.265 with Keep HDR on', () => {
  assert.equal(hdrLabel({ hdr: false }, 'h265', true), null);
  assert.equal(hdrLabel({ hdr: true }, 'h265', true), 'HDR kept');
  assert.equal(hdrLabel({ hdr: true }, 'h265', false), 'HDR → SDR');
  assert.equal(hdrLabel({ hdr: true }, 'h264', true), 'HDR → SDR');
});
