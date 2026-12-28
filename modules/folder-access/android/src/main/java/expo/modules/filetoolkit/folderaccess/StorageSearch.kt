package expo.modules.filetoolkit.folderaccess

import android.content.Context
import kotlinx.coroutines.asCoroutineDispatcher
import java.io.File
import java.lang.ref.SoftReference
import java.util.concurrent.Executors

/**
 * Finds folders (and files) by name anywhere in storage, for the picker's search box. The names are read once
 * per opened picker and kept in memory, so each further letter typed is answered without touching the disk.
 */
object StorageSearch {
    /** Its own worker: reading every name can take a while, and folders must still open meanwhile. */
    val worker = Executors.newSingleThreadExecutor().asCoroutineDispatcher()

    /** What an index covers; a search that needs something else reads the names again. */
    data class Scope(val files: Boolean, val filePattern: String, val skip: List<String>)

    class Entry(val name: String, private val parent: Entry?, val isDirectory: Boolean) {
        /** Whether anything the picker can show is inside. */
        var hasEntries = false

        /** A volume's [name] is its whole path. */
        val path: String get() = if (parent == null) name else "${parent.path}/$name"
        val depth: Int get() = if (parent == null) 0 else parent.depth + 1
    }

    class Found(val entries: List<Entry>, val total: Int)

    /** Softly held: a long list of names must never cost the app its memory. Only used on [worker]. */
    private var index = SoftReference<Pair<Scope, List<Entry>>>(null)

    /**
     * The best [limit] visible entries whose name contains [query], ignoring case: exact names first, then names that
     * start with it; folders before files, then those nearest the top. [fresh] reads storage again.
     */
    fun find(ctx: Context, query: String, scope: Scope, limit: Int, fresh: Boolean): Found {
        val kept = index.get()?.takeIf { !fresh && it.first == scope }
        val entries = kept?.second ?: read(ctx, scope).also { index = SoftReference(scope to it) }
        val matches = entries.filter { it.name.contains(query, ignoreCase = true) }
        val best = matches.sortedWith(
            compareBy<Entry> {
                when {
                    it.name.equals(query, ignoreCase = true) -> 0
                    it.name.startsWith(query, ignoreCase = true) -> 1
                    else -> 2
                }
            }.thenBy { !it.isDirectory }.thenBy { it.depth }.thenBy(Storage.naturalOrder) { it.name },
        )
        return Found(best.take(limit), matches.size)
    }

    private fun read(ctx: Context, scope: Scope): List<Entry> {
        val pattern = scope.filePattern.takeIf { it.isNotEmpty() }?.let { Regex(it, RegexOption.IGNORE_CASE) }
        val skip = scope.skip.toSet()
        val out = ArrayList<Entry>()
        val pending = ArrayDeque<Pair<File, Entry>>()
        Storage.roots(ctx).forEach { (dir, _) -> pending += dir to Entry(dir.path, null, true) }
        while (pending.isNotEmpty()) {
            val (dir, entry) = pending.removeLast()
            // Folders that can't be read (other apps' data) have nothing to offer.
            for (file in dir.listFiles().orEmpty()) {
                val name = file.name
                if (name.startsWith(".")) continue
                val isDirectory = file.isDirectory
                if (!isDirectory && !scope.files) continue
                entry.hasEntries = true
                if (isDirectory && file.path in skip) continue
                if (!isDirectory && pattern != null && !pattern.containsMatchIn(name)) continue
                val child = Entry(name, entry, isDirectory)
                out += child
                if (isDirectory) pending += file to child
            }
        }
        return out
    }
}
