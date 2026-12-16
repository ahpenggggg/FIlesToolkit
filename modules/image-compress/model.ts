import type { Effort } from './settings';

/** Images smaller than this are left out of the list: there is too little to gain. */
export const MIN_IMAGE_BYTES = 100 * 1024;

/** oxipng's preset for each effort. */
export function levelFor(effort: Effort): number {
  return effort === 'thorough' ? 4 : 2;
}

export type JobStatus =
  | { kind: 'pending' }
  | { kind: 'working' }
  | { kind: 'done'; newSize: number }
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
