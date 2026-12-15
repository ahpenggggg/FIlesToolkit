import type { IconName } from '@/ui/theme';
import type { Entry } from './engine';

export interface Root {
  path: string;
  name: string;
}

export interface Crumb {
  label: string;
  /** null = the list of storage volumes. */
  path: string | null;
}

/** The volume [path] is on. */
export function rootOf(path: string, roots: Root[]): Root | undefined {
  return roots.find((r) => path === r.path || path.startsWith(`${r.path}/`));
}

/** Where you are: Storage › Internal storage › DCIM › Camera. */
export function crumbs(path: string | null, roots: Root[]): Crumb[] {
  const trail: Crumb[] = [{ label: 'Storage', path: null }];
  const root = path == null ? undefined : rootOf(path, roots);
  if (path == null || !root) return trail;
  trail.push({ label: root.name, path: root.path });
  let at = root.path;
  for (const part of path.slice(root.path.length + 1).split('/').filter(Boolean)) {
    at = `${at}/${part}`;
    trail.push({ label: part, path: at });
  }
  return trail;
}

/** One folder up; a volume goes back to the list of volumes. */
export function upFrom(path: string, roots: Root[]): string | null {
  if (roots.some((r) => r.path === path)) return null;
  const up = path.slice(0, path.lastIndexOf('/'));
  return up.length > 0 ? up : null;
}

/** The Android folder and everything in it: apps keep their data there, so nothing in it can be deleted here. */
export function isProtected(path: string, roots: Root[]): boolean {
  const root = rootOf(path, roots);
  if (!root || path === root.path) return true;
  const rel = path.slice(root.path.length + 1);
  return rel === 'Android' || rel.startsWith('Android/');
}

/** The name people know: Huawei's "..trashed-1798905126-IMG_1.jpg.hwbk" is IMG_1.jpg. */
export function displayName(entry: Pick<Entry, 'name' | 'copy'>): string {
  if (!entry.copy) return entry.name;
  const match = /^\.\.?trashed-\d+-(.+)$/.exec(entry.name);
  return match ? match[1].replace(/\.hwbk$/, '') : entry.name;
}

export function entryIcon(entry: Pick<Entry, 'name' | 'isDirectory' | 'copy' | 'link'>): IconName {
  if (entry.link) return 'link-variant';
  if (entry.isDirectory) return 'folder';
  if (entry.copy) return 'delete-restore';
  const ext = entry.name.slice(entry.name.lastIndexOf('.') + 1).toLowerCase();
  if (['zip', 'rar', '7z', 'tar', 'gz', 'z01'].includes(ext)) return 'zip-box-outline';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'bmp'].includes(ext)) return 'file-image-outline';
  if (['mp4', 'mov', 'mkv', 'avi', 'webm', '3gp'].includes(ext)) return 'file-video-outline';
  if (['mp3', 'm4a', 'wav', 'flac', 'ogg', 'aac'].includes(ext)) return 'file-music-outline';
  if (ext === 'pdf') return 'file-pdf-box';
  if (ext === 'apk') return 'android';
  return 'file-outline';
}
