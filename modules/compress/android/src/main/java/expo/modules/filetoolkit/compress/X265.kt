package expo.modules.filetoolkit.compress

import android.media.MediaFormat
import java.nio.ByteBuffer

/**
 * x265 (H.265 / HEVC) through JNI (src/main/cpp/x265_bridge.c). One instance encodes one video. 8-bit, or 10-bit
 * (Main10) with [hdr] to keep HDR. [toneMapFrom]: the source's HDR transfer when HDR becomes 8-bit SDR, else 0.
 */
class X265(
    width: Int, height: Int, fpsNum: Int, fpsDen: Int, crf: Float, preset: String, colorMatrix: Int, fullRange: Boolean,
    hdr: Hdr10? = null, toneMapFrom: Int = 0, sourceFullRange: Boolean = false,
    /** The pixel aspect ratio (1:1 square), written to the stream so players show the right shape. */
    sarWidth: Int = 1, sarHeight: Int = 1,
) : VideoEncoder {
    private var handle = nativeOpen(
        width, height, fpsNum, fpsDen, crf, preset, colorMatrix, fullRange,
        if (hdr != null) 10 else 8, hdr?.transfer ?: 0, toneMapFrom, sourceFullRange, hdr?.masterDisplay, hdr?.maxCll ?: 0, hdr?.maxFall ?: 0,
        sarWidth, sarHeight,
    )

    init {
        check(handle != 0L) { "Couldn't start the H.265 encoder" }
    }

    /** VPS, SPS and PPS with start codes, back to back: csd-0 of an HEVC track. */
    override fun trackFormat(width: Int, height: Int): MediaFormat {
        val headers = nativeHeaders(handle) ?: error("Encoder headers unavailable")
        return MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_HEVC, width, height).apply {
            setByteBuffer("csd-0", ByteBuffer.wrap(headers))
        }
    }

    private val meta = LongArray(3)

    override fun encode(
        y: ByteBuffer, yOffset: Int, yRowStride: Int,
        u: ByteBuffer, uOffset: Int, v: ByteBuffer, vOffset: Int, uvRowStride: Int, uvPixelStride: Int, bytes: Int,
        width: Int, height: Int, ptsUs: Long, out: ByteBuffer,
    ): Packet? {
        val n = nativeEncode(handle, y, yOffset, yRowStride, u, uOffset, v, vOffset, uvRowStride, uvPixelStride, bytes, width, height, ptsUs, out, meta)
        check(n >= 0) { "H.265 encoding failed" }
        return if (n == 0) null else Packet(n, meta[0], meta[2] == 1L)
    }

    override fun flush(out: ByteBuffer): Packet? {
        val n = nativeFlush(handle, out, meta)
        check(n >= 0) { "H.265 encoding failed" }
        return if (n == 0) null else Packet(n, meta[0], meta[2] == 1L)
    }

    override fun close() {
        if (handle != 0L) nativeClose(handle)
        handle = 0L
    }

    private companion object {
        init {
            System.loadLibrary("ftx265")
        }

        @JvmStatic external fun nativeOpen(
            width: Int, height: Int, fpsNum: Int, fpsDen: Int, crf: Float, preset: String, colorMatrix: Int, fullRange: Boolean,
            bitDepth: Int, transfer: Int, toneMapFrom: Int, sourceFullRange: Boolean, masterDisplay: String?, maxCll: Int, maxFall: Int,
            sarWidth: Int, sarHeight: Int,
        ): Long

        @JvmStatic external fun nativeHeaders(handle: Long): ByteArray?

        @JvmStatic external fun nativeEncode(
            handle: Long, y: ByteBuffer, yOffset: Int, yRowStride: Int, u: ByteBuffer, uOffset: Int, v: ByteBuffer, vOffset: Int,
            uvRowStride: Int, uvPixelStride: Int, bytes: Int, width: Int, height: Int, ptsUs: Long, out: ByteBuffer, meta: LongArray,
        ): Int

        @JvmStatic external fun nativeFlush(handle: Long, out: ByteBuffer, meta: LongArray): Int

        @JvmStatic external fun nativeClose(handle: Long)
    }
}
