package expo.modules.filetoolkit.duplicates

import java.nio.ByteBuffer
import java.util.Base64
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Czkawka's image hash (image_hasher "Mean", 16×16, Triangle filter — Cedinia's defaults):
 * grayscale → shrink to 16×16 → each of the 256 bits says "this cell is at least as bright as the average".
 * Two pictures are alike when few bits differ ([Bits.distance]).
 */
object MeanHash {
    const val SIDE = 16
    const val BITS = SIDE * SIDE

    /** [px] ARGB pixels, [w]×[h]. null when the picture is flat (every cell on one side of the mean). */
    fun of(px: IntArray, w: Int, h: Int): LongArray? {
        // sRGB luma as the image crate computes it (integer, truncated).
        val luma = FloatArray(w * h) { i ->
            val c = px[i]
            ((2126 * ((c shr 16) and 0xFF) + 7152 * ((c shr 8) and 0xFF) + 722 * (c and 0xFF)) / 10000).toFloat()
        }
        val small = resize(luma, w, h, SIDE, SIDE)
        val cells = IntArray(BITS) { small[it].roundToInt().coerceIn(0, 255) }
        val mean = cells.sum() / BITS
        val bits = LongArray(BITS / 64)
        for (i in 0 until BITS) if (cells[i] >= mean) bits[i / 64] = bits[i / 64] or (1L shl (i % 64))
        val ones = Bits.ones(bits)
        return if (ones == 0 || ones == BITS) null else bits
    }

    /**
     * 8×8 RGB grid (192 bytes, row-major, R G B per cell), shrunk with the same triangle filter. The Mean hash only
     * says which parts are brighter than the picture's own average, so a dark and a bright picture with the same
     * light layout hash alike: this colour check tells them apart.
     */
    fun colours(px: IntArray, w: Int, h: Int): ByteArray {
        val out = ByteArray(GRID * GRID * 3)
        for ((ch, shift) in intArrayOf(16, 8, 0).withIndex()) {
            val plane = FloatArray(w * h) { ((px[it] shr shift) and 0xFF).toFloat() }
            val small = resize(plane, w, h, GRID, GRID)
            for (i in 0 until GRID * GRID) out[i * 3 + ch] = small[i].roundToInt().coerceIn(0, 255).toByte()
        }
        return out
    }

    const val GRID = 8

    /** Colour similarity of grids [a] and [b], with [b] seen in orientation [k]: mean RGB gap 0 → 1.0, ≥ 48 of 255 → 0. */
    fun colourSimilarity(a: ByteArray, b: ByteArray, k: Int): Double {
        var sum = 0
        for (y in 0 until GRID) for (x in 0 until GRID) {
            val i = (y * GRID + x) * 3
            val j = Orientation.source(k, x, y, GRID) * 3
            for (c in 0 until 3) sum += abs((a[i + c].toInt() and 0xFF) - (b[j + c].toInt() and 0xFF))
        }
        return max(0.0, 1.0 - sum.toDouble() / a.size / 48.0)
    }

    /** Separable resize with a triangle kernel widened by the shrink ratio (the image crate's `resize`, Triangle). */
    private fun resize(src: FloatArray, w: Int, h: Int, nw: Int, nh: Int): FloatArray {
        val tmp = FloatArray(w * nh) // vertical pass first, as the image crate does
        for (oy in 0 until nh) {
            val (from, weights) = taps(h, nh, oy)
            for (x in 0 until w) {
                var s = 0f
                for (k in weights.indices) s += src[(from + k) * w + x] * weights[k]
                tmp[oy * w + x] = s
            }
        }
        val out = FloatArray(nw * nh)
        for (ox in 0 until nw) {
            val (from, weights) = taps(w, nw, ox)
            for (y in 0 until nh) {
                var s = 0f
                for (k in weights.indices) s += tmp[y * w + from + k] * weights[k]
                out[y * nw + ox] = s
            }
        }
        return out
    }

    private fun taps(size: Int, newSize: Int, o: Int): Pair<Int, FloatArray> {
        val ratio = size.toFloat() / newSize
        val sratio = max(1f, ratio) // triangle support is 1, widened when shrinking
        val centre = (o + 0.5f) * ratio
        val left = floor(centre - sratio).toInt().coerceIn(0, size - 1)
        val right = ceil(centre + sratio).toInt().coerceIn(left + 1, size)
        val c = centre - 0.5f
        val w = FloatArray(right - left) { k -> max(0f, 1f - abs((left + k - c) / sratio)) }
        val sum = w.sum()
        if (sum > 0f) for (k in w.indices) w[k] /= sum
        return left to w
    }
}

/** Hamming distance between 256-bit hashes, and the hashes of a turned / mirrored picture. */
object Bits {
    fun distance(a: LongArray, b: LongArray): Int {
        var d = 0
        for (i in a.indices) d += java.lang.Long.bitCount(a[i] xor b[i])
        return d
    }

