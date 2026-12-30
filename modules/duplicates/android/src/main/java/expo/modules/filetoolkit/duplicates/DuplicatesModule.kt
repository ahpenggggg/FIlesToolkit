package expo.modules.filetoolkit.duplicates

import android.content.Context
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.filetoolkit.medialibrary.FolderFilter
import expo.modules.filetoolkit.medialibrary.MediaRegistry
import expo.modules.filetoolkit.medialibrary.MediaScanner
import expo.modules.filetoolkit.medialibrary.launchFor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

class ScanOptions : Record {
    @Field val folderIds: List<String> = emptyList()
    @Field val includeSubfolders: Boolean = true
    @Field val threshold: Double = 0.8
    @Field val photos: Boolean = true
    @Field val videos: Boolean = true
    /** Compare items only with others in the same folder. */
    @Field val withinFolders: Boolean = false
}

/** Duplicates: fingerprints photos and videos and groups the ones that look alike. */
class DuplicatesModule : Module() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var work: Job? = null

    private val ctx: Context get() = appContext.reactContext ?: error("React context not available")

    override fun definition() = ModuleDefinition {
        Name("FTDuplicates")
        Events("onScanProgress")

        AsyncFunction("scanDuplicates") { opts: ScanOptions, promise: Promise ->
            work = scope.launchFor(promise) { scan(opts) }
        }

        Function("cancel") { work?.cancel() }

        OnDestroy { scope.cancel() }
    }

    private suspend fun scan(o: ScanOptions): List<Map<String, Any?>> {
        val filter = FolderFilter(o.folderIds.toSet(), o.includeSubfolders)
        // v4: Czkawka-style fingerprints (Mean hash for photos, sound for videos); older caches are rebuilt once.
        val cache = HashCache(File(ctx.filesDir, "hashes_v4.tsv"))
        val contents = HashCache(File(ctx.filesDir, "contents_v1.tsv"))
        progress("Reading media library…", 0, 0)
        try {
            val items = withContext(Dispatchers.IO) {
                File(ctx.filesDir, "hashes_v2.tsv").delete()
                File(ctx.filesDir, "hashes_v3.tsv").delete()
                cache.load()
                contents.load()
                MediaScanner.query(ctx, o.photos, o.videos, filter)
            }
            items.forEach(MediaRegistry::remember)
            val total = items.size
            val t0 = System.currentTimeMillis()
            val cached = items.count { cache.text(it) != null }
            val done = AtomicInteger(0)
            progress("Analyzing", 0, total)
            // Like Czkawka, use every core: photos are CPU-bound, videos mostly audio decoding (software codecs).
            val gate = Semaphore(Runtime.getRuntime().availableProcessors().coerceIn(4, 8))
            val entries = coroutineScope {
                items.map { item ->
                    async(Dispatchers.IO) {
                        gate.withPermit {
                            ensureActive()
                            val sig = cache.get(item) ?: Hasher.signature(ctx, item) { isActive }?.also { cache.put(item, it) }
                            val d = done.incrementAndGet()
                            if (d % 20 == 0 || d == total) progress("Analyzing", d, total)
                            sig?.let { item to it }
                        }
                    }
                }.awaitAll().filterNotNull()
            }
            if (o.photos && o.videos && o.folderIds.isEmpty()) {
                val keys = items.map(cache::key).toSet()
                cache.prune(keys)
                contents.prune(keys)
            }

            val t1 = System.currentTimeMillis()
            Log.i(TAG, "fingerprints: ${items.size} items (${items.count { it.isVideo }} videos, $cached cached), " +
                "${entries.size} hashed, ${entries.count { it.second.usable }} usable, ${entries.count { it.second.hasAudio }} with sound, ${t1 - t0} ms")
            progress("Finding exact copies", 0, 0)
            val exact = ExactCopies.find(ctx, items, contents, o.withinFolders) { d, t -> progress("Finding exact copies", d, t) }

            progress("Comparing", 0, entries.size)
            val t2 = System.currentTimeMillis()
            val onCompared = { d: Int, t: Int -> progress("Comparing", d, t) }
            val groups = if (o.withinFolders) {
                DuplicateFinder.findWithinFolders(entries, exact, o.threshold, onCompared)
            } else {
                DuplicateFinder.find(entries, exact, o.threshold, onCompared)
            }
            val t3 = System.currentTimeMillis()
            Log.i(TAG, "exact copies: ${exact.size} sets, ${t2 - t1} ms; comparing: ${groups.size} groups " +
                "(${groups.count { it.isVideo }} video), ${groups.sumOf { it.members.size }} items, ${t3 - t2} ms; total ${t3 - t0} ms")
            return groups.map { g ->
                mapOf(
                    "id" to g.id.toString(),
                    "members" to g.members.map { m ->
                        val rank = SortedNames.rank(m.item.name)
                        MediaRegistry.asset(m.item) + ("similarity" to m.similarity) + ("exact" to m.exact) +
                            ("sortedName" to (rank >= SortedNames.NAMED)) + ("renamed" to (rank >= SortedNames.PROTECTED))
                    },
                )
            }
        } finally {
            withContext(NonCancellable + Dispatchers.IO) {
                runCatching { cache.save() }
                runCatching { contents.save() }
            }
        }
    }

    private companion object { const val TAG = "FTDuplicates" }

    private var lastProgress = 0L

    private fun progress(stage: String, done: Int, total: Int) {
        val now = System.currentTimeMillis()
        if (done != total && now - lastProgress < 150) return
        lastProgress = now
        sendEvent("onScanProgress", mapOf("stage" to stage, "done" to done, "total" to total))
    }
}
