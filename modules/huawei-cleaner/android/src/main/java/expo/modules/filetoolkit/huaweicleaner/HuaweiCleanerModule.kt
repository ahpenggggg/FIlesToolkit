package expo.modules.filetoolkit.huaweicleaner

import android.content.Context
import android.media.MediaScannerConnection
import expo.modules.filetoolkit.folderaccess.HuaweiTrash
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
import java.nio.file.Files

/** Huawei cleaner: a file explorer for deleting, which also deletes the Trash copies HarmonyOS leaves behind. */
class HuaweiCleanerModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var work: Job? = null

    private val ctx: Context get() = appContext.reactContext ?: error("React context not available")

    override fun definition() = ModuleDefinition {
        Name("FTHuaweiCleaner")
        Events("onHuaweiProgress")

        /**
         * What's in a folder, folders first, in natural order; hidden items only when asked. Also the Huawei Trash
         * copies it holds, and their size, whether or not hidden items are shown.
         */
        AsyncFunction("list") { path: String, showHidden: Boolean, promise: Promise ->
            launchFor(promise) {
                val copies = ArrayList<String>()
                var copyBytes = 0L
                val shown = Storage.children(File(path)).filter { f ->
                    if (HuaweiTrash.isCopy(f.name) && f.isFile) {
                        copies += f.path
                        copyBytes += f.length()
                    }
                    showHidden || !f.name.startsWith(".")
                }
                val entries = shown
                    .sortedWith(compareBy<File> { !it.isDirectory }.thenBy(Storage.naturalOrder) { it.name })
                    .map { f ->
                        ensureActive()
                        val dir = f.isDirectory
                        mapOf(
                            "path" to f.path,
                            "name" to f.name,
                            "isDirectory" to dir,
                            "size" to (if (dir) 0.0 else f.length().toDouble()),
                            "modified" to f.lastModified().toDouble(),
                            "items" to (if (dir) f.list()?.count { showHidden || !it.startsWith(".") } ?: 0 else 0),
                            "copy" to (!dir && HuaweiTrash.isCopy(f.name)),
                            "link" to Files.isSymbolicLink(f.toPath()),
                        )
                    }
                mapOf("entries" to entries, "copies" to copies, "copyBytes" to copyBytes.toDouble())
            }
        }

        /** Deletes the chosen files and folders for good, and the Trash copies they leave. */
        AsyncFunction("erase") { paths: List<String>, promise: Promise ->
            work = launchFor(promise) {
                val roots = Storage.roots(ctx).map { it.first.path }
                val (allowed, refused) = paths.map(::File).partition { mayErase(it, roots) }
                progress("Deleting", 0, allowed.size.toLong())
                val outcome = Eraser { ensureActive() }.erase(allowed) { done ->
                    progress("Deleting", done.toLong(), allowed.size.toLong())
                }
                // Let the media library forget what was removed.
                if (outcome.removed.isNotEmpty()) MediaScannerConnection.scanFile(ctx, outcome.removed.toTypedArray(), null, null)
                mapOf(
                    "deleted" to outcome.deleted,
                    "failed" to outcome.failed + refused.size,
                    "freed" to outcome.freed.toDouble(),
                    "copies" to outcome.copies,
                    "copiesLeft" to outcome.copiesLeft,
                )
            }
        }

        /** Stops erase (its promise rejects with E_CANCELLED); what was already deleted stays deleted. */
        Function("cancel") { work?.cancel() }

        OnDestroy { scope.cancel() }
    }

    /** Inside a storage volume (never a volume itself), and outside its Android folder, which apps need. */
    private fun mayErase(file: File, roots: List<String>): Boolean {
        val path = file.toPath().normalize().toString()
        if (path != file.path) return false
        val root = roots.firstOrNull { path.startsWith("$it/") } ?: return false
        val rel = path.substring(root.length + 1)
        return rel.isNotEmpty() && rel != "Android" && !rel.startsWith("Android/")
    }

    private fun progress(stage: String, done: Long, total: Long) {
        sendEvent("onHuaweiProgress", mapOf("stage" to stage, "done" to done.toDouble(), "total" to total.toDouble()))
    }

    private fun launchFor(promise: Promise, block: suspend CoroutineScope.() -> Any?): Job = scope.launch {
        try {
            Storage.requireAccess()
            promise.resolve(block())
        } catch (e: CancellationException) {
            promise.reject("E_CANCELLED", "Cancelled", null)
        } catch (e: Throwable) {
            promise.reject("E_HUAWEI", e.message ?: e.javaClass.simpleName, e)
        }
    }
}
