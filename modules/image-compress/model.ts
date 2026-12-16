import type { Effort } from './settings';

/** Images smaller than this are left out of the list: there is too little to gain. */
export const MIN_IMAGE_BYTES = 100 * 1024;

/** oxipng's preset for each effort. */
export function levelFor(effort: Effort): number {
  return effort === 'thorough' ? 4 : 2;
}

/** JPEGs whose long edge is over this many pixels may be downscaled to it… */
export const MAX_EDGE = 2560;
/** …and saved again at this quality (mozjpeg, the original's chroma subsampling). */
export const JPEG_QUALITY = 92;

/**
 * The size a JPEG would be downscaled to, or null when it stays as it is. From the size the media library recorded,
 * so an estimate: the optimiser reads the file itself, and keeps a photo as it is when downscaling saves little.
 */
export function downscaleTarget(v: { format: string; width: number; height: number }): { width: number; height: number } | null {
  const long = Math.max(v.width, v.height);
  if (v.format !== 'jpeg' || long <= MAX_EDGE) return null;
  const side = (n: number) => Math.max(1, Math.round((n * MAX_EDGE) / long));
  return v.width >= v.height ? { width: MAX_EDGE, height: side(v.height) } : { width: side(v.width), height: MAX_EDGE };
}

export type JobStatus =
  | { kind: 'pending' }
  | { kind: 'working' }
  | { kind: 'done'; newSize: number; resized?: { width: number; height: number }; copy?: string }
  | { kind: 'skipped' | 'failed'; reason: string };

/** Counts and bytes saved over the images run, for the summary. */
export function tally(items: { id: string; size: number }[], status: Record<string, JobStatus>) {
  let done = 0;
  let skipped = 0;
  let failed = 0;
  let saved = 0;
  for (const it of items) {
    const s = status[it.id];
    if (s?.kind === 'done') {
      done++;
      saved += it.size - s.newSize;
    } else if (s?.kind === 'skipped') skipped++;
    else if (s?.kind === 'failed') failed++;
  }
  return { done, skipped, failed, saved, finished: done + skipped + failed };
}
