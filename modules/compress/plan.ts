import type { VideoAsset } from './engine';

/** Videos smaller than this are hidden: not worth compressing. */
export const AUTO_MIN_VIDEO_BYTES = 5 * 1024 * 1024;

/**
 * The one "High quality" preset: looks like the original at a fraction of its size. Resolution and frame rate are
 * kept; preset medium, RF 24, aq-mode 3. Fixed on purpose: only the codec can be chosen.
 */
export const HANDBRAKE = {
  /** Constant quality: lower is finer and bigger. Keep in step with HandBrake.RF in Transcoder.kt. */
  rf: 24,
  summary: 'original resolution & frame rate · RF 24 · preset medium · AAC 128 kbps',
} as const;

/** The output size as it plays (rotation applied): the source's, with even sides (4:2:0 needs them). */
export function outputSize(v: VideoAsset): { width: number; height: number } {
  const turned = v.rotation === 90 || v.rotation === 270;
  const cw = v.codedWidth || v.width;
  const ch = v.codedHeight || v.height;
  return { width: even(turned ? ch : cw), height: even(turned ? cw : ch) };
}

/** Why a video can't be compressed, or null. */
export function skipReason(v: VideoAsset): string | null {
  if (!v.readable) return "Can't read video";
  if ((v.probedDurationMs || v.durationMs) <= 0) return 'Unknown duration';
  if (v.hdr) return "HDR video isn't supported yet";
  return null;
}

function even(v: number) {
  return Math.max(2, v - (v % 2));
}
