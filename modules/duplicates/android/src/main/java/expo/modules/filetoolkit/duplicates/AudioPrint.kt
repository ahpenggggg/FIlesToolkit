package expo.modules.filetoolkit.duplicates

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * The sound of a video as a [Chromaprint] fingerprint: the first audio track is decoded (MediaExtractor + MediaCodec),
 * mixed to mono, resampled to 11025 Hz and fingerprinted, like Czkawka's audio_fingerprint.rs does with Symphonia.
 * Near-silent sound gives an empty fingerprint (nothing to compare), as in Czkawka.
 */
object AudioPrint {
    class Result(val fingerprint: IntArray, val seconds: Double)

    /** Long videos: only the first 20 minutes are heard, plenty to tell copies apart. */
    private const val MAX_SECONDS = 20 * 60
    private const val TIMEOUT_US = 10_000L

    /** null = no audio track, or it can't be decoded. */
    fun read(context: Context, uri: Uri, active: () -> Boolean): Result? {
        val ex = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            ex.setDataSource(context, uri, null)
            val track = (0 until ex.trackCount).firstOrNull {
                ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: return null
            ex.selectTrack(track)
            val format = ex.getTrackFormat(track)
            val c = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
            codec = c
            c.configure(format, null, null, 0)
            c.start()

            val printer = Chromaprint.Fingerprinter()
            var resampler: Chromaprint.Resampler? = null
            var rate = 0
            var channels = 0
            var float = false
            var frames = 0L
            var sumSq = 0.0
            var peak = 0.0
            var mono = FloatArray(8192)
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var idle = 0

            while (active()) {
                if (!inputDone) {
                    val i = c.dequeueInputBuffer(TIMEOUT_US)
                    if (i >= 0) {
                        val n = ex.readSampleData(c.getInputBuffer(i)!!, 0)
                        if (n < 0) {
                            c.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            c.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
                            ex.advance()
                        }
                    }
                }
                val o = c.dequeueOutputBuffer(info, TIMEOUT_US)
                if (o < 0) {
                    // Nothing out for ~5 s after the input ended: the decoder is stuck, keep what we have.
                    if (inputDone && ++idle > 500) break
                    continue
                }
                idle = 0
                if (rate == 0) {
                    val f = c.getOutputFormat(o)
                    rate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                    channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
                    float = f.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
                        f.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
                    if (rate <= 1000) return null
                    resampler = Chromaprint.Resampler(rate) { a, n -> printer.consume(a, n) }
                }
                val buf = c.getOutputBuffer(o)
                if (buf != null && info.size > 0) {
                    buf.position(info.offset)
                    buf.limit(info.offset + info.size)
                    buf.order(ByteOrder.nativeOrder())
                    val count: Int
                    if (float) {
                        val fb = buf.asFloatBuffer()
                        count = fb.remaining() / channels
                        if (mono.size < count) mono = FloatArray(count)
                        for (k in 0 until count) {
                            var s = 0f
                            for (ch in 0 until channels) s += fb.get(k * channels + ch)
                            mono[k] = s / channels
                        }
                    } else {
                        val sb = buf.asShortBuffer()
                        count = sb.remaining() / channels
                        if (mono.size < count) mono = FloatArray(count)
                        for (k in 0 until count) {
                            var s = 0
                            for (ch in 0 until channels) s += sb.get(k * channels + ch)
                            mono[k] = (s / channels) / 32767f
                        }
                    }
                    for (k in 0 until count) {
                        val v = mono[k].toDouble()
                        sumSq += v * v
                        if (abs(v) > peak) peak = abs(v)
                    }
                    resampler?.push(mono, count)
                    frames += count
                }
                c.releaseOutputBuffer(o, false)
                if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
                if (rate > 0 && frames >= rate.toLong() * MAX_SECONDS) break
            }
            if (!active() || rate == 0) return null
            resampler?.flush()
            val seconds = frames.toDouble() / rate
            val rms = if (frames > 0) sqrt(sumSq / frames) else 0.0
            if (rms < 0.001 && peak < 0.01) return Result(IntArray(0), seconds)
            return Result(printer.finish(), seconds)
        } catch (e: Exception) {
            return null
        } finally {
            codec?.let { runCatching { it.stop() }; runCatching { it.release() } }
            runCatching { ex.release() }
        }
    }
}
