export interface HuaweiSettings {
  /** Show hidden files and folders (names starting with "."), Huawei's Trash copies among them. */
  showHidden: boolean;
}

export const DEFAULT_HUAWEI_SETTINGS: HuaweiSettings = {
  showHidden: false,
};
