export interface CompressSettings {
  /** null = not chosen yet (nothing is scanned), [] = all folders. */
  folderIds: string[] | null;
  includeSubfolders: boolean;
  /** Trash each original once its compressed copy is saved and passed the quality check. */
  deleteOriginals: boolean;
  /** Video codec: H.265 (x265, smaller) or H.264 (x264, plays everywhere). */
  codec: VideoCodec;
  /** HDR videos stay HDR (10-bit H.265); off, or with H.264, they become SDR. Missing in older saved settings: on. */
  keepHdr?: boolean;
}

export type VideoCodec = 'h265' | 'h264';

export const DEFAULT_COMPRESS_SETTINGS: CompressSettings = {
  folderIds: null,
  includeSubfolders: true,
  deleteOriginals: true,
  codec: 'h265',
  keepHdr: true,
};
