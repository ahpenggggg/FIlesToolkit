/** 'within': each folder is checked on its own. 'across': all chosen folders and their subfolders are compared together. */
export type DupeMode = 'within' | 'across';

export interface DupeSettings {
  mode: DupeMode;
  threshold: number;
  photos: boolean;
  videos: boolean;
  /** null = not chosen yet (nothing is scanned), [] = all folders. */
  folderIds: string[] | null;
  includeSubfolders: boolean;
}

export const DEFAULT_DUPE_SETTINGS: DupeSettings = {
  mode: 'across',
  threshold: 80,
  photos: true,
  videos: true,
  folderIds: null,
  includeSubfolders: true,
};
