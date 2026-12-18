package expo.modules.filetoolkit.compress

import android.content.ContentUris
import android.content.Context
import android.media.MediaScannerConnection
import android.graphics.Bitmap
import android.net.Uri
import android.util.Size
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.filetoolkit.medialibrary.FolderFilter
import expo.modules.filetoolkit.medialibrary.MediaItem
import expo.modules.filetoolkit.medialibrary.MediaRegistry
import expo.modules.filetoolkit.medialibrary.MediaScanner
import expo.modules.filetoolkit.medialibrary.launchFor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

class ListVideosOptions : Record {
    @Field val folderIds: List<String> = emptyList()
    @Field val includeSubfolders: Boolean = true
    @Field val minSize: Double = 5.0 * 1048576
}

class CompressOptions : Record {
    @Field val id: String = ""
    /** Shown in the notification, e.g. "2 of 5". */
    @Field val label: String = ""
    /** "h265" (default) or "h264". */
    @Field val codec: String = "h265"
    /** HDR videos stay HDR (H.265 only); otherwise they become SDR. */
    @Field val keepHdr: Boolean = true
    /**
     * Write a good result straight over the original, in its folder (needs all files access); otherwise it is saved
     * to Download/Compressed and the original kept. A result the quality check is unsure of is always saved apart.
     */
    @Field val replace: Boolean = false
}

class RenameItem : Record {
    @Field val id: String = ""
    @Field val name: String = ""
}

