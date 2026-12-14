package expo.modules.filetoolkit.duplicates

import expo.modules.filetoolkit.medialibrary.MediaItem
import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.Base64
import android.util.Size
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Fingerprint of a single image / video frame:
 *  - [phash]: 256-bit DCT perceptual hash (structure, grayscale)
 *  - [color]: 8x8 RGB thumbnail, 192 bytes (colour layout)
 *
 * Both are scored on a *calibrated* scale where 0% ≈ two unrelated images and 100% = identical,
 * and the final score is the LOWER of the two — an item must match in structure AND colour.
 *
 * Photos also carry [turns]: the structure hash of the 7 other ways the picture can be turned or mirrored
 * (see [Orientation]), so a rotated or flipped copy still matches. The colour grid is turned when compared.
 */
class FrameFeature(val phash: LongArray, val color: ByteArray, val turns: List<LongArray>? = null) {

    /** Structure similarity. Unrelated images differ in ~128 of 256 bits, so map 0..128 bits → 100%..0%. */
    fun structure(o: FrameFeature): Double = structure(o.phash)

    private fun structure(other: LongArray): Double {
        var d = 0
        for (i in phash.indices) d += java.lang.Long.bitCount(phash[i] xor other[i])
        return max(0.0, 1.0 - d / 128.0)
    }

    /** Best structure match against [o] as it is or turned / mirrored: (orientation, score). */
    fun bestTurn(o: FrameFeature): Pair<Int, Double> {
        var best = structure(o)
        var turn = 0
        o.turns?.forEachIndexed { i, t ->
            val s = structure(t)
            if (s > best) {
                best = s
                turn = i + 1
            }
        }
        return turn to best
    }

    /** Colour similarity against [o] seen in orientation [turn]. Mean absolute RGB difference: 0 → 100%, ≥48 (of 255) → 0%. */
    fun colour(o: FrameFeature, turn: Int = 0): Double {
        var sum = 0
        for (y in 0 until 8) for (x in 0 until 8) {
            val mine = (y * 8 + x) * 3
            val theirs = Orientation.source(turn, x, y, 8) * 3
            for (ch in 0 until 3) sum += abs((color[mine + ch].toInt() and 0xFF) - (o.color[theirs + ch].toInt() and 0xFF))
        }
        val mad = sum.toDouble() / color.size
        return max(0.0, 1.0 - mad / 48.0)
    }

    fun similarity(o: FrameFeature): Double = min(structure(o), colour(o))

    fun encode(): String {
        val base = phash.joinToString(".") { java.lang.Long.toHexString(it) } + ":" + Base64.encodeToString(color, Base64.NO_WRAP)
        val t = turns ?: return base
        val bytes = java.nio.ByteBuffer.allocate(t.size * 32)
        for (h in t) for (l in h) bytes.putLong(l)
        return base + ":" + Base64.encodeToString(bytes.array(), Base64.NO_WRAP)
    }

    companion object {
        fun decode(s: String): FrameFeature? = runCatching {
            val parts = s.split(':')
            val longs = parts[0].split('.').map { java.lang.Long.parseUnsignedLong(it, 16) }.toLongArray()
            val bytes = Base64.decode(parts[1], Base64.NO_WRAP)
            val turns = parts.getOrNull(2)?.let { t ->
                val buf = java.nio.ByteBuffer.wrap(Base64.decode(t, Base64.NO_WRAP))
                if (buf.remaining() != 7 * 32) return@runCatching null
                List(7) { LongArray(4) { buf.getLong() } }
            }
            if (longs.size != 4 || bytes.size != 192) null else FrameFeature(longs, bytes, turns)
        }.getOrNull()
    }
}

/**
 * The 8 ways to turn or mirror a square picture. Orientation k = transpose (bit 2), then mirror left-right (bit 1),
 * then mirror top-bottom (bit 0); 0 is as it is. Together they cover every 90° turn, with and without a mirror.
 */
object Orientation {
    /** Index (y * n + x) of the pixel of the original that lands at (x, y) in orientation [k] of an n×n grid. */
    fun source(k: Int, x: Int, y: Int, n: Int): Int {
        val a = if (k and 2 != 0) n - 1 - x else x
        val b = if (k and 1 != 0) n - 1 - y else y
        return if (k and 4 != 0) a * n + b else b * n + a
    }

