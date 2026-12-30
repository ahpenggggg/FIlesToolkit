import { NativeModule, requireNativeModule } from 'expo';
import type { MediaAsset } from '../media-library';

/** Native duplicate finder: fingerprints (256-bit DCT pHash + 8×8 colour, cached) and grouping. */

export interface DupMember extends MediaAsset {
  /** 0–100, vs the group's first member (the keeper). */
  similarity: number;
  /** Byte-identical copy (same file content) of the keeper. Android only. */
  exact?: boolean;
  /** The file name looks given by the user ("bali_001.jpg"), not by a camera or app ("IMG_1234.jpg"). */
  sortedName: boolean;
  /** Exactly {ALLCAPS}_{number} ("BALI_00001.jpg", as File Renamer writes): never pre-selected, only removed when ticked. */
  renamed: boolean;
}

export interface DupGroup {
  id: string;
  /** members[0] is the best copy (kept by default): an {ALLCAPS}_{number} name first (an ordinary word over a camera or app word), then another sorted name, then quality. */
  members: DupMember[];
}

export interface ScanOptions {
  folderIds: string[];
  includeSubfolders: boolean;
  /** 0–1 */
  threshold: number;
  photos: boolean;
  videos: boolean;
  /** Compare items only with others in the same folder. Android only (iOS albums aren't folders). */
  withinFolders: boolean;
}

export type ScanProgressEvent = { stage: string; done: number; total: number };

type Events = {
  onScanProgress(e: ScanProgressEvent): void;
};

declare class FTDuplicatesModule extends NativeModule<Events> {
  scanDuplicates(opts: ScanOptions): Promise<DupGroup[]>;
  /** Cancels the running scan (its promise rejects with E_CANCELLED). */
  cancel(): void;
}

export const Duplicates = requireNativeModule<FTDuplicatesModule>('FTDuplicates');
