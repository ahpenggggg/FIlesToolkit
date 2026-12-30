package expo.modules.filetoolkit.duplicates

import android.content.Context
import expo.modules.filetoolkit.medialibrary.MediaItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger

/**
 * Byte-identical files: the same size, then the same SHA-256 of the whole file. Only files that share their
 * size with another are read, and digests are cached in [cache], so rescans read only new or changed files.
 * Works for items with no usable look-alike fingerprint too (near-blank pictures, frames that won't decode).
 */
object ExactCopies {

    /** Sets of identical items (each set ≥ 2). [withinFolders]: only copies in the same folder count. */
    suspend fun find(
        ctx: Context,
        items: List<MediaItem>,
        cache: HashCache,
        withinFolders: Boolean,
        onProgress: (done: Int, total: Int) -> Unit,
    ): List<List<MediaItem>> = coroutineScope {
        fun place(item: MediaItem) = if (withinFolders) item.dir else ""
        val candidates = items.filter { it.size > 0 }.groupBy { place(it) to it.size }.values.filter { it.size > 1 }.flatten()
        val total = candidates.size
        if (total == 0) return@coroutineScope emptyList()
        val done = AtomicInteger(0)
        val gate = Semaphore(4)
        onProgress(0, total)
        val digests = candidates.map { item ->
            async(Dispatchers.IO) {
                gate.withPermit {
                    val digest = cache.text(item) ?: digest(ctx, item)?.also { cache.putText(item, it) }
                    onProgress(done.incrementAndGet(), total)
                    digest?.let { item to it }
                }
            }
        }.awaitAll().filterNotNull()
        digests.groupBy({ (item, digest) -> Triple(place(item), item.size, digest) }, { it.first }).values.filter { it.size > 1 }
    }

    private suspend fun digest(ctx: Context, item: MediaItem): String? {
        val md = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(1 shl 16)
        val ok = runCatching {
            ctx.contentResolver.openInputStream(item.uri)?.use { input ->
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val n = input.read(buffer)
                    if (n < 0) break
                    md.update(buffer, 0, n)
                }
                true
            } ?: false
        }
        // A cancelled scan must stop, not be cached as unreadable.
        currentCoroutineContext().ensureActive()
        if (ok.getOrNull() != true) return null
        return md.digest().joinToString("") { "%02x".format(it) }
    }
}
