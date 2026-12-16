export interface ImageCompressSettings {
  /** null = not chosen yet (nothing is scanned), [] = all folders. */
  folderIds: string[] | null;
  includeSubfolders: boolean;
  png: boolean;
  jpeg: boolean;
  /** PNG effort: oxipng's default, or a slower search that finds a little more. */
  effort: Effort;
}

export type Effort = 'standard' | 'thorough';

export const DEFAULT_IMAGE_COMPRESS_SETTINGS: ImageCompressSettings = {
  folderIds: null,
  includeSubfolders: true,
  png: true,
  jpeg: true,
  effort: 'standard',
};
