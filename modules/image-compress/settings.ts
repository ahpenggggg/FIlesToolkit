export interface ImageCompressSettings {
  /** null = not chosen yet (nothing is scanned), [] = all folders. */
  folderIds: string[] | null;
  includeSubfolders: boolean;
  png: boolean;
  jpeg: boolean;
  /** PNG effort: oxipng's default, or a slower search that finds a little more. */
  effort: Effort;
  /** Downscale JPEGs whose long edge is over MAX_EDGE. */
  shrinkLarge: boolean;
  /** Drop metadata but the date and what affects how the picture shows. */
  stripMetadata: boolean;
  /** Keep HDR gain maps. */
  keepHdr: boolean;
  /** Replace the originals, or save the results as copies in copyFolder. */
  output: 'replace' | 'copy';
  /** Where copies go (a storage path); null = not chosen yet. */
  copyFolder: string | null;
}

export type Effort = 'standard' | 'thorough';

export const DEFAULT_IMAGE_COMPRESS_SETTINGS: ImageCompressSettings = {
  folderIds: null,
  includeSubfolders: true,
  png: true,
  jpeg: true,
  effort: 'standard',
  shrinkLarge: true,
  stripMetadata: false,
  keepHdr: true,
  output: 'replace',
  copyFolder: null,
};
