import { NativeModule, requireNativeModule } from 'expo';
import type { MediaAsset } from '../media-library';

/** Native lossless image optimiser (Android): oxipng for PNG, mozjpeg's jpegtran for JPEG, in place. */

export type ImageFormat = 'png' | 'jpeg';

export interface ImageAsset extends MediaAsset {
  format: ImageFormat;
}

export interface ListImagesOptions {
  folderIds: string[];
  includeSubfolders: boolean;
  minSize: number;
  png: boolean;
  jpeg: boolean;
}

export interface OptimizeOptions {
  ids: string[];
  /** oxipng preset for PNGs (2 = oxipng's default; higher is slower and a little smaller). */
  level: number;
}

export type ImageResult =
  | { id: string; status: 'optimized'; newSize: number }
  | { id: string; status: 'skipped' | 'failed'; reason: string };

type Events = {
  onImageResult(e: ImageResult): void;
};

declare class FTImageCompressModule extends NativeModule<Events> {
  listImages(opts: ListImagesOptions): Promise<ImageAsset[]>;
  /** Optimises the images (a few at a time), sending onImageResult for each; resolves when all are done. */
  optimize(opts: OptimizeOptions): Promise<{ count: number }>;
  /** Stops after the images being worked on (the promise rejects with E_CANCELLED). */
  cancel(): void;
}

export const ImageCompressor = requireNativeModule<FTImageCompressModule>('FTImageCompress');
