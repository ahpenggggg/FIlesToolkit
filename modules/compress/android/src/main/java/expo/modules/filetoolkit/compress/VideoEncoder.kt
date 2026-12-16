package expo.modules.filetoolkit.compress

import android.media.MediaFormat
import java.nio.ByteBuffer

/** One encoded frame: [size] bytes at the start of the output buffer. */
data class Packet(val size: Int, val ptsUs: Long, val keyFrame: Boolean)

/** The video codecs Compress can write. */
enum class Codec(val key: String, val label: String) {
    /** x265: about a third to three-fifths smaller than H.264 at the same quality, 2–3× slower. */
    H265("h265", "H.265 · RF 24"),
    /** x264: plays everywhere. */
    H264("h264", "H.264 · RF 24");

    companion object {
        fun of(key: String): Codec = entries.firstOrNull { it.key == key } ?: H265
    }
}

/** A software encoder (x264 or x265, through JNI). One instance encodes one video. */
interface VideoEncoder : AutoCloseable {
    /** The MP4 track's format, with the codec's headers as csd. */
    fun trackFormat(width: Int, height: Int): MediaFormat

    /**
     * Encodes a decoded frame; null while the encoder is still holding frames back (for B-frames). [bytes] is 1 for
     * 8-bit samples, 2 for 10-bit P010.
     */
    fun encode(
        y: ByteBuffer, yOffset: Int, yRowStride: Int,
        u: ByteBuffer, uOffset: Int, v: ByteBuffer, vOffset: Int, uvRowStride: Int, uvPixelStride: Int, bytes: Int,
        width: Int, height: Int, ptsUs: Long, out: ByteBuffer,
    ): Packet?

    /** The frames still held back after the last input, one at a time; null when done. */
    fun flush(out: ByteBuffer): Packet?
}

/**
 * HDR to keep: the transfer (16 PQ / HDR10, 18 HLG) and, for HDR10, the mastering display
 * ("G(x,y)B(x,y)R(x,y)WP(x,y)L(max,min)", as x265 takes it) and content light levels, when the source has them.
 */
data class Hdr10(val transfer: Int, val masterDisplay: String?, val maxCll: Int, val maxFall: Int)
