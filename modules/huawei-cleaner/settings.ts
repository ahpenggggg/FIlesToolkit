import type { FileView } from '@/ui';

export interface HuaweiSettings {
  /** Show hidden files and folders (names starting with "."), Huawei's Trash copies among them. */
  showHidden: boolean;
  /** Rows with details, or a grid of thumbnails. */
  view: FileView;
}

export const DEFAULT_HUAWEI_SETTINGS: HuaweiSettings = {
  showHidden: false,
  view: 'list',
};
