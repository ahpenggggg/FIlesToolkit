package expo.modules.filetoolkit.duplicates

import java.nio.ByteBuffer
import java.util.Base64
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Czkawka's image hash (image_hasher "Mean", 16×16, Triangle filter — Cedinia's defaults):
 * grayscale → shrink to 16×16 → each of the 256 bits says "this cell is at least as bright as the average".
 * Two pictures are alike when few bits differ ([Bits.distance]).
 */
object MeanHash {
    const val SIDE = 16
    const val BITS = SIDE * SIDE

    /** A picture's pixels: ARGB, [w]×[h]. */
    class Pixels(val px: IntArray, val w: Int, val h: Int) {
        /** Long side / short side. */
        val aspect: Float get() = max(w, h).toFloat() / min(w, h)
    }

    /**
     * The picture without uniform borders: letterbox / pillarbox bars (a photo shown inside a taller screenshot)
     * would otherwise make every such picture look alike, since the bars are half of what's compared.
     * A border line is one where ≥ 98% of pixels are within 16 (per channel) of the corner colour; at most 45% a side.
     */
    fun trim(p: Pixels): Pixels {
        val (px, w, h) = Triple(p.px, p.w, p.h)
        if (w < 8 || h < 8) return p
        fun near(c: Int, ref: Int) = abs(((c shr 16) and 0xFF) - ((ref shr 16) and 0xFF)) <= 16 &&
            abs(((c shr 8) and 0xFF) - ((ref shr 8) and 0xFF)) <= 16 && abs((c and 0xFF) - (ref and 0xFF)) <= 16
        fun rowUniform(y: Int, ref: Int, x0: Int, x1: Int): Boolean {
            var bad = 0
            val allowed = (x1 - x0) / 50
            for (x in x0 until x1) if (!near(px[y * w + x], ref) && ++bad > allowed) return false
            return true
        }
        fun colUniform(x: Int, ref: Int, y0: Int, y1: Int): Boolean {
            var bad = 0
            val allowed = (y1 - y0) / 50
            for (y in y0 until y1) if (!near(px[y * w + x], ref) && ++bad > allowed) return false
            return true
        }
        var top = 0
        var bottom = h
        var left = 0
        var right = w
        val maxH = (h * 0.45).toInt()
        val maxW = (w * 0.45).toInt()
        val tl = px[0]
        val br = px[w * h - 1]
        while (top < maxH && rowUniform(top, tl, 0, w)) top++
        while (h - bottom < maxH && rowUniform(bottom - 1, br, 0, w)) bottom--
        while (left < maxW && colUniform(left, tl, top, bottom)) left++
        while (w - right < maxW && colUniform(right - 1, br, top, bottom)) right--
        // Trim only real bars (a few rows / columns); otherwise keep the picture as it is.
        val nw = right - left
        val nh = bottom - top
        if ((nw == w && nh == h) || nw < 16 || nh < 16) return p
        if (top + (h - bottom) < h / 40 && left + (w - right) < w / 40) return p
        val out = IntArray(nw * nh)
        for (y in 0 until nh) System.arraycopy(px, (top + y) * w + left, out, y * nw, nw)
        return Pixels(out, nw, nh)
    }

    /** Grayscale (0–255) shrunk to [nw]×[nh] with the triangle filter. */
    fun lumaResized(p: Pixels, nw: Int, nh: Int): FloatArray {
        val luma = FloatArray(p.w * p.h) { i ->
            val c = p.px[i]
            ((2126 * ((c shr 16) and 0xFF) + 7152 * ((c shr 8) and 0xFF) + 722 * (c and 0xFF)) / 10000).toFloat()
        }
        return resize(luma, p.w, p.h, nw, nh)
    }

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
 * Second structure check (our own, from before the Czkawka port): a 256-bit DCT perceptual hash — 64×64 grayscale,
 * the 16×16 lowest frequencies, one bit per coefficient for "above the median". Much finer than the Mean hash:
 * on real libraries true copies differ in ≤ 24 bits, unrelated pictures the Mean hash calls alike in 90+.
 * [of] returns the hash of all 8 orientations ([Orientation.source] order), derived from one DCT.
 */
object DctHash {
    private const val N = 64
    private const val K = 16
    private val COS = Array(K) { u -> DoubleArray(N) { x -> kotlin.math.cos((2 * x + 1) * u * Math.PI / (2 * N)) } }