    /**
     * The DCT of orientation [k], from the DCT [d] (d[v * size + u], u = across, v = down) of the original:
     * a transpose swaps u and v, a mirror flips the sign of odd frequencies along its axis.
     */
    fun dct(d: DoubleArray, k: Int, size: Int): DoubleArray {
        val out = DoubleArray(d.size)
        for (v in 0 until size) for (u in 0 until size) {
            val su = if (k and 4 != 0) v else u
            val sv = if (k and 4 != 0) u else v
            var sign = 1.0
            if (k and 2 != 0 && u % 2 == 1) sign = -sign
            if (k and 1 != 0 && v % 2 == 1) sign = -sign
            out[v * size + u] = sign * d[sv * size + su]
        }
        return out
    }
}

object PerceptualHash {
    private const val N = 64   // downsample size
    private const val K = 16   // keep 16x16 lowest DCT frequencies → 256 bits
    private val cosTable = Array(K) { u -> DoubleArray(N) { x -> cos((2 * x + 1) * u * PI / (2 * N)) } }

    /**
     * Returns null for near-uniform images (black pocket shots, blank screens) whose fingerprint is meaningless.
     * [turns]: also hash the 7 turned / mirrored orientations (photos), derived from the same DCT.
     */
    fun feature(source: Bitmap, turns: Boolean = false): FrameFeature? {
        val soft = if (source.config == Bitmap.Config.HARDWARE) source.copy(Bitmap.Config.ARGB_8888, false) else source
        try {
            // ---- structure ----
            val small = Bitmap.createScaledBitmap(soft, N, N, true)
            val px = IntArray(N * N)
            small.getPixels(px, 0, N, 0, 0, N, N)
            if (small !== soft) small.recycle()

            val g = DoubleArray(N * N) { i ->
                val c = px[i]
                0.299 * ((c shr 16) and 0xFF) + 0.587 * ((c shr 8) and 0xFF) + 0.114 * (c and 0xFF)
            }
            val mean = g.average()
            val std = sqrt(g.sumOf { (it - mean) * (it - mean) } / g.size)
            if (std < 6.0) return null

            val tmp = Array(K) { DoubleArray(N) }
            for (u in 0 until K) for (y in 0 until N) {
                var s = 0.0
                val row = y * N
                val cu = cosTable[u]
                for (x in 0 until N) s += cu[x] * g[row + x]
                tmp[u][y] = s
            }
            val d = DoubleArray(K * K)
            for (u in 0 until K) for (v in 0 until K) {
                var s = 0.0
                val cv = cosTable[v]
                val tu = tmp[u]
                for (y in 0 until N) s += cv[y] * tu[y]
                d[v * K + u] = s
            }
            val bits = bitsOf(d)
            val turned = if (turns) (1 until 8).map { k -> bitsOf(Orientation.dct(d, k, K)) } else null

            // ---- colour ----
            val tiny = Bitmap.createScaledBitmap(soft, 8, 8, true)
            val cp = IntArray(64)
            tiny.getPixels(cp, 0, 8, 0, 0, 8, 8)
            if (tiny !== soft) tiny.recycle()
            val color = ByteArray(192)
            for (i in 0 until 64) {
                color[i * 3] = ((cp[i] shr 16) and 0xFF).toByte()
                color[i * 3 + 1] = ((cp[i] shr 8) and 0xFF).toByte()
                color[i * 3 + 2] = (cp[i] and 0xFF).toByte()
            }
            return FrameFeature(bits, color, turned)
        } finally {
            if (soft !== source) soft.recycle()
        }
    }

    private fun bitsOf(d: DoubleArray): LongArray {
        val median = d.copyOfRange(1, K * K).sorted()[(K * K - 1) / 2] // ignore DC term
        val bits = LongArray(K * K / 64)
        for (i in 0 until K * K) if (d[i] > median) bits[i / 64] = bits[i / 64] or (1L shl (i % 64))
        return bits
    }
}

/** Fingerprint of one item: 1 frame for a photo, several sampled frames for a video. null = unusable frame. */
class Signature(val frames: List<FrameFeature?>) {

