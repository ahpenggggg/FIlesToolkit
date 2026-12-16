import { NativeModule, requireNativeModule } from 'expo';
import type { MediaAsset } from '../media-library';

/**
 * Native image optimiser (Android), in place: oxipng for PNG, mozjpeg's jpegtran for JPEG (lossless), and, when asked,
 * JPEGs over a size downscaled and saved again, metadata stripped, HDR gain maps dropped.
 */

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
  /** JPEGs whose long edge is over this are downscaled to it and saved at [quality]; 0 = never. */
  maxEdge: number;
  quality: number;
  /** Keep only the date and what affects how the picture shows. */
  stripMetadata: boolean;
  /** Keep HDR gain maps (iPhone, Ultra HDR). */
  keepHdr: boolean;
  /** Write the results as new files in this folder (a path), leaving the originals alone; null = replace them. */
  copyTo: string | null;
}

export type ImageResult =
  /** width and height: the new size, when the picture was downscaled. */
  /** width and height: the new size, when downscaled; path: the copy, when saving copies. */
  | { id: string; status: 'optimized'; newSize: number; width?: number; height?: number; path?: string | null }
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
