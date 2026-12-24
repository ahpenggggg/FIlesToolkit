import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Where each tool keeps its chosen folders. A tool starts clean every time: these are cleared when you leave it and
 * when the app starts, so only a saved scan brings folders back.
 */
const FOLDERS: Record<string, { key: string; fields?: Record<string, null> }[]> = {
  duplicates: [{ key: 'dupes.settings.v2', fields: { folderIds: null } }],
  compress: [{ key: 'compress.settings.v2', fields: { folderIds: null } }],
  images: [{ key: 'images.settings', fields: { folderIds: null, copyFolder: null } }],
  folders: [{ key: 'folders.folder' }],
  files: [{ key: 'files.folder' }],
  codes: [{ key: 'codes.folder' }],
};

/** Clears a tool's chosen folders from storage (a key with no fields is removed whole). */
export async function forgetFolders(tool: string): Promise<void> {
  for (const { key, fields } of FOLDERS[tool] ?? []) {
    try {
      if (!fields) {
        await AsyncStorage.removeItem(key);
        continue;
      }
      const raw = await AsyncStorage.getItem(key);
      if (raw == null) continue;
      await AsyncStorage.setItem(key, JSON.stringify({ ...JSON.parse(raw), ...fields }));
    } catch {
      // A corrupt value is replaced by defaults when read.
    }
  }
}

/** Every tool's folders, cleared once per launch before any stored setting is read. */
export const launchCleaned: Promise<void> = Promise.all(Object.keys(FOLDERS).map(forgetFolders)).then(() => {});