    fun of(p: MeanHash.Pixels): Array<LongArray>? {
        val small = MeanHash.lumaResized(p, N, N)
        val mean = small.average()
        var v = 0.0
        for (x in small) v += (x - mean) * (x - mean)
        if (kotlin.math.sqrt(v / small.size) < 6.0) return null // near-uniform: nothing to compare
        val tmp = Array(K) { DoubleArray(N) }
        for (u in 0 until K) for (y in 0 until N) {
            var s = 0.0
            val cu = COS[u]
            for (x in 0 until N) s += cu[x] * small[y * N + x]
            tmp[u][y] = s
        }
        val d = DoubleArray(K * K)
        for (u in 0 until K) for (vv in 0 until K) {
            var s = 0.0
            val cv = COS[vv]
            val tu = tmp[u]
            for (y in 0 until N) s += cv[y] * tu[y]
            d[vv * K + u] = s
        }
        return Array(8) { k -> bits(if (k == 0) d else turned(d, k)) }
    }

    /** The DCT of orientation [k]: a transpose swaps u and v, a mirror flips the sign of odd frequencies on its axis. */
    private fun turned(d: DoubleArray, k: Int): DoubleArray {
        val out = DoubleArray(d.size)
        for (v in 0 until K) for (u in 0 until K) {
            val su = if (k and 4 != 0) v else u
            val sv = if (k and 4 != 0) u else v
            var sign = 1.0
            if (k and 2 != 0 && u % 2 == 1) sign = -sign
            if (k and 1 != 0 && v % 2 == 1) sign = -sign
            out[v * K + u] = sign * d[sv * K + su]
        }
        return out
    }

    private fun bits(d: DoubleArray): LongArray {
        val median = d.copyOfRange(1, K * K).sorted()[(K * K - 1) / 2] // ignore the DC term
        val out = LongArray(K * K / 64)
        for (i in 0 until K * K) if (d[i] > median) out[i / 64] = out[i / 64] or (1L shl (i % 64))
        return out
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
    /** Photos: long side / short side of the picture without borders (0 = unknown). */
    val aspect: Float = 0f,
    /** Photos: [DctHash] of the 8 orientations. */
    val dct: Array<LongArray>? = null,
    val audio: IntArray? = null,
    val audioSeconds: Double = 0.0,
    val frames: List<LongArray?> = emptyList(),
) {
    /** Sound long enough to compare (Cedinia's "clip in longer" preset: at least 10 s). */
    val hasAudio: Boolean get() = audio != null && audio.isNotEmpty() && audioSeconds >= MIN_AUDIO_SECONDS

    val usable: Boolean get() = if (video) hasAudio || frames.any { it != null } else hash != null && colours != null && dct != null

    fun encode(): String = if (!video) {
        "p" + hex(hash) + ":" + (colours?.let { Base64.getEncoder().encodeToString(it) } ?: "-") + ":" +
            String.format(java.util.Locale.ROOT, "%.4f", aspect) + ":" + (dct?.let { d ->
                val buf = ByteBuffer.allocate(8 * 32)
                for (h in d) for (l in h) buf.putLong(l)
                Base64.getEncoder().encodeToString(buf.array())
            } ?: "-")
    } else buildString {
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
                    // Photos hashed by an older version (fewer parts): hash them again.
                    val parts = s.substring(1).split(':')
                    require(parts.size == 4)
                    val colours = if (parts[1] == "-") null else Base64.getDecoder().decode(parts[1]).also { require(it.size == 192) }
                    val dct = if (parts[3] == "-") null else {
                        val buf = ByteBuffer.wrap(Base64.getDecoder().decode(parts[3]))
                        require(buf.remaining() == 8 * 32)
                        Array(8) { LongArray(4) { buf.getLong() } }
                    }
                    Signature(video = false, hash = unhex(parts[0]), colours = colours, aspect = parts[2].toFloat(), dct = dct)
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
