package expo.modules.filetoolkit.imagecompress

import android.content.Context
import android.media.MediaScannerConnection
import expo.modules.filetoolkit.medialibrary.FolderFilter
import expo.modules.filetoolkit.medialibrary.MediaRegistry
import expo.modules.filetoolkit.medialibrary.MediaScanner
import expo.modules.filetoolkit.medialibrary.launchFor
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

class ListImagesOptions : Record {
    @Field val folderIds: List<String> = emptyList()
    @Field val includeSubfolders: Boolean = true
    @Field val minSize: Double = 0.0
    @Field val png: Boolean = true
    @Field val jpeg: Boolean = true
}

class OptimizeOptions : Record {
    @Field val ids: List<String> = emptyList()
    /** oxipng's preset for PNGs: 2 (oxipng's default) or more for a slower, more thorough search. */
    @Field val level: Int = 2
    /** JPEGs whose long edge is over this are downscaled to it and saved again at [quality]; 0 = never. */
    @Field val maxEdge: Int = 0
    @Field val quality: Int = 92
    /** Keep only the date and what affects how the picture shows. */
    @Field val stripMetadata: Boolean = false
    /** Keep HDR gain maps (iPhone, Ultra HDR). */
    @Field val keepHdr: Boolean = true
    /** Write the results as new files in this folder, leaving the originals alone; null = replace the originals. */
    @Field val copyTo: String? = null
}

/**
 * Compress images: lists PNG and JPEG files and shrinks them, in place or as copies in another folder (same name
 * and date): losslessly (same pixels, same metadata), or, when asked, JPEGs over a size are downscaled, metadata is
 * stripped and HDR gain maps dropped. Writing the files needs all files access.
 */
class ImageCompressModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var work: Job? = null

    private val ctx: Context get() = appContext.reactContext ?: error("React context not available")

    override fun definition() = ModuleDefinition {
        Name("FTImageCompress")
        Events("onImageResult")

        AsyncFunction("listImages") { opts: ListImagesOptions, promise: Promise ->
            scope.launchFor(promise) { listImages(opts) }
        }

        /** Optimises the images one result event at a time; resolves when all are done. Cancel stops between files. */
        AsyncFunction("optimize") { opts: OptimizeOptions, promise: Promise ->
            work = scope.launchFor(promise) { optimizeAll(opts) }
        }

        Function("cancel") { work?.cancel() }

        OnDestroy { scope.cancel() }
    }

    private suspend fun listImages(o: ListImagesOptions): List<Map<String, Any?>> {
        val items = withContext(Dispatchers.IO) {
            MediaScanner.query(ctx, photos = true, videos = false, filter = FolderFilter(o.folderIds.toSet(), o.includeSubfolders))
                .filter { it.size >= o.minSize && Optimizer.claimedFormat(it.name, it.mime) != null }
                .mapNotNull { item ->
                    // The real format, from the file's first bytes: names and MIME types can be wrong.
                    val format = Optimizer.sniff(File(item.dir, item.name)) ?: return@mapNotNull null
                    val wanted = if (format == Optimizer.Format.PNG) o.png else o.jpeg
                    if (wanted) item to format else null
                }
        }.sortedByDescending { it.first.size }
        return items.map { (item, format) ->
            MediaRegistry.remember(item)
            MediaRegistry.asset(item) + mapOf("format" to format.name.lowercase())
        }
    }

    private suspend fun optimizeAll(o: OptimizeOptions): Map<String, Any?> {
        val root = File(ctx.cacheDir, "image-compress").apply { deleteRecursively(); mkdirs() }
        val slot = AtomicInteger()
        val settings = Optimizer.Settings(o.level, o.maxEdge, o.quality, o.stripMetadata, o.keepHdr)
        // Asked-for changes (metadata, HDR) and copies are worth any saving; rewriting an original losslessly must be
        // worth it.
        val anySaving = o.stripMetadata || !o.keepHdr || o.copyTo != null
        val copyDir = o.copyTo?.let { File(it) }
        if (copyDir != null && !(copyDir.isDirectory || copyDir.mkdirs()) || copyDir?.canWrite() == false) {
            throw IOException("Can't write to ${o.copyTo}")
        }
        // PNGs use every core already (oxipng is multi-threaded); JPEGs are single-threaded, so a few run at once.
        val gate = Semaphore(maxOf(1, minOf(4, Runtime.getRuntime().availableProcessors() / 2)))
        try {
            coroutineScope {
                o.ids.map { id ->
                    async(Dispatchers.IO) {
                        gate.withPermit {
                            ensureActive()
                            val dir = File(root, slot.incrementAndGet().toString()).apply { mkdirs() }
                            val result = try {
                                optimizeOne(id, settings, anySaving, copyDir, dir)
                            } finally {
                                dir.deleteRecursively()
                            }
                            sendEvent("onImageResult", result + ("id" to id))
                        }
                    }
                }.awaitAll()
            }
        } finally {
            root.deleteRecursively()
        }
        return mapOf("count" to o.ids.size)
    }

    private fun optimizeOne(id: String, settings: Optimizer.Settings, anySaving: Boolean, copyDir: File?, dir: File): Map<String, Any?> {
        val item = MediaRegistry.item(id) ?: return failed("Not found — rescan")
        val file = File(item.dir, item.name)
        if (!file.isFile) return failed("The file is gone — rescan")
        val format = Optimizer.sniff(file) ?: return skipped("Not a PNG or JPEG inside")
        if (copyDir == null && !file.canWrite()) return failed("Can't write to it: allow all files access")
        val before = file.length()
        val out = File(dir, "out")
        val resized = try {
            Optimizer.optimize(format, file, out, settings)
        } catch (e: IOException) {
            return failed(e.message ?: "Couldn't optimise it")
        }
        val after = out.length()
        val saved = before - after
        if (after == 0L) return failed("The optimiser wrote nothing")
        val enough = if (resized != null || anySaving) saved > 0 else saved >= minSavingFor(before)
        if (!enough) {
            return skipped(if (saved <= 0) "Already as small as it gets" else "Only ${kb(saved)} smaller, not worth rewriting")
        }
        // The file may have changed while it was being read.
        if (file.length() != before) return skipped("The file changed meanwhile")
        val written = try {
            if (copyDir != null) saveCopy(file, out, copyDir) else file.also { replace(it, out, File(dir, "backup")) }
        } catch (e: IOException) {
            return failed(e.message ?: "Couldn't write the file")
        }
        MediaScannerConnection.scanFile(ctx, arrayOf(written.absolutePath), arrayOf(format.mime), null)
        return mapOf("status" to "optimized", "newSize" to after.toDouble(), "path" to if (copyDir != null) written.absolutePath else null) +
            (resized?.let { mapOf("width" to it.width, "height" to it.height) } ?: emptyMap())
    }

    /**
     * Writes [result] over [file] in place, keeping its date. Not deleted and re-created: on Huawei phones a deleted
     * file leaves a hidden Trash copy behind. A backup is kept until the new bytes are in, and written back if
     * anything goes wrong.
     */
    private fun replace(file: File, result: File, backup: File) {
        val modified = file.lastModified()
        file.copyTo(backup, overwrite = true)
        try {
            FileOutputStream(file).use { stream ->
                result.inputStream().use { it.copyTo(stream) }
                stream.fd.sync()
            }
            if (file.length() != result.length()) throw IOException("Size check failed")
        } catch (e: IOException) {
            runCatching {
                FileOutputStream(file).use { stream ->
                    backup.inputStream().use { it.copyTo(stream) }
                    stream.fd.sync()
                }
            }
            throw IOException("Couldn't write the file (${e.message}); the original was put back")
        }
        if (modified > 0) file.setLastModified(modified)
    }

    /**
     * Writes [result] into [folder] under [original]'s name (with " (2)", " (3)"… when taken: nothing there is
     * overwritten) and its date. Written under a temporary name first, so a half-written file never shows.
     */
    private fun saveCopy(original: File, result: File, folder: File): File {
        val dot = original.name.lastIndexOf('.').takeIf { it > 0 } ?: original.name.length
        val (stem, ext) = original.name.substring(0, dot) to original.name.substring(dot)
        val part = File(folder, ".${original.name}.${System.nanoTime()}.part")
        try {
            FileOutputStream(part).use { stream ->
                result.inputStream().use { it.copyTo(stream) }
                stream.fd.sync()
            }
            if (part.length() != result.length()) throw IOException("Size check failed")
            if (original.lastModified() > 0) part.setLastModified(original.lastModified())
            synchronized(this) {
                var n = 1
                var target = File(folder, original.name)
                while (target.exists()) target = File(folder, "$stem (${++n})$ext")
                if (!part.renameTo(target)) throw IOException("Couldn't name the copy ${target.name}")
                return target
            }
        } catch (e: IOException) {
            part.delete()
            throw IOException("Couldn't write the copy (${e.message})")
        }
    }

    private fun failed(reason: String) = mapOf("status" to "failed", "reason" to reason)

    private fun skipped(reason: String) = mapOf("status" to "skipped", "reason" to reason)

    private fun kb(bytes: Long) = if (bytes >= 1 shl 20) "%.1f MB".format(bytes / 1048576.0) else "${(bytes + 1023) / 1024} KB"

    private companion object {
        /** Rewriting a file for less than 1% (or 2 KB) isn't worth it. */
        fun minSavingFor(size: Long): Long = maxOf(2048L, size / 100)
    }
}
