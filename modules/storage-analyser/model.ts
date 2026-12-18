import type { IconName } from '@/ui/theme';
import type { Category, StorageScan, Volume } from './engine';

export const CATEGORY_INFO: Record<Category, { label: string; icon: IconName }> = {
  videos: { label: 'Videos', icon: 'movie-open-outline' },
  photos: { label: 'Photos & images', icon: 'image-outline' },
  audio: { label: 'Audio', icon: 'music-note-outline' },
  documents: { label: 'Documents', icon: 'file-document-outline' },
  archives: { label: 'Archives', icon: 'zip-box-outline' },
  apps: { label: 'Installer files', icon: 'android' },
  other: { label: 'Other files', icon: 'file-outline' },
};

export type SliceKey = Category | 'system';

export interface Slice {
  key: SliceKey;
  label: string;
  bytes: number;
  files: number | null;
}

/**
 * What the used space is made of: the scanned files by type, biggest first (empty types left out), then what the
 * walk couldn't see (apps, their data, the system, other users), the rest of the used space.
 */
export function breakdown(volume: Pick<Volume, 'total' | 'free'>, scan: Pick<StorageScan, 'bytes' | 'categories'>): Slice[] {
  const slices: Slice[] = scan.categories
    .filter((c) => c.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
    .map((c) => ({ key: c.key, label: CATEGORY_INFO[c.key].label, bytes: c.bytes, files: c.files }));
  const hidden = volume.total - volume.free - scan.bytes;
  if (hidden > 0) slices.push({ key: 'system', label: 'Apps, app data & system', bytes: hidden, files: null });
  return slices;
}

/** A whole percentage of [whole], "<1" for a sliver. */
export function percent(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0';
  const p = (part / whole) * 100;
  return p < 1 ? '<1' : String(Math.round(p));
}

/** The folders from [root] down to [path], for the path bar: [{ path, name }]. */
export function trail(root: string, rootName: string, path: string): { path: string; name: string }[] {
  const out = [{ path: root, name: rootName }];
  if (path === root || !path.startsWith(`${root}/`)) return out;
  let at = root;
  for (const part of path.slice(root.length + 1).split('/')) {
    at = `${at}/${part}`;
    out.push({ path: at, name: part });
  }
  return out;
}
