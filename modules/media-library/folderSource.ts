import { Platform } from 'react-native';
import { listSummary, plural } from '@/lib/format';
import { matchRank, nameMatches } from '@/lib/search';
import type { FolderNode, FolderSource } from '../folder-picker';
import { MediaLibrary, type Folder } from './native';

/** Which folders a scan covers. Empty ids = all. Mirrors the Kotlin FolderFilter. */
export function folderMatches(folderId: string, ids: string[], includeSubfolders: boolean): boolean {
  if (ids.length === 0) return true;
  if (ids.includes(folderId)) return true;
  return includeSubfolders && ids.some((p) => folderId.startsWith(`${p}/`));
}

/** ids: null = nothing chosen yet, [] = all folders. */
export function folderSummary(ids: string[] | null, folders: Folder[] | null, includeSubfolders: boolean): string {
  if (ids == null) return 'No folders chosen';
  if (ids.length === 0) return 'All folders';
  const byId = new Map((folders ?? []).map((f) => [f.id, f]));
  const names = ids.map((id) => byId.get(id)?.path ?? id.split('/').pop() ?? id).sort();
  const list = listSummary(names);
  return includeSubfolders && Platform.OS === 'android' ? `${list} (incl. subfolders)` : list;
}

/**
 * The photo library as a folder source for the shared picker. Android: the real folder tree of
 * folders that hold photos or videos (and their parents). iOS: albums, which don't nest.
 * 'video' keeps only folders with videos somewhere inside, 'photo' only those with photos.
 */
export function createMediaFolderSource(kind: 'any' | 'video' | 'photo'): FolderSource {
  let folders: Folder[] = [];
  const byParent = new Map<string, Folder[]>();
  /** Each folder's parent, for those that have one. */
  const parents = new Map<string, Folder>();
  let loaded: Promise<void> | null = null;

  const ensure = () =>
    (loaded ??= MediaLibrary.listFolders().then((all) => {
      folders = kind === 'video' ? all.filter((f) => f.totalVideos > 0) : kind === 'photo' ? all.filter((f) => f.totalPhotos > 0) : all;
      const byId = new Map(folders.map((f) => [f.id, f]));
      for (const f of folders) {
        const cut = f.id.lastIndexOf('/');
        const holder = f.depth > 0 && cut > 0 ? byId.get(f.id.slice(0, cut)) : undefined;
        if (holder) parents.set(f.id, holder);
        const parent = holder?.id ?? '';
        byParent.set(parent, [...(byParent.get(parent) ?? []), f]);
      }
    }));

  const toNode = (f: Folder, top: boolean): FolderNode => {
    const inside = f.totalPhotos + f.totalVideos - f.photos - f.videos;
    return {
      id: f.id,
      name: top ? f.path : f.name,
      caption: counts(f.photos, f.videos) + (Platform.OS === 'android' && inside > 0 ? `  (+${inside} in subfolders)` : ''),
      hasChildren: (byParent.get(f.id)?.length ?? 0) > 0,
    };
  };

  const trailOf = (f: Folder): FolderNode[] => {
    const trail: FolderNode[] = [];
    for (let up = parents.get(f.id); up; up = parents.get(up.id)) trail.unshift(toNode(up, !parents.has(up.id)));
    return trail;
  };

  return {
    rootLabel: Platform.OS === 'android' ? 'All folders' : 'Albums',
    nested: Platform.OS === 'android',
    roots: async () => {
      await ensure();
      return (byParent.get('') ?? []).map((f) => toNode(f, true));
    },
    children: async (node) => {
      await ensure();
      return (byParent.get(node.id) ?? []).map((f) => toNode(f, false));
    },
    search: async (q) => {
      await ensure();
      const hits = folders
        .filter((f) => nameMatches(f.name, q))
        .sort((a, b) => matchRank(a.name, q) - matchRank(b.name, q))
        .map((f) => {
          const node = toNode(f, false);
          // The path without the folder's own name; albums and top folders have none.
          const where = f.path.includes('/') && Platform.OS === 'android' ? f.path.slice(0, f.path.lastIndexOf('/')).split('/').join(' / ') : null;
          return { node: { ...node, caption: [where, node.caption].filter(Boolean).join(' · ') }, trail: trailOf(f) };
        });
      return { hits, total: hits.length };
    },
    describe: (ids, includeSubfolders) => {
      // An empty selection here is "nothing yet", not "all folders".
      const n = ids.length === 0 ? 0 : folders.filter((f) => folderMatches(f.id, ids, includeSubfolders)).reduce((sum, f) => sum + f.photos + f.videos, 0);
      return `${n} items`;
    },
    coversAll: (ids, includeSubfolders) => ids.length > 0 && folders.every((f) => folderMatches(f.id, ids, includeSubfolders)),
  };
}

function counts(p: number, v: number) {
  const parts = [p > 0 ? plural(p, 'photo') : null, v > 0 ? plural(v, 'video') : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No media directly';
}
