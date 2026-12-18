package expo.modules.filetoolkit.storageanalyser

import android.content.Context
import android.os.StatFs
import expo.modules.filetoolkit.folderaccess.Storage
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import java.io.File

/**
 * Storage analyser: what fills a storage volume. One scan walks the whole volume; its folder sizes are kept here so
 * the tree can then be browsed without reading it again. Read only: cleaning is left to the cleaner tools.
 */
class StorageAnalyserModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var work: Job? = null
    /** The last finished scan. */
    @Volatile private var last: Analyser? = null

    private val ctx: Context get() = appContext.reactContext ?: error("React context not available")

    override fun definition() = ModuleDefinition {
        Name("FTStorageAnalyser")
        Events("onStorageProgress")

        /** The storage volumes (internal first) with their size and free space. */
        AsyncFunction("volumes") { promise: Promise ->
            launchFor(promise) {
                Storage.roots(ctx).map { (dir, name) ->
                    val fs = StatFs(dir.path)
                    mapOf("path" to dir.path, "name" to name, "total" to fs.totalBytes.toDouble(), "free" to fs.availableBytes.toDouble())
                }
            }
        }

        /** Walks the volume at [root]: totals by type, the biggest files and every folder's size (kept for children). */
        AsyncFunction("scan") { root: String, promise: Promise ->
            work = launchFor(promise) {
                Storage.requireAccess()
                last = null
                val a = Analyser { ensureActive() }
                a.scan(File(root), keep = 200) { files, bytes ->
                    sendEvent("onStorageProgress", mapOf("files" to files, "bytes" to bytes.toDouble()))
                }
                last = a
                mapOf(
                    "root" to root,
                    "files" to a.files,
                    "bytes" to a.bytes.toDouble(),
                    "categories" to Category.entries.map {
                        mapOf("key" to it.key, "bytes" to a.categoryBytes[it.ordinal].toDouble(), "files" to a.categoryFiles[it.ordinal])
                    },
                    "biggest" to a.biggest().map {
                        val f = File(it.path)
                        mapOf("path" to it.path, "name" to f.name, "folder" to (f.parent ?: ""), "size" to it.size.toDouble(), "modified" to it.modified.toDouble())
                    },
                    "unreadable" to a.unreadable.take(50),
                )
            }
        }

        /** What is directly in [path], biggest first, sizes from the last scan (folders) or the file itself. */
        AsyncFunction("children") { path: String, promise: Promise ->
            launchFor(promise) {
                val a = last ?: throw IllegalStateException("Scan the storage first.")
                val entries = File(path).listFiles().orEmpty().mapNotNull { f ->
                    when {
                        f.isDirectory -> {
                            val size = a.folderSize[f.path] ?: return@mapNotNull null // unreadable or new since the scan
                            mapOf("path" to f.path, "name" to f.name, "isDirectory" to true, "size" to size.toDouble(), "files" to (a.folderFiles[f.path] ?: 0))
                        }
                        f.isFile -> mapOf("path" to f.path, "name" to f.name, "isDirectory" to false, "size" to f.length().toDouble(), "files" to 1)
                        else -> null
                    }
                }.sortedByDescending { it["size"] as Double }
                mapOf("path" to path, "size" to (a.folderSize[path] ?: 0L).toDouble(), "entries" to entries.take(400), "more" to maxOf(0, entries.size - 400))
            }
        }

        /** Stops a scan (its promise rejects with E_CANCELLED). */
        Function("cancel") { work?.cancel() }

        OnDestroy { scope.cancel() }
    }

    private fun launchFor(promise: Promise, block: suspend CoroutineScope.() -> Any?): Job = scope.launch {
        try {
            promise.resolve(block())
        } catch (e: CancellationException) {
            promise.reject("E_CANCELLED", "Cancelled", null)
        } catch (e: Throwable) {
            promise.reject("E_STORAGE", e.message ?: e.javaClass.simpleName, e)
        }
    }
}
