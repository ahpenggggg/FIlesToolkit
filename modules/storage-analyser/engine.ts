import { NativeModule, requireOptionalNativeModule } from 'expo';

/** Native storage analyser (Android): one walk over a volume, then its folders browsed by size. Read only. */

/** Kinds of file, by extension. Keep in step with Category in Analyser.kt. */
export type Category = 'videos' | 'photos' | 'audio' | 'documents' | 'archives' | 'apps' | 'other';

export interface Volume {
  path: string;
  name: string;
  total: number;
  free: number;
}

export interface BigFile {
  path: string;
  name: string;
  folder: string;
  size: number;
  modified: number;
}

export interface StorageScan {
  root: string;
  /** Files and bytes the walk could read. */
  files: number;
  bytes: number;
  categories: { key: Category; bytes: number; files: number }[];
  /** The 200 biggest files, biggest first. */
  biggest: BigFile[];
  /** Folders that couldn't be read (up to 50), e.g. Android/data. */
  unreadable: string[];
}

export interface Entry {
  path: string;
  name: string;
  isDirectory: boolean;
  /** Bytes; for folders, everything inside. */
  size: number;
  /** Files inside (folders), or 1. */
  files: number;
}

export interface Listing {
  path: string;
  size: number;
  /** Biggest first, up to 400. */
  entries: Entry[];
  /** How many smaller ones aren't listed. */
  more: number;
}

type Events = {
  onStorageProgress(e: { files: number; bytes: number }): void;
};

declare class FTStorageAnalyserModule extends NativeModule<Events> {
  volumes(): Promise<Volume[]>;
  /** Needs all files access. Rejects with E_CANCELLED when cancelled. */
  scan(root: string): Promise<StorageScan>;
  /** A folder's contents with sizes from the last scan. */
  children(path: string): Promise<Listing>;
  cancel(): void;
}

/** Null where the native module isn't built (iOS). */
export const StorageAnalyser = requireOptionalNativeModule<FTStorageAnalyserModule>('FTStorageAnalyser');
