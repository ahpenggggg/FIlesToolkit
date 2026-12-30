package expo.modules.filetoolkit.duplicates

import expo.modules.filetoolkit.medialibrary.MediaItem
import java.util.concurrent.atomic.AtomicInteger
import java.util.stream.Collectors
import java.util.stream.IntStream
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** [exact]: byte-identical to the keeper. (A copy of another member carries that member's similarity.) */
data class GroupMember(val item: MediaItem, val similarity: Int, val exact: Boolean = false)

/** [members] first entry is the item kept by default (best quality). [id] = that keeper's MediaStore id. */
data class DupGroup(val id: Long, val members: List<GroupMember>) {
    val isVideo: Boolean get() = members.first().item.isVideo
}

/**
 * Groups look-alikes the way Czkawka / Cedinia do (see [Grouping], [Chromaprint], [MeanHash]):
 *  - photos: Mean hashes at most [tolerance] bits apart (15 of 256 at 80%, Cedinia's default), turned or mirrored too,
 *    plus a shape and colour check of our own (the Mean hash alone groups unrelated pictures with the same light layout)
 *  - videos with sound: the same sound for ≥ 90% of the shorter one ("clip in longer"), so re-encoded,
 *    trimmed or shortened copies are found whatever their frames look like
 *  - videos without usable sound: the Mean hashes of 5 frames
 */
object DuplicateFinder {

    /** Hamming distance shown as similarity: 0 bits = 100%, 15 bits = 80%, 75 bits = 0%. */
    private const val BITS_AT_ZERO = 75.0

    fun tolerance(threshold: Double): Int = floor((1.0 - threshold) * BITS_AT_ZERO + 1e-9).toInt().coerceAtLeast(0)

    private fun percent(distance: Int): Int = (max(0.0, 1.0 - distance / BITS_AT_ZERO) * 100).roundToInt()

    // Cedinia's "clip in longer" audio preset.
    private const val AUDIO_MAX_DIFFERENCE = 4.0 // mean differing bits (of 32) for a stretch to count
    private const val AUDIO_LENGTH_RATIO = 0.05  // shorter / longer
    private const val AUDIO_COVERAGE = 0.90      // share of the shorter one that must match

    // Best copy first: a name the user gave ("BALI_00001") whatever its quality, then highest resolution,
    // then largest file, then oldest (most likely the original).
    private val bestFirst = compareByDescending<MediaItem> { SortedNames.rank(it.name) }
        .thenByDescending { it.width.toLong() * it.height }
        .thenByDescending { it.size }
        .thenBy { it.dateTaken.takeIf { t -> t > 0 } ?: (it.dateModified * 1000) }

    /** [find] for each folder on its own: a group never holds items of two folders. Each set of [exact] is of one folder. */
    fun findWithinFolders(
        entries: List<Pair<MediaItem, Signature>>,
        exact: List<List<MediaItem>>,
        threshold: Double,
        onProgress: (done: Int, total: Int) -> Unit,
    ): List<DupGroup> {
        val byDir = entries.groupBy { it.first.dir }
        val exactByDir = exact.groupBy { it.first().dir }
        var before = 0
        return (byDir.keys + exactByDir.keys).flatMap { dir ->
            val own = byDir[dir].orEmpty()
            val groups = find(own, exactByDir[dir].orEmpty(), threshold) { d, _ -> onProgress(before + d, entries.size) }
            before += own.size
            groups
        }
    }

    /**
     * @param exact sets of byte-identical items ([ExactCopies]). Only the best of each set is compared by look;
     * the others join its group as exact copies, and a set that looks like nothing else is a group of its own.
     */
    fun find(
        entries: List<Pair<MediaItem, Signature>>,
        exact: List<List<MediaItem>>,
        threshold: Double,
        onProgress: (done: Int, total: Int) -> Unit,
    ): List<DupGroup> {
        val twins = HashMap<Long, List<MediaItem>>() // best of a set → the other copies
        val bestOf = HashMap<Long, MediaItem>()
        val hidden = HashSet<Long>()
        for (set in exact) {
            val sorted = set.sortedWith(bestFirst)
            twins[sorted[0].id] = sorted.drop(1)
            bestOf[sorted[0].id] = sorted[0]
            sorted.drop(1).forEach { hidden += it.id }
        }
        val usable = entries.filter { it.second.usable && it.first.id !in hidden }
        val photos = usable.filter { !it.first.isVideo }
        val heard = usable.filter { it.first.isVideo && it.second.hasAudio }
        val seen = usable.filter { it.first.isVideo && !it.second.hasAudio }
        val total = usable.size
        val tol = tolerance(threshold)
        val alike = photoGroups(photos, tol, threshold) { onProgress(it, total) } +
            audioGroups(heard, max(AUDIO_COVERAGE, threshold)) { onProgress(photos.size + it, total) } +
            frameGroups(seen, tol) { onProgress(photos.size + heard.size + it, total) }
        onProgress(total, total)

        // Each item is the best of its exact set, so the keeper stays first; copies follow the item they match.
        val grouped = HashSet<Long>()
        val groups = ArrayList<DupGroup>()
        for (g in alike) {
            val members = ArrayList<GroupMember>()
            g.members.forEachIndexed { i, m ->
                members += m
                grouped += m.item.id
                twins[m.item.id]?.forEach { members += GroupMember(it, if (i == 0) 100 else m.similarity, exact = i == 0) }
            }
            groups += DupGroup(g.id, members)
        }
        for ((best, copies) in twins) {
            if (best in grouped) continue
            groups += DupGroup(best, listOf(GroupMember(bestOf.getValue(best), 100)) + copies.map { GroupMember(it, 100, exact = true) })
        }
        return groups.sortedByDescending { g ->
            val k = g.members.first().item
            k.dateTaken.takeIf { it > 0 } ?: (k.dateModified * 1000)
        }
    }

    // Checks on top of Czkawka's Mean hash, which only sees which parts are brighter than the picture's own average:
    // a dark and a bright picture, or a picture and a coincidentally similar turned one, can hash alike.
    private const val SHAPE_GAP = 0.12         // aspect ratios (long side / short side) at most 12% apart
    private const val COLOUR_FLOOR = 0.60       // 8×8 colour grids at least this alike
    private const val TURNED_COLOUR_FLOOR = 0.80 // … and more so for a turned / mirrored match (a real one is identical)
    private const val DCT_BITS_AT_ZERO = 160.0  // DctHash bits allowed: (1 − threshold) × 160, so 32 at 80%

    /**
     * Photos: Mean hashes at most [tol] bits apart, as they are or turned / mirrored, of the same shape and colours,
     * confirmed by the finer [DctHash] in the same orientation;
     * grouped by [Grouping] (Czkawka's closest parent).
     */
    private fun photoGroups(list: List<Pair<MediaItem, Signature>>, tol: Int, threshold: Double, progress: (Int) -> Unit): List<DupGroup> {
        val n = list.size
        if (n < 2) return emptyList()
        val hashes = list.map { it.second.hash!! }
        val colours = list.map { it.second.colours!! }
        val dct = list.map { it.second.dct!! }
        val dctTol = floor((1.0 - threshold) * DCT_BITS_AT_ZERO + 1e-9).toInt()
        val turned = hashes.map { Bits.orientations(it) }
        val ones = IntArray(n) { Bits.ones(hashes[it]) }

        /** Bits apart of the closest acceptable orientation of [j] to [i], or [Int.MAX_VALUE]. */
        fun distance(i: Int, j: Int): Int {
            // Turning / mirroring only moves bits, so the count of 1s can't change: a gap > tol rules a pair out cheaply.
            if (abs(ones[i] - ones[j]) > tol) return Int.MAX_VALUE
            if (!shapesMatch(list[i], list[j])) return Int.MAX_VALUE
            var best = Int.MAX_VALUE
            for (k in 0 until 8) {
                val d = Bits.distance(hashes[i], turned[j][k])
                if (d > tol || d >= best) continue
                val floor = if (k == 0) COLOUR_FLOOR else TURNED_COLOUR_FLOOR
                if (MeanHash.colourSimilarity(colours[i], colours[j], k) < floor) continue
                if (Bits.distance(dct[i][0], dct[j][k]) > dctTol) continue
                best = d
            }
            return best
        }

        /** For display: closest orientation, no checks. */
        fun bitsApart(i: Int, j: Int): Int = turned[j].minOf { Bits.distance(hashes[i], it) }

        val done = AtomicInteger(0)
        val links = IntStream.range(0, n).parallel().mapToObj { i ->
            val out = ArrayList<Grouping.Link>()
            for (j in i + 1 until n) {
                val d = distance(i, j)
                if (d <= tol) {
                    out += Grouping.Link(i, d, j)
                    out += Grouping.Link(j, d, i)
                }
            }
            val c = done.incrementAndGet()
            if (c % 200 == 0) progress(c)
            out
        }.collect(Collectors.toList()).flatten()

        return Grouping.stars(n, BooleanArray(n), links).map { star ->
            val idx = (listOf(star.parent) + star.children.map { it.first }).sortedWith(compareBy(bestFirst) { list[it].first })
            val keeper = idx.first()
            DupGroup(list[keeper].first.id, idx.mapIndexed { k, i ->
                GroupMember(list[i].first, if (k == 0) 100 else percent(bitsApart(keeper, i)))
            })
        }
    }

    /**
     * Same aspect ratio (±12%), whichever way up, of the pictures without their borders (so a photo and a screenshot
     * of it with bars still match). Different shapes = different picture or a heavy crop.
     */
    private fun shapesMatch(a: Pair<MediaItem, Signature>, b: Pair<MediaItem, Signature>): Boolean {
        val ra = a.second.aspect.toDouble().takeIf { it > 0 } ?: ratio(a.first) ?: return true
        val rb = b.second.aspect.toDouble().takeIf { it > 0 } ?: ratio(b.first) ?: return true
        return abs(ra - rb) / max(ra, rb) <= SHAPE_GAP
    }

    private fun ratio(m: MediaItem): Double? =
        if (m.width <= 0 || m.height <= 0) null else max(m.width, m.height).toDouble() / min(m.width, m.height)

    /**
     * Videos by sound (Czkawka's compare_audio_fingerprints): best copy first, each takes every not-yet-grouped video
     * whose sound matches it for [coverage] of the shorter one.
     */
    private fun audioGroups(list: List<Pair<MediaItem, Signature>>, coverage: Double, progress: (Int) -> Unit): List<DupGroup> {
        if (list.size < 2) return emptyList()
        val order = list.indices.sortedWith(compareBy(bestFirst) { list[it].first })
        val prepared = list.map { Chromaprint.Prepared(it.second.audio!!) }
        val used = BooleanArray(list.size)
        val out = ArrayList<DupGroup>()
        order.forEachIndexed { step, f ->
            if (step % 10 == 0) progress(step)
            if (used[f]) return@forEachIndexed
            val fs = list[f].second
            val hits = IntStream.range(0, list.size).parallel().mapToObj { e ->
                if (e == f || used[e]) return@mapToObj null
                val es = list[e].second
                val shorter = min(fs.audioSeconds, es.audioSeconds)
                val longer = max(fs.audioSeconds, es.audioSeconds)
                if (longer <= 0.0 || shorter / longer < AUDIO_LENGTH_RATIO) return@mapToObj null
                val matched = Chromaprint.match(prepared[f], prepared[e])
                    .filter { it.score < AUDIO_MAX_DIFFERENCE }
                    .sumOf { it.items }
                // Share of the shorter fingerprint (not of its decoded length, which also counts the ~2.6 s
                // Chromaprint needs to warm up, so a 12 s copy could never reach 90%).
                val share = matched.toDouble() / min(prepared[f].fp.size, prepared[e].fp.size)
                if (share >= coverage) e to share else null
            }.collect(Collectors.toList()).filterNotNull()
            if (hits.isEmpty()) return@forEachIndexed
            used[f] = true
            hits.forEach { used[it.first] = true }
            val members = listOf(GroupMember(list[f].first, 100)) +
                hits.sortedWith(compareBy(bestFirst) { list[it.first].first })
                    .map { (e, share) -> GroupMember(list[e].first, (min(1.0, share) * 100).roundToInt()) }
            out += DupGroup(list[f].first.id, members)
        }
        return out
    }

    /** Videos without usable sound: mean distance of their frames' hashes, frame by frame, grouped by [Grouping]. */
    private fun frameGroups(list: List<Pair<MediaItem, Signature>>, tol: Int, progress: (Int) -> Unit): List<DupGroup> {
        val n = list.size
        if (n < 2) return emptyList()
        fun distance(i: Int, j: Int): Int {
            val (a, sa) = list[i]
            val (b, sb) = list[j]
            if (!durationsMatch(a, b)) return Int.MAX_VALUE
            var sum = 0
            var count = 0
            for (k in 0 until min(sa.frames.size, sb.frames.size)) {
                val x = sa.frames[k] ?: continue
                val y = sb.frames[k] ?: continue
                sum += Bits.distance(x, y)
                count++
            }
            val required = if (sa.frames.size > 1 && sb.frames.size > 1) 2 else 1
            return if (count < required) Int.MAX_VALUE else (sum.toDouble() / count).roundToInt()
        }
        val links = ArrayList<Grouping.Link>()
        for (i in 0 until n) {
            if (i % 50 == 0) progress(i)
            for (j in i + 1 until n) {
                val d = distance(i, j)
                if (d <= tol) {
                    links += Grouping.Link(i, d, j)
                    links += Grouping.Link(j, d, i)
                }
            }
        }
        return Grouping.stars(n, BooleanArray(n), links).map { star ->
            val idx = (listOf(star.parent) + star.children.map { it.first }).sortedWith(compareBy(bestFirst) { list[it].first })
            val keeper = idx.first()
            DupGroup(list[keeper].first.id, idx.mapIndexed { k, i ->
                GroupMember(list[i].first, if (k == 0) 100 else percent(min(distance(min(i, keeper), max(i, keeper)), BITS_AT_ZERO.toInt())))
            })
        }
    }

    private fun durationsMatch(a: MediaItem, b: MediaItem): Boolean {
        val x = a.durationMs
        val y = b.durationMs
        if (x <= 0 || y <= 0) return true
        return abs(x - y) <= max(1500L, max(x, y) / 10)
    }
}
