package expo.modules.filetoolkit.compress

import android.media.MediaFormat
import java.nio.ByteBuffer

/** x264 through JNI (src/main/cpp/x264_bridge.c). One instance encodes one video. */
class X264(
    width: Int, height: Int, fpsNum: Int, fpsDen: Int, crf: Float, preset: String, profile: String, level: Int, colorMatrix: Int, fullRange: Boolean,
    /** The source's HDR transfer (16 PQ, 18 HLG): HDR becomes SDR. 0 for SDR sources. */
    toneMapFrom: Int = 0, sourceFullRange: Boolean = false,
    /** The pixel aspect ratio (1:1 square), written to the stream so players show the right shape. */
    sarWidth: Int = 1, sarHeight: Int = 1,
) : VideoEncoder {
    private var handle = nativeOpen(
        width, height, fpsNum, fpsDen, crf, preset, profile, level, colorMatrix, fullRange, toneMapFrom, sourceFullRange, sarWidth, sarHeight,
    )

    init {
        check(handle != 0L) { "Couldn't start the H.264 encoder" }
    }

    /** SPS and PPS with start codes: the MP4 track's csd-0 and csd-1. */
    override fun trackFormat(width: Int, height: Int): MediaFormat {
        val h = nativeHeaders(handle) ?: error("Encoder headers unavailable")
        return MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
            setByteBuffer("csd-0", ByteBuffer.wrap(h[0]))
            setByteBuffer("csd-1", ByteBuffer.wrap(h[1]))
        }
    }

    private val meta = LongArray(3)

    override fun encode(
        y: ByteBuffer, yOffset: Int, yRowStride: Int,
        u: ByteBuffer, uOffset: Int, v: ByteBuffer, vOffset: Int, uvRowStride: Int, uvPixelStride: Int, bytes: Int,
        width: Int, height: Int, ptsUs: Long, out: ByteBuffer,
    ): Packet? {
        val n = nativeEncode(handle, y, yOffset, yRowStride, u, uOffset, v, vOffset, uvRowStride, uvPixelStride, bytes, width, height, ptsUs, out, meta)
        check(n >= 0) { "H.264 encoding failed" }
        return if (n == 0) null else Packet(n, meta[0], meta[2] == 1L)
    }

    override fun flush(out: ByteBuffer): Packet? {
        val n = nativeFlush(handle, out, meta)
        check(n >= 0) { "H.264 encoding failed" }
        return if (n == 0) null else Packet(n, meta[0], meta[2] == 1L)
    }

    override fun close() {
        if (handle != 0L) nativeClose(handle)
        handle = 0L
    }

    private companion object {
        init {
            System.loadLibrary("ftx264")
        }

        @JvmStatic external fun nativeOpen(
            width: Int, height: Int, fpsNum: Int, fpsDen: Int, crf: Float, preset: String, profile: String, level: Int, colorMatrix: Int, fullRange: Boolean,
            toneMapFrom: Int, sourceFullRange: Boolean, sarWidth: Int, sarHeight: Int,
        ): Long

        @JvmStatic external fun nativeHeaders(handle: Long): Array<ByteArray>?

        @JvmStatic external fun nativeEncode(
            handle: Long, y: ByteBuffer, yOffset: Int, yRowStride: Int, u: ByteBuffer, uOffset: Int, v: ByteBuffer, vOffset: Int,
            uvRowStride: Int, uvPixelStride: Int, bytes: Int, width: Int, height: Int, ptsUs: Long, out: ByteBuffer, meta: LongArray,
        ): Int

        @JvmStatic external fun nativeFlush(handle: Long, out: ByteBuffer, meta: LongArray): Int

        @JvmStatic external fun nativeClose(handle: Long)
    }
}