/** Compress video: lists large videos, re-encodes them and saves the result next to the library. */
class CompressModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var work: Job? = null

    private val ctx: Context get() = appContext.reactContext ?: error("React context not available")

    override fun definition() = ModuleDefinition {
        Name("FTCompress")
        Events("onCompressProgress")

        /** Starts the foreground service for a batch, so it keeps going in the background. */
        Function("beginSession") { text: String -> CompressService.start(ctx, text) }

        Function("endSession") { CompressService.stop(ctx) }

        /** A small cached JPEG of the video's system thumbnail (cheap to scroll through). */
        AsyncFunction("thumbnail") { id: String, size: Int, promise: Promise ->
            scope.launchFor(promise) { thumbnail(id, size) }
        }

        AsyncFunction("listVideos") { opts: ListVideosOptions, promise: Promise ->
            scope.launchFor(promise) { listVideos(opts) }
        }

        AsyncFunction("compressVideo") { opts: CompressOptions, promise: Promise ->
            work = scope.launchFor(promise) { compress(opts) }
        }

        Function("cancel") { work?.cancel() }

        AsyncFunction("finalizeNames") { items: List<RenameItem>, promise: Promise ->
            scope.launchFor(promise) {
                withContext(Dispatchers.IO) {
                    for (it in items) MediaRegistry.created(it.id)?.let { uri -> MediaWriter.rename(ctx, uri, it.name) }
                }
                null
            }
        }

        OnDestroy { scope.cancel() }
    }

    private suspend fun listVideos(o: ListVideosOptions): List<Map<String, Any?>> {
        val items = withContext(Dispatchers.IO) {
            MediaScanner.query(ctx, photos = false, videos = true, filter = FolderFilter(o.folderIds.toSet(), o.includeSubfolders))
        }.filter { it.size >= o.minSize }.sortedByDescending { it.size }
        items.forEach(MediaRegistry::remember)
        val gate = Semaphore(4)
        return coroutineScope {
            items.map { item ->
                async(Dispatchers.IO) {
                    gate.withPermit {
                        val info = Transcoder.probe(ctx, item)
                        MediaRegistry.asset(item) + mapOf(
                            "readable" to (info != null),
                            "fps" to (info?.fps ?: 0.0),
                            "videoBitrate" to (info?.videoBitrate ?: 0L).toDouble(),
                            "rotation" to (info?.rotation ?: 0),
                            "codedWidth" to (info?.width ?: item.width),
                            "codedHeight" to (info?.height ?: item.height),
                            "probedDurationMs" to (info?.durationMs ?: item.durationMs).toDouble(),
                            "videoCodec" to info?.mime,
                            "hdr" to (info?.hdr ?: false),
                            "cloudOnly" to false,
                        )
                    }
                }
            }.awaitAll()
        }
    }

    private suspend fun compress(o: CompressOptions): Map<String, Any?> {
        val item = MediaRegistry.item(o.id) ?: return mapOf("status" to "failed", "reason" to "Video not found — refresh the list")
        val workDir = File(ctx.cacheDir, "compress").apply { mkdirs() }
        var shown = -1
        CompressService.update(ctx, notificationText(o, item.name), -1)
        val codec = Codec.of(o.codec)
        val outcome = Transcoder.encode(ctx, item, workDir, codec, o.keepHdr) { p ->
            val percent = (p * 100).toInt()
            if (percent != shown) {
                shown = percent
                sendEvent("onCompressProgress", mapOf("id" to o.id, "progress" to p.toDouble()))
                CompressService.update(ctx, notificationText(o, item.name), percent)
            }
        }
        return when (outcome) {
            is EncodeOutcome.Skipped -> mapOf("status" to "skipped", "reason" to outcome.reason)
            is EncodeOutcome.Failed -> mapOf("status" to "failed", "reason" to outcome.reason)
            is EncodeOutcome.Done -> try {
                val newSize = outcome.file.length()
                // Straight over the original when asked and the result is sure; a failed replace falls back to a copy.
                var replaceFailed: String? = null
                if (o.replace && outcome.review == null) {
                    val written = try {
                        withContext(Dispatchers.IO) { replaceOriginal(item, outcome.file, workDir) }
                    } catch (e: IOException) {
                        replaceFailed = e.message ?: "unknown error"
                        null
                    }
                    if (written != null) {
                        return mapOf(
                            "status" to "compressed",
                            "newId" to o.id,
                            "newSize" to newSize.toDouble(),
                            "review" to null,
                            "match" to outcome.match,
                            "codec" to (outcome.hdr?.let { "${codec.label} · $it" } ?: codec.label),
                            "width" to outcome.width,
                            "height" to outcome.height,
                            "savedTo" to null,
                            "replaced" to true,
                            "replacedName" to written.name,
                            "finalName" to written.name,
                        )
                    }
                }
                val uri = withContext(Dispatchers.IO) {
                    MediaWriter.insertCompressed(
                        ctx, item, outcome.file, "video/mp4", "mp4",
                        nameSuffix = if (outcome.review != null) "_compressed" else "",
                    )
                }
                val newId = "v:" + ContentUris.parseId(uri)
                MediaRegistry.rememberCreated(newId, uri)
                mapOf(
                    "status" to "compressed",
                    "newId" to newId,
                    "newSize" to newSize.toDouble(),
                    "review" to outcome.review,
                    "match" to outcome.match,
                    "codec" to (outcome.hdr?.let { "${codec.label} · $it" } ?: codec.label),
                    "width" to outcome.width,
                    "height" to outcome.height,
                    "savedTo" to MediaWriter.COMPRESSED_FOLDER,
                    "replaced" to false,
                    "replaceFailed" to replaceFailed,
                    "finalName" to MediaWriter.finalName(item, "mp4"),
                )
            } catch (e: Exception) {
                mapOf("status" to "failed", "reason" to "Couldn't save: ${e.message}")
            } finally {
                outcome.file.delete()
            }
        }
    }

    /**
     * Puts [result] where [item] is, keeping its date. An MP4-family original (mp4, m4v, mov, 3gp) is overwritten in
     * place: same file, name and gallery entry, and nothing deleted and re-created (on Huawei phones a deleted file
     * leaves a hidden Trash copy). A backup in [workDir] is kept until the new bytes are in, and written back if
     * anything goes wrong. Any other original (mkv, avi…) gets a new .mp4 beside it (never over another file), and is
     * then deleted. Returns the file written; throws IOException with the original untouched on failure.
     */
    private fun replaceOriginal(item: MediaItem, result: File, workDir: File): File {
        val original = File(item.dir, item.name)
        if (!original.isFile) throw IOException("the original is gone")
        if (!original.canWrite()) throw IOException("can't write to it: allow all files access")
        val modified = original.lastModified()
        val ext = item.name.substringAfterLast('.', "").lowercase()
        val written = if (ext in SAME_CONTAINER) {
            if (workDir.usableSpace < original.length() + (64L shl 20)) throw IOException("not enough free space to replace it safely")
            val backup = File(workDir, "backup-${System.nanoTime()}")
            try {
                original.copyTo(backup, overwrite = true)
                try {
                    copyInto(result, original)
                    if (original.length() != result.length()) throw IOException("size check failed")
                } catch (e: IOException) {
                    runCatching { copyInto(backup, original) }
                    throw IOException("couldn't write it (${e.message}); the original was put back")
                }
            } finally {
                backup.delete()
            }
            original
        } else {
            val stem = item.name.substringBeforeLast('.', item.name)
            var target = File(original.parentFile, "$stem.mp4")
            var n = 1
            while (target.exists()) target = File(original.parentFile, "$stem (${++n}).mp4")
            val part = File(original.parentFile, ".$stem.${System.nanoTime()}.part")
            try {
                copyInto(result, part)
                if (part.length() != result.length()) throw IOException("size check failed")
                if (!part.renameTo(target)) throw IOException("couldn't name it ${target.name}")
            } catch (e: IOException) {
                part.delete()
                throw IOException("couldn't write it (${e.message})")
            }
            if (!original.delete()) {
                target.delete()
                throw IOException("couldn't remove the original")
            }
            target
        }
        if (modified > 0) written.setLastModified(modified)
        val paths = listOf(written.absolutePath) + if (written != original) listOf(original.absolutePath) else emptyList()
        MediaScannerConnection.scanFile(ctx, paths.toTypedArray(), null, null)
        return written
    }

    private fun copyInto(from: File, to: File) {
        FileOutputStream(to).use { stream ->
            from.inputStream().use { it.copyTo(stream, 1 shl 20) }
            stream.fd.sync()
        }
    }

    private fun notificationText(o: CompressOptions, name: String) = if (o.label.isEmpty()) name else "${o.label} · $name"

    private val thumbGate = Semaphore(2)

    private companion object {
        /** Containers an MP4 can be written over in place, under the same name. */
        val SAME_CONTAINER = setOf("mp4", "m4v", "mov", "3gp", "3g2")
    }

    private suspend fun thumbnail(id: String, size: Int): String? = thumbGate.withPermit {
        withContext(Dispatchers.IO) {
            val item = MediaRegistry.item(id) ?: return@withContext null
            val dir = File(ctx.cacheDir, "thumbs").apply { mkdirs() }
            val file = File(dir, "${id.replace(':', '_')}_${item.dateModified}_$size.jpg")
            if (!file.exists()) {
                val bmp = runCatching { ctx.contentResolver.loadThumbnail(item.uri, Size(size, size), null) }.getOrNull()
                    ?: return@withContext null
                file.outputStream().use { bmp.compress(Bitmap.CompressFormat.JPEG, 80, it) }
                bmp.recycle()
            }
            Uri.fromFile(file).toString()
        }
    }
}
