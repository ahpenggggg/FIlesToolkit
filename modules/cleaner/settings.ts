import type { FileView } from '@/ui';
import type { CleanKind } from './engine';

export interface CleanerSettings {
  /** What to look for. */
  kinds: CleanKind[];
  /** Rows with details, or a grid of thumbnails. */
  view: FileView;
}

export const DEFAULT_CLEANER_SETTINGS: CleanerSettings = {
  kinds: ['orphanApp', 'expiredTrash', 'expiredPending', 'temp', 'apk', 'computerJunk', 'log', 'backup', 'emptyFile', 'emptyFolder'],
  view: 'list',
};
