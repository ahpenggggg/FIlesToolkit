import { NativeModule, requireOptionalNativeModule } from 'expo';

/** Native Huawei cleaner (Android): lists folders and deletes for good, with the Trash copies HarmonyOS leaves. */

export interface Entry {
  path: string;
  name: string;
  isDirectory: boolean;
  /** Bytes; 0 for folders. */
  size: number;
  /** Last modified, ms since 1970. */
  modified: number;
  /** Folders: what's inside (hidden items only when they're shown). */
  items: number;
  /** A Huawei Trash copy: "..trashed-<expiry>-name.hwbk". */
  copy: boolean;
  link: boolean;
}

export interface FolderList {
  entries: Entry[];
  /** Paths of the Huawei Trash copies in the folder, shown or not. */
  copies: string[];
  copyBytes: number;
}

export interface EraseResult {
  /** The chosen items that are gone. */
  deleted: string[];
  /** Chosen items that couldn't be deleted (or aren't allowed: a volume itself, or inside Android/). */
  failed: number;
  freed: number;
  /** Huawei Trash copies deleted along with them. */
  copies: number;
  /** Copies of deleted files that wouldn't go. */
  copiesLeft: number;
}

export type HuaweiProgressEvent = { stage: string; done: number; total: number };

type Events = {
  onHuaweiProgress(e: HuaweiProgressEvent): void;
};

declare class FTHuaweiCleanerModule extends NativeModule<Events> {
  list(path: string, showHidden: boolean): Promise<FolderList>;
  /** Deletes for good, folders with everything inside, and the Trash copies HarmonyOS makes of them. */
  erase(paths: string[]): Promise<EraseResult>;
  /** Stops erase (its promise rejects with E_CANCELLED). */
  cancel(): void;
}

/** null where the tool isn't available (iOS). */
export const HuaweiCleaner = requireOptionalNativeModule<FTHuaweiCleanerModule>('FTHuaweiCleaner');