    val usable: Boolean get() = frames.any { it != null }

    /**
     * @param floor photos only: if structure alone is already below this, skip the colour check and return early
     * (the result is then just "below floor", which is all the caller needs).
     */
    fun similarity(other: Signature, floor: Double = 0.0): Double {
        if (frames.size == 1 && other.frames.size == 1) {
            val a = frames[0] ?: return 0.0
            val b = other.frames[0] ?: return 0.0
            var turn = 0
            var s = a.structure(b)
            // Only look at turned / mirrored versions when the picture as it is doesn't already match.
            if (s < floor || floor == 0.0) a.bestTurn(b).let { (t, best) -> if (best > s) { turn = t; s = best } }
            return if (s < floor) s else min(s, a.colour(b, turn))
        }
        val scores = ArrayList<Double>(frames.size)
        for (i in 0 until min(frames.size, other.frames.size)) {
            val a = frames[i] ?: continue
            val b = other.frames[i] ?: continue
            scores += a.similarity(b)
        }
        val required = if (frames.size > 1 && other.frames.size > 1) 2 else 1
        if (scores.size < required) return 0.0
        // Videos: one badly mismatched frame drags the score down, so an intro shared by two different clips can't carry it.
        return min(scores.average(), scores.min() + 0.10)
    }

    fun encode(): String = frames.joinToString(",") { it?.encode() ?: "-" }

    companion object {
        fun decode(s: String): Signature? = runCatching {
            val frames = s.split(',').map { if (it == "-") null else FrameFeature.decode(it) ?: error("bad frame") }
            Signature(frames)
        }.getOrNull()
    }
}

object Hasher {
    private val VIDEO_POSITIONS = doubleArrayOf(0.15, 0.35, 0.50, 0.65, 0.85)

    fun signature(context: Context, item: MediaItem): Signature? = try {
        if (item.isVideo) video(context, item) else image(context, item)
    } catch (e: Exception) {
        null
    }

    private fun image(context: Context, item: MediaItem): Signature {
        val bmp = context.contentResolver.loadThumbnail(item.uri, Size(256, 256), null)
        val f = PerceptualHash.feature(bmp, turns = true)
        bmp.recycle()
        return Signature(listOf(f))
    }

    private fun video(context: Context, item: MediaItem): Signature {
        val r = MediaMetadataRetriever()
        try {
            r.setDataSource(context, item.uri)
            val durMs = item.durationMs.takeIf { it > 0 }
                ?: r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                ?: 0L
            val times = if (durMs > 0) VIDEO_POSITIONS.map { (durMs * 1000 * it).toLong() } else listOf(0L)
            val frames = times.map { t ->
                r.getScaledFrameAtTime(t, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 192, 192)?.let { f ->
                    PerceptualHash.feature(f).also { f.recycle() }
                }
            }
            return Signature(frames)
        } finally {
            runCatching { r.release() }
        }
    }
}

/** On-disk cache so rescans only hash new or changed files. */
class HashCache(private val file: File) {
    private val map = ConcurrentHashMap<String, String>()

    fun key(item: MediaItem) = "${item.id}:${item.dateModified}:${item.size}"

    fun load() {
        if (!file.exists()) return
        file.forEachLine { line ->
            val tab = line.indexOf('\t')
            if (tab > 0) map[line.substring(0, tab)] = line.substring(tab + 1)
        }
    }

    fun get(item: MediaItem): Signature? = map[key(item)]?.let(Signature::decode)

    fun put(item: MediaItem, sig: Signature) {
        map[key(item)] = sig.encode()
    }

    /** Plain text values, for caches of something other than a [Signature] (e.g. content hashes). */
    fun text(item: MediaItem): String? = map[key(item)]

    fun putText(item: MediaItem, value: String) {
        map[key(item)] = value
    }

    /** Drop entries not in [validKeys] (call only after a full-library scan). */
    fun prune(validKeys: Set<String>) {
        map.keys.retainAll(validKeys)
    }

    fun save() {
        val tmp = File(file.parentFile, file.name + ".tmp")
        tmp.bufferedWriter().use { w -> for ((k, v) in map) { w.write(k); w.write('\t'.code); w.write(v); w.newLine() } }
        tmp.renameTo(file)
    }
}
