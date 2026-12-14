package expo.modules.filetoolkit.duplicates

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * Audio fingerprints, the way Czkawka / Cedinia find similar videos by their sound.
 *
 * Ported from rusty-chromaprint 0.3 (https://github.com/darksv/rusty-chromaprint, MIT licence), itself a port of
 * Chromaprint (https://acoustid.org/chromaprint), with the "test1" preset Czkawka uses:
 * mono 11025 Hz → 4096-sample frames every 1365 samples → 12-band chroma → smoothed, normalised →
 * 16 classifiers over a rolling image → one 32-bit value per frame (~8 per second).
 * [match] finds the stretches where two fingerprints line up (Chromaprint's match_fingerprints).
 */
object Chromaprint {
    const val SAMPLE_RATE = 11025
    const val FRAME = 4096
    // rusty-chromaprint: overlap = 4096 - 4096 / 3 = 2731, so a new frame starts every 4096 - 2731 = 1365 samples.
    const val STEP = FRAME - (FRAME - FRAME / 3)

    /** Seconds covered by one fingerprint value. */
    const val ITEM_SECONDS = STEP.toDouble() / SAMPLE_RATE

    /** A stretch where two fingerprints line up: [items] values long, [score] = mean differing bits (0–32, lower = closer). */
    class Segment(val offset1: Int, val offset2: Int, val items: Int, val score: Double) {
        val seconds: Double get() = items * ITEM_SECONDS
    }

    // ---------------- fingerprint ----------------

    /** Streams mono samples at [SAMPLE_RATE] (−1..1) in, fingerprint out. */
    class Fingerprinter {
        private val window = DoubleArray(FRAME) { i -> 0.54 - 0.46 * cos(2.0 * PI * i / (FRAME - 1.0)) }
        private val pending = DoubleArray(FRAME * 2)
        private var pendingLen = 0
        private val fft = RealFft(FRAME)
        private val spectrum = DoubleArray(FRAME / 2)
        private val frameBuf = DoubleArray(FRAME)

        // chroma
        private val minIndex = max(1, (FRAME.toDouble() * MIN_FREQ / SAMPLE_RATE).roundToInt())
        private val maxIndex = min(FRAME / 2, (FRAME.toDouble() * MAX_FREQ / SAMPLE_RATE).roundToInt())
        private val notes = IntArray(FRAME).also { n ->
            for (i in minIndex until maxIndex) {
                val freq = i.toDouble() * SAMPLE_RATE / FRAME
                val octave = log2(freq / (440.0 / 16.0))
                n[i] = floor(BANDS * (octave - floor(octave))).toInt()
            }
        }
        private val features = DoubleArray(BANDS)

        // chroma filter (5-tap smoothing over time, ring of 8 rows)
        private val ring = Array(8) { DoubleArray(BANDS) }
        private var ringOffset = 0
        private var ringSize = 1

        /** Normalised chroma rows, one per frame (after the filter's start-up). */
        private val rows = ArrayList<DoubleArray>()

        fun consume(samples: FloatArray, count: Int) {
            var i = 0
            while (i < count) {
                val take = min(count - i, pending.size - pendingLen)
                for (k in 0 until take) pending[pendingLen + k] = samples[i + k].toDouble()
                pendingLen += take
                i += take
                while (pendingLen >= FRAME) {
                    frame()
                    System.arraycopy(pending, STEP, pending, 0, pendingLen - STEP)
                    pendingLen -= STEP
                }
            }
        }

        private fun frame() {
            for (k in 0 until FRAME) frameBuf[k] = pending[k] * window[k]
            fft.powerSpectrum(frameBuf, spectrum)

            features.fill(0.0)
            for (k in minIndex until maxIndex) features[notes[k]] += spectrum[k]

            ring[ringOffset] = features.copyOf()
            ringOffset = (ringOffset + 1) % ring.size
            if (ringSize >= COEFFICIENTS.size) {
                val start = (ringOffset + ring.size - COEFFICIENTS.size) % ring.size
                val row = DoubleArray(BANDS)
                for (b in 0 until BANDS) {
                    var s = 0.0
                    for (j in COEFFICIENTS.indices) s += ring[(start + j) % ring.size][b] * COEFFICIENTS[j]
                    row[b] = s
                }
                var norm = 0.0
                for (v in row) norm += v * v
                norm = sqrt(norm)
                if (norm < 0.01) row.fill(0.0) else for (b in 0 until BANDS) row[b] /= norm
                rows += row
            } else {
                ringSize++
            }
        }

        /** The fingerprint of everything consumed so far (Chromaprint drops the last partial frame too). */
        fun finish(): IntArray {
            val n = rows.size
            if (n < MAX_FILTER_WIDTH) return IntArray(0)
            // Integral image: ii[r][c] = sum of rows < r, bands < c.
            val ii = Array(n + 1) { DoubleArray(BANDS + 1) }
            for (r in 0 until n) {
                var acc = 0.0
                val src = rows[r]
                val prev = ii[r]
                val cur = ii[r + 1]
                for (c in 0 until BANDS) {
                    acc += src[c]
                    cur[c + 1] = prev[c + 1] + acc
                }
            }
            val out = IntArray(n - MAX_FILTER_WIDTH + 1)
            for (x in out.indices) {
                var bits = 0
                for (cl in CLASSIFIERS) bits = (bits shl 2) or GRAY[cl.classify(ii, x)]
                out[x] = bits
            }
            return out
        }
    }

    /** One of Chromaprint's 16 classifiers: a Haar-like filter over (time × band), quantised to 2 bits. */
    private class Classifier(
        val kind: Int, val y: Int, val h: Int, val w: Int,
        val t0: Double, val t1: Double, val t2: Double,
    ) {
        fun classify(ii: Array<DoubleArray>, x: Int): Int {
            val v = apply(ii, x)
            return if (v < t1) (if (v < t0) 0 else 1) else if (v < t2) 2 else 3
        }

        private fun apply(ii: Array<DoubleArray>, x: Int): Double {
            fun area(r1: Int, c1: Int, r2: Int, c2: Int): Double =
                if (r1 == r2 || c1 == c2) 0.0 else ii[r2][c2] - ii[r1][c2] - ii[r2][c1] + ii[r1][c1]
            val a: Double
            val b: Double
            when (kind) {
                0 -> { a = area(x, y, x + w, y + h); b = 0.0 }
                1 -> { val h2 = h / 2; a = area(x, y + h2, x + w, y + h); b = area(x, y, x + w, y + h2) }
                2 -> { val w2 = w / 2; a = area(x + w2, y, x + w, y + h); b = area(x, y, x + w2, y + h) }
                3 -> {
                    val w2 = w / 2; val h2 = h / 2
                    a = area(x, y + h2, x + w2, y + h) + area(x + w2, y, x + w, y + h2)
                    b = area(x, y, x + w2, y + h2) + area(x + w2, y + h2, x + w, y + h)
                }
                4 -> {
                    val h3 = h / 3
                    a = area(x, y + h3, x + w, y + 2 * h3)
                    b = area(x, y, x + w, y + h3) + area(x, y + 2 * h3, x + w, y + h)
                }
                else -> {
                    val w3 = w / 3
                    a = area(x + w3, y, x + 2 * w3, y + h)
                    b = area(x, y, x + w3, y + h) + area(x + 2 * w3, y, x + w, y + h)
                }
            }
            return ln((1.0 + a) / (1.0 + b))
        }
    }

    private const val BANDS = 12
    private const val MIN_FREQ = 28
    private const val MAX_FREQ = 3520
    private val COEFFICIENTS = doubleArrayOf(0.25, 0.75, 1.0, 0.75, 0.25)
    private val GRAY = intArrayOf(0, 1, 3, 2)

    // Chromaprint preset "test1": (filter kind, y, height, width) + quantiser thresholds.
    private val CLASSIFIERS = listOf(
        Classifier(0, 0, 3, 15, 2.10543, 2.45354, 2.69414),
        Classifier(1, 0, 4, 14, -0.345922, 0.0463746, 0.446251),
        Classifier(1, 4, 4, 11, -0.392132, 0.0291077, 0.443391),
        Classifier(3, 0, 4, 14, -0.192851, 0.00583535, 0.204053),
        Classifier(2, 8, 2, 4, -0.0771619, -0.00991999, 0.0575406),
        Classifier(5, 6, 2, 15, -0.710437, -0.518954, -0.330402),
        Classifier(1, 9, 2, 16, -0.353724, -0.0189719, 0.289768),
        Classifier(3, 4, 2, 10, -0.128418, -0.0285697, 0.0591791),
        Classifier(3, 9, 2, 16, -0.139052, -0.0228468, 0.0879723),
        Classifier(2, 1, 3, 6, -0.133562, 0.00669205, 0.155012),
        Classifier(3, 3, 6, 2, -0.0267, 0.00804829, 0.0459773),
        Classifier(2, 8, 1, 10, -0.0972417, 0.0152227, 0.129003),
        Classifier(3, 4, 4, 14, -0.141434, 0.00374515, 0.149935),
        Classifier(5, 4, 2, 15, -0.64035, -0.466999, -0.285493),
        Classifier(5, 9, 2, 3, -0.322792, -0.254258, -0.174278),
        Classifier(2, 1, 8, 4, -0.0741375, -0.00590933, 0.0600357),
    )
    private val MAX_FILTER_WIDTH = CLASSIFIERS.maxOf { it.w }

    /** Power spectrum |X[k]|² (k < n/2) of a real frame, via one n/2-point complex FFT. */
    private class RealFft(private val n: Int) {
        private val m = n / 2
        private val re = DoubleArray(m)
        private val im = DoubleArray(m)
        private val rev = IntArray(m).also { r ->
            val bits = Integer.numberOfTrailingZeros(m)
            for (i in 0 until m) r[i] = Integer.reverse(i) ushr (32 - bits)
        }
        private val cosM = DoubleArray(m / 2) { cos(-2.0 * PI * it / m) }
        private val sinM = DoubleArray(m / 2) { sin(-2.0 * PI * it / m) }
        private val cosN = DoubleArray(m) { cos(-2.0 * PI * it / n) }
        private val sinN = DoubleArray(m) { sin(-2.0 * PI * it / n) }

        fun powerSpectrum(x: DoubleArray, out: DoubleArray) {
            for (i in 0 until m) {
                val j = rev[i]
                re[j] = x[2 * i]
                im[j] = x[2 * i + 1]
            }
            var size = 2
            while (size <= m) {
                val half = size / 2
                val step = m / size
                var start = 0
                while (start < m) {
                    for (k in 0 until half) {
                        val wr = cosM[k * step]
                        val wi = sinM[k * step]
                        val a = start + k
                        val b = a + half
                        val tr = re[b] * wr - im[b] * wi
                        val ti = re[b] * wi + im[b] * wr
                        re[b] = re[a] - tr
                        im[b] = im[a] - ti
                        re[a] += tr
                        im[a] += ti
                    }
                    start += size
                }
                size *= 2
            }
            for (k in 0 until m) {
                val j = if (k == 0) 0 else m - k
                // even / odd halves: E = (Z[k] + conj Z[m-k]) / 2, O = (Z[k] - conj Z[m-k]) / 2i
                val er = (re[k] + re[j]) / 2
                val ei = (im[k] - im[j]) / 2
                val or = (im[k] + im[j]) / 2
                val oi = -(re[k] - re[j]) / 2
                val xr = er + cosN[k] * or - sinN[k] * oi
                val xi = ei + cosN[k] * oi + sinN[k] * or
                out[k] = xr * xr + xi * xi
            }
        }
    }

    // ---------------- matching ----------------

    private const val ALIGN_BITS = 12
    private const val HASH_SHIFT = 32 - ALIGN_BITS
    private const val OFFSET_MASK = (1 shl (32 - ALIGN_BITS - 1)) - 1

    /** A fingerprint prepared for matching: (top 12 bits << 20 | index), sorted. Build once per fingerprint. */
    class Prepared(val fp: IntArray) {
        val keys: IntArray = IntArray(fp.size) { i -> ((fp[i] ushr HASH_SHIFT) shl HASH_SHIFT) or i }
            .also { k -> for (i in k.indices) k[i] = k[i] xor Int.MIN_VALUE; k.sort(); for (i in k.indices) k[i] = k[i] xor Int.MIN_VALUE }
    }

    /** Stretches where [a] and [b] line up (Chromaprint's match_fingerprints, best alignment only). */
    fun match(a: Prepared, b: Prepared): List<Segment> {
        val fp1 = a.fp
        val fp2 = b.fp
        if (fp1.isEmpty() || fp2.isEmpty() || fp1.size + 1 >= OFFSET_MASK || fp2.size + 1 >= OFFSET_MASK) return emptyList()

        // Histogram of offsets between equal 12-bit hash prefixes.
        val histogram = IntArray(fp1.size + fp2.size)
        val k1 = a.keys
        val k2 = b.keys
        var i = 0
        var j = 0
        while (i < k1.size && j < k2.size) {
            val h1 = k1[i] ushr HASH_SHIFT
            val h2 = k2[j] ushr HASH_SHIFT
            when {
                h1 < h2 -> i++
                h1 > h2 -> j++
                else -> {
                    var ie = i
                    while (ie < k1.size && k1[ie] ushr HASH_SHIFT == h1) ie++
                    var je = j
                    while (je < k2.size && k2[je] ushr HASH_SHIFT == h1) je++
                    for (x in i until ie) {
                        val o1 = k1[x] and OFFSET_MASK
                        for (y in j until je) histogram[o1 + fp2.size - (k2[y] and OFFSET_MASK)]++
                    }
                    i = ie
                    j = je
                }
            }
        }

        // Highest peak (ties → the later offset, as Chromaprint's reverse sort does).
        var bestCount = -1
        var best = -1
        for (x in histogram.indices) {
            val c = histogram[x]
            if (c <= 1) continue
            val left = x == 0 || histogram[x - 1] <= c
            val right = x == histogram.size - 1 || histogram[x + 1] <= c
            if (left && right && c >= bestCount) {
                bestCount = c
                best = x
            }
        }
        if (best < 0) return emptyList()

        val diff = best - fp2.size
        val offset1 = max(diff, 0)
        val offset2 = max(-diff, 0)
        val size = min(fp1.size - offset1, fp2.size - offset2)
        if (size <= 0) return emptyList()
        val bitCounts = DoubleArray(size) { Integer.bitCount(fp1[offset1 + it] xor fp2[offset2 + it]).toDouble() }
        val smoothed = gaussian(bitCounts.copyOf(), 8.0, 3)
        val grad = gradient(smoothed)
        for (x in grad.indices) grad[x] = abs(grad[x])

        val peaks = ArrayList<Int>()
        for (x in 0 until size) {
            val g = grad[x]
            if (x > 0 && x < size - 1 && g > 0.15 && g >= grad[x - 1] && g >= grad[x + 1] &&
                (peaks.isEmpty() || peaks.last() + 1 < x)
            ) peaks += x
        }
        peaks += size

        val segments = ArrayList<Segment>()
        var begin = 0
        for (end in peaks) {
            val duration = end - begin
            var sum = 0.0
            for (x in begin until end) sum += bitCounts[x]
            val score = sum / duration
            if (score < 10.0) {
                val seg = Segment(offset1 + begin, offset2 + begin, duration, score)
                val last = segments.lastOrNull()
                if (last != null && abs(last.score - score) < 0.7 &&
                    last.offset1 + last.items == seg.offset1 && last.offset2 + last.items == seg.offset2
                ) {
                    val items = last.items + seg.items
                    segments[segments.size - 1] =
                        Segment(last.offset1, last.offset2, items, (last.score * last.items + seg.score * seg.items) / items)
                } else {
                    segments += seg
                }
            }
            begin = end
        }
        return segments
    }

    /** Approximate gaussian blur by [n] box filters (Chromaprint's gaussian_filter). */
    private fun gaussian(input: DoubleArray, sigma: Double, n: Int): DoubleArray {
        val w = floor(sqrt(12.0 * sigma * sigma / n + 1.0)).toInt()
        val wl = w - if (w % 2 == 0) 1 else 0
        val wu = wl + 2
        val fwl = wl.toDouble()
        val m = Math.round((12.0 * sigma * sigma - n * fwl * fwl - 4.0 * n * fwl - 3.0 * n) / (-4.0 * fwl - 4.0)).toInt()
        var src = input
        var dst = DoubleArray(input.size)
        for (pass in 0 until n) {
            boxFilter(src, dst, if (pass < m) wl else wu)
            val t = src; src = dst; dst = t
        }
        return src
    }

    private class Reflect(private val size: Int) {
        var pos = 0
        private var forward = true
        fun fwd() {
            if (forward) { if (pos + 1 == size) forward = false else pos++ }
            else if (pos == 0) forward = true else pos--
        }
        fun back() {
            if (forward) { if (pos == 0) forward = false else pos-- }
            else if (pos + 1 == size) forward = true else pos++
        }
    }

    private fun boxFilter(input: DoubleArray, output: DoubleArray, w: Int) {
        val size = input.size
        if (w == 0 || size == 0) return
        val wl = w / 2
        val wr = w - wl
        val it1 = Reflect(size)
        val it2 = Reflect(size)
        repeat(wl) { it1.back(); it2.back() }
        var sum = 0.0
        repeat(w) { sum += input[it2.pos]; it2.fwd() }
        var o = 0
        if (size > w) {
            repeat(wl) { output[o++] = sum / w; sum += input[it2.pos] - input[it1.pos]; it1.fwd(); it2.fwd() }
            repeat(size - w - 1) { output[o++] = sum / w; sum += input[it2.pos] - input[it1.pos]; it2.pos++; it1.pos++ }
            repeat(wr + 1) { output[o++] = sum / w; sum += input[it2.pos] - input[it1.pos]; it1.fwd(); it2.fwd() }
        } else {
            repeat(size) { output[o++] = sum / w; sum += input[it2.pos] - input[it1.pos]; it1.fwd(); it2.fwd() }
        }
    }

    private fun gradient(x: DoubleArray): DoubleArray {
        val n = x.size
        val out = DoubleArray(n)
        when {
            n == 0 -> {}
            n == 1 -> out[0] = 0.0
            n == 2 -> { out[0] = x[1] - x[0]; out[1] = x[1] - x[0] }
            else -> {
                out[0] = x[1] - x[0]
                for (i in 1 until n - 1) out[i] = (x[i + 1] - x[i - 1]) / 2.0
                out[n - 1] = x[n - 1] - x[n - 2]
            }
        }
        return out
    }

    // ---------------- resampling ----------------

    /**
     * Streaming windowed-sinc resampler to [SAMPLE_RATE] (Blackman window, cut-off at 0.8 × the lower Nyquist,
     * 8 zero crossings a side, 256 phases), standing in for rusty-chromaprint's rubato resampler.
     */
    class Resampler(private val from: Int, private val sink: (FloatArray, Int) -> Unit) {
        private val passthrough = from == SAMPLE_RATE
        private val step = from.toDouble() / SAMPLE_RATE
        private val cutoff = 0.8 * min(1.0, SAMPLE_RATE.toDouble() / from)
        private val half = ceil(8.0 / cutoff).toInt()
        private val taps = 2 * half
        private val table: Array<FloatArray> = Array(PHASES) { p ->
            val frac = p.toDouble() / PHASES
            val row = DoubleArray(taps) { j ->
                val t = frac + half - 1 - j // distance from the output time to source sample j
                val x = t * cutoff
                val sinc = if (abs(x) < 1e-9) 1.0 else sin(PI * x) / (PI * x)
                val u = (t / half + 1.0) / 2.0 // 0..1 across the window
                val win = if (u <= 0.0 || u >= 1.0) 0.0 else 0.42 - 0.5 * cos(2 * PI * u) + 0.08 * cos(4 * PI * u)
                sinc * win
            }
            val sum = row.sum()
            FloatArray(taps) { (row[it] / sum).toFloat() }
        }
        private var buf = FloatArray(1 shl 16)
        private var len = half // starts with `half` zeros: source sample s sits at buf[s - base]
        private var base = -half.toLong()
        private var n = 0L // next output index
        private val out = FloatArray(4096)
        private var outLen = 0

        fun push(samples: FloatArray, count: Int) {
            if (passthrough) { sink(samples, count); return }
            append(samples, count)
            drain(Long.MAX_VALUE)
        }

        private fun append(samples: FloatArray, count: Int) {
            if (len + count > buf.size) {
                compact()
                if (len + count > buf.size) buf = buf.copyOf(max(buf.size * 2, len + count))
            }
            System.arraycopy(samples, 0, buf, len, count)
            len += count
        }

        fun flush() {
            if (passthrough) return
            val lastValid = floor((base + len - 1) / step).toLong() // last output that still lies on real samples
            append(FloatArray(half + 1), half + 1)
            drain(lastValid)
            if (outLen > 0) { sink(out, outLen); outLen = 0 }
        }

        private fun drain(limit: Long) {
            while (n <= limit) {
                val t = n * step
                val s = floor(t).toLong()
                val first = s - half + 1
                if (s + half - base >= len) break // needs samples we don't have yet
                val p = ((t - s) * PHASES).toInt().coerceAtMost(PHASES - 1)
                val w = table[p]
                var acc = 0f
                var idx = (first - base).toInt()
                for (j in 0 until taps) acc += buf[idx++] * w[j]
                out[outLen++] = acc
                n++
                if (outLen == out.size) { sink(out, outLen); outLen = 0 }
            }
        }

        private fun compact() {
            val need = floor(n * step).toLong() - half + 1
            val drop = (need - base).coerceIn(0L, len.toLong()).toInt()
            if (drop <= 0) return
            System.arraycopy(buf, drop, buf, 0, len - drop)
            len -= drop
            base += drop
        }

        private companion object { const val PHASES = 256 }
    }
}
