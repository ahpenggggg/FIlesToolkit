import { NativeModule, requireNativeModule } from 'expo';
import type { MediaAsset } from '../media-library';

/** Native video compressor (Android): x265 or x264 with HandBrake's settings, a quality check, and save. */

export interface VideoAsset extends MediaAsset {
  readable: boolean;
  fps: number;
  /** Video track bitrate, bps (0 = unknown). */
  videoBitrate: number;
  /** Video codec MIME type, when known. */
  videoCodec?: string | null;
  /** HDR (HLG or HDR10): kept as HDR or turned into SDR, see CompressOptions.keepHdr. */
  hdr?: boolean;
  /** 0 / 90 / 180 / 270 */
  rotation: number;
  /** Pre-rotation (encoded) size. */
  codedWidth: number;
  codedHeight: number;
  probedDurationMs: number;
  cloudOnly: boolean;
}

export interface ListVideosOptions {
  folderIds: string[];
  includeSubfolders: boolean;
  minSize: number;
}

export interface CompressOptions {
  id: string;
  /** Shown in the notification, e.g. "2 of 5". */
  label: string;
  /** 'h265' (x265, default) or 'h264' (x264). */
  codec?: 'h265' | 'h264';
  /** HDR videos stay HDR (H.265 only: 10-bit Main10); otherwise they become SDR. Default true. */
  keepHdr?: boolean;
  /**
   * Write a good result straight over the original in its folder (needs all files access); otherwise it goes to
   * Download/Compressed and the original stays. Results the quality check is unsure of always go there.
   */
  replace?: boolean;
}

export type CompressResult =
  | {
      status: 'compressed';
      newId: string;
      newSize: number;
      /** Non-null = quality auto-check unsure: saved as "_compressed" copy, original must be kept. */
      review: string | null;
      match: number | null;
      codec: string;
      width: number;
      height: number;
      /** Folder the file was saved to. */
      savedTo: string | null;
      /** Name to give the new file once the original is trashed. */
      finalName: string;
      /** Written over the original (replace): newId is then the original's. */
      replaced?: boolean;
      /** Why replacing failed, when it was asked and the result went to savedTo instead. */
      replaceFailed?: string | null;
    }
  | { status: 'skipped' | 'failed'; reason: string };

export type CompressProgressEvent = { id: string; progress: number };

type Events = {
  onCompressProgress(e: CompressProgressEvent): void;
};

declare class FTCompressModule extends NativeModule<Events> {
  listVideos(opts: ListVideosOptions): Promise<VideoAsset[]>;
  compressVideo(opts: CompressOptions): Promise<CompressResult>;
  /** Cancels the running compression (its promise rejects with E_CANCELLED). */
  cancel(): void;
  /** Foreground service + notification for a batch, so it keeps running in the background. */
  beginSession(text: string): void;
  endSession(): void;
  /** A cached JPEG of the video's system thumbnail (file:// URI), or null. */
  thumbnail(id: string, size: number): Promise<string | null>;
  finalizeNames(items: { id: string; name: string }[]): Promise<void>;
}

export const Compressor = requireNativeModule<FTCompressModule>('FTCompress');
