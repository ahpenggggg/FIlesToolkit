/** File types that can show a picture of themselves, and how to point the image view at one. */

const PHOTOS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp'];
const VIDEOS = ['mp4', 'm4v', 'mov', 'mkv', 'avi', 'webm', '3gp'];

/** By extension. For a file in Trash pass the name it had: the file itself is the same, whatever it's called now. */
export function previewKind(name: string): 'photo' | 'video' | null {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return PHOTOS.includes(ext) ? 'photo' : VIDEOS.includes(ext) ? 'video' : null;
}

/**
 * file:// address of a file's picture. Pictures are cached by address, so it carries the file's date and size: another
 * file saved under the same name must never show the old one's picture. (expo-image ignores cacheKey for file://.)
 */
export function pictureUri(file: { path: string; modified: number; size: number }): string {
  // Names can hold characters that mean something in an address ("50% #1?.jpg").
  return `file://${file.path.split('/').map(encodeURIComponent).join('/')}?v=${file.modified}-${file.size}`;
}
