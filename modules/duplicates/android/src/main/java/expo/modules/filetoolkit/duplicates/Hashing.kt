package expo.modules.filetoolkit.duplicates

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.util.Size
import expo.modules.filetoolkit.medialibrary.MediaItem
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** Reads the fingerprint ([Signature]) of a photo or video. */
object Hasher {
    private val VIDEO_POSITIONS = doubleArrayOf(0.15, 0.35, 0.50, 0.65, 0.85)

    fun signature(context: Context, item: MediaItem, active: () -> Boolean): Signature? = try {
        if (item.isVideo) video(context, item, active) else image(context, item)
    } catch (e: Exception) {
        null
    }

    private fun image(context: Context, item: MediaItem): Signature {
        val bmp = context.contentResolver.loadThumbnail(item.uri, Size(256, 256), null)
        try {
            val (px, w, h) = pixels(bmp)
            val p = MeanHash.trim(MeanHash.Pixels(px, w, h))
            return Signature(
                video = false,
                hash = MeanHash.of(p.px, p.w, p.h),
                colours = MeanHash.colours(p.px, p.w, p.h),
                aspect = p.aspect,
                dct = DctHash.of(p),
            )
        } finally {
            bmp.recycle()
        }
    }

    /** Sound first (Cedinia's way): decoding audio is far cheaper than seeking frames. Frames only for silent / short clips. */
    private fun video(context: Context, item: MediaItem, active: () -> Boolean): Signature? {
        val sound = AudioPrint.read(context, item.uri, active)
        if (!active()) return null
        val audio = sound?.fingerprint ?: IntArray(0)
        val seconds = sound?.seconds ?: 0.0
        val heard = Signature(video = true, audio = audio, audioSeconds = seconds)
        if (heard.hasAudio) return heard
        return Signature(video = true, audio = audio, audioSeconds = seconds, frames = frames(context, item))
    }

    private fun frames(context: Context, item: MediaItem): List<LongArray?> {
        val r = MediaMetadataRetriever()
        try {
            r.setDataSource(context, item.uri)
            val durMs = item.durationMs.takeIf { it > 0 }
                ?: r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                ?: 0L
            val times = if (durMs > 0) VIDEO_POSITIONS.map { (durMs * 1000 * it).toLong() } else listOf(0L)
            return times.map { t ->
                r.getScaledFrameAtTime(t, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 192, 192)?.let { f ->
                    try { hashOf(f) } finally { f.recycle() }
                }
            }
        } finally {
            runCatching { r.release() }
        }
    }

    private fun hashOf(source: Bitmap): LongArray? {
        val (px, w, h) = pixels(source)
        val p = MeanHash.trim(MeanHash.Pixels(px, w, h))
        return MeanHash.of(p.px, p.w, p.h)
    }

    private fun pixels(source: Bitmap): Triple<IntArray, Int, Int> {
        val soft = if (source.config == Bitmap.Config.HARDWARE) source.copy(Bitmap.Config.ARGB_8888, false) else source
        try {
            val px = IntArray(soft.width * soft.height)
            soft.getPixels(px, 0, soft.width, 0, 0, soft.width, soft.height)
            return Triple(px, soft.width, soft.height)
        } finally {
            if (soft !== source) soft.recycle()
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