    fun ones(a: LongArray): Int {
        var n = 0
        for (x in a) n += java.lang.Long.bitCount(x)
        return n
    }

    // bit (y * 16 + x) of orientation k comes from bit PERM[k][y * 16 + x] of the original
    private val PERM = Array(8) { k ->
        IntArray(MeanHash.BITS) { i -> Orientation.source(k, i % MeanHash.SIDE, i / MeanHash.SIDE, MeanHash.SIDE) }
    }

    /** The hashes of the 8 ways to turn / mirror the picture ([0] = as it is); [k] matches [Orientation.source] k. */
    fun orientations(h: LongArray): Array<LongArray> = Array(8) { k ->
        if (k == 0) h else {
            val out = LongArray(h.size)
            val p = PERM[k]
            for (i in 0 until MeanHash.BITS) {
                val s = p[i]
                if ((h[s / 64] ushr (s % 64)) and 1L != 0L) out[i / 64] = out[i / 64] or (1L shl (i % 64))
            }
            out
        }
    }
}

/**
 * The 8 ways to turn or mirror a square grid. Orientation k = transpose (bit 2), then mirror left-right (bit 1),
 * then mirror top-bottom (bit 0); 0 is as it is. Together they cover every 90° turn, with and without a mirror.
 */
object Orientation {
    /** Index (y * n + x) of the cell of the original that lands at (x, y) in orientation [k] of an n×n grid. */
    fun source(k: Int, x: Int, y: Int, n: Int): Int {
        val a = if (k and 2 != 0) n - 1 - x else x
        val b = if (k and 1 != 0) n - 1 - y else y
        return if (k and 4 != 0) a * n + b else b * n + a
    }
}

/**
 * Fingerprint of one item.
 *  - photo: [hash] (Mean hash; null = flat picture) and [colours] (8×8 RGB grid)
 *  - video: [audio] Chromaprint fingerprint of its sound over [audioSeconds] decoded (empty = silent or no sound),
 *    and, only when the sound can't be used, [frames]: Mean hashes of 5 frames.
 */
class Signature(
    val video: Boolean,
    val hash: LongArray? = null,
    val colours: ByteArray? = null,
    val audio: IntArray? = null,
    val audioSeconds: Double = 0.0,
    val frames: List<LongArray?> = emptyList(),
) {
    /** Sound long enough to compare (Cedinia's "clip in longer" preset: at least 10 s). */
    val hasAudio: Boolean get() = audio != null && audio.isNotEmpty() && audioSeconds >= MIN_AUDIO_SECONDS

    val usable: Boolean get() = if (video) hasAudio || frames.any { it != null } else hash != null && colours != null

    fun encode(): String = if (!video) "p" + hex(hash) + ":" + (colours?.let { Base64.getEncoder().encodeToString(it) } ?: "-") else buildString {
        append('v').append(String.format(java.util.Locale.ROOT, "%.1f", audioSeconds)).append('|')
        val a = audio
        if (a == null) append('-') else {
            val buf = ByteBuffer.allocate(a.size * 4)
            for (x in a) buf.putInt(x)
            append(Base64.getEncoder().encodeToString(buf.array()))
        }
        append('|').append(frames.joinToString(",") { hex(it) })
    }

    companion object {
        const val MIN_AUDIO_SECONDS = 10.0

        private fun hex(h: LongArray?) = h?.joinToString(".") { java.lang.Long.toHexString(it) } ?: "-"

        private fun unhex(s: String): LongArray? = if (s == "-") null else {
            val h = s.split('.').map { java.lang.Long.parseUnsignedLong(it, 16) }.toLongArray()
            require(h.size == MeanHash.BITS / 64)
            h
        }

        fun decode(s: String): Signature? = runCatching {
            when (s.firstOrNull()) {
                'p' -> {
                    // Photos hashed before the colour check was added have no ':' part: hash them again.
                    val parts = s.substring(1).split(':')
                    val colours = if (parts[1] == "-") null else Base64.getDecoder().decode(parts[1]).also { require(it.size == 192) }
                    Signature(video = false, hash = unhex(parts[0]), colours = colours)
                }
                'v' -> {
                    val parts = s.substring(1).split('|')
                    val audio = if (parts[1] == "-") null else {
                        val buf = ByteBuffer.wrap(Base64.getDecoder().decode(parts[1]))
                        IntArray(buf.remaining() / 4) { buf.getInt() }
                    }
                    val frames = if (parts[2].isEmpty()) emptyList() else parts[2].split(',').map(::unhex)
                    Signature(video = true, audio = audio, audioSeconds = parts[0].toDouble(), frames = frames)
                }
                else -> null
            }
        }.getOrNull()
    }
}
