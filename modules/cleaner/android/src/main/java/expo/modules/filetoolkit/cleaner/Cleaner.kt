package expo.modules.filetoolkit.cleaner

import android.content.Context
import expo.modules.filetoolkit.folderaccess.Storage
import java.io.File

class Found(val file: File, val kind: Kind, val size: Long, val files: Int, val apk: ApkInfo? = null)

class CleanOutcome(val cleaned: List<String>, val failed: Int, val freed: Long)

/** [restored]: each Trash file's path and the path it has now, under its own name again. */
class RestoreOutcome(val restored: List<Pair<String, String>>, val failed: Int)

/** Finds what can be cleaned on every storage volume, and removes what was chosen after checking it again. */
class Cleaner(private val ctx: Context, private val check: () -> Unit) {

    private val now = System.currentTimeMillis()

    /** [onFolder] gets the number of folders read so far. */
    fun scan(kinds: Set<Kind>, onFolder: (Int) -> Unit): List<Found> {
        val found = ArrayList<Found>()
        var folders = 0

        /** Returns whether [dir] holds any file at any depth. */
        fun walk(dir: File, rel: String, inHidden: Boolean): Boolean {
            check()
            onFolder(++folders)
            // Unreadable: treated as holding files, so it's never taken for empty.
            val entries = dir.listFiles() ?: return true
            val mark = found.size
            var hasFiles = false
            for (f in entries) {
                if (Rules.isLink(f)) {
                    hasFiles = true
                    continue
                }
                val childRel = if (rel.isEmpty()) f.name else "$rel/${f.name}"
                if (f.isDirectory) {
                    if (Rules.isAppArea(childRel)) {
                        hasFiles = true
                        continue
                    }
                    if (Kind.COMPUTER_JUNK in kinds && Rules.isMacZipFolder(f, childRel, inHidden, now)) {
                        // Listed whole; it counts as holding files so its parent isn't taken for empty.
                        hasFiles = true
                        val (size, files) = measure(f)
                        found += Found(f, Kind.COMPUTER_JUNK, size, files)
                        continue
                    }
                    if (walk(f, childRel, inHidden || f.name.startsWith("."))) hasFiles = true
                } else {
                    hasFiles = true
                    val kind = Rules.fileKind(f, childRel, inHidden, now)
                    if (kind != null && kind in kinds) {
                        found += Found(f, kind, f.length(), 1, if (kind == Kind.APK) Rules.apkInfo(ctx, f) else null)
                    }
                }
            }
            if (!hasFiles && Kind.EMPTY_FOLDER in kinds && Rules.mayRemoveEmptyFolder(dir, rel, inHidden, now)) {
                // Only the topmost empty folder is listed: removing it removes the empty ones inside.
                while (found.size > mark) found.removeAt(found.size - 1)
                found += Found(dir, Kind.EMPTY_FOLDER, 0, 0)
            }
            return hasFiles
        }

        for ((root, _) in Storage.roots(ctx)) {
            walk(root, "", inHidden = false)
            // Android/data and Android/obb can't be read by any app since Android 11; Android/media can.
            if (Kind.ORPHAN_APP in kinds) {
                for (dir in File(root, "Android/media").listFiles().orEmpty()) {
                    check()
                    if (!dir.isDirectory || Rules.isLink(dir) || !Rules.isOrphanApp(ctx, "Android/media/${dir.name}")) continue
                    val (size, files) = measure(dir)
                    found += Found(dir, Kind.ORPHAN_APP, size, files)
                }
            }
        }
        return found
    }

    /** Total bytes and number of files inside [dir]. */
    private fun measure(dir: File): Pair<Long, Int> {
        var size = 0L
        var files = 0
        fun visit(d: File) {
            check()
            for (f in d.listFiles().orEmpty()) {
                if (Rules.isLink(f)) continue
                if (f.isDirectory) visit(f)
                else {
                    size += f.length()
                    files++
                }
            }
        }
        visit(dir)
        return size to files
    }

    /** Every file inside [dir] with its path below it, biggest first: what a folder holds, for checking it. */
    fun contents(dir: File, limit: Int): Pair<Int, List<Pair<String, Long>>> {
        val all = ArrayList<Pair<String, Long>>()
        fun visit(d: File, prefix: String) {
            check()
            for (f in d.listFiles().orEmpty()) {
                if (Rules.isLink(f)) continue
                if (f.isDirectory) visit(f, "$prefix${f.name}/") else all += "$prefix${f.name}" to f.length()
            }
        }
        visit(dir, "")
        return all.size to all.sortedByDescending { it.second }.take(limit)
    }

    /**
     * Removes each item that still qualifies as [Kind] says. Items that changed since the scan, or sit
     * outside every storage volume, are left alone and counted as failed.
     */
    fun clean(items: List<Pair<File, Kind>>, onItem: (Int) -> Unit): CleanOutcome {
        val roots = Storage.roots(ctx).map { it.first.path }
        val cleaned = ArrayList<String>()
        var failed = 0
        var freed = 0L
        // Huawei Trash backups that wouldn't go yet: HarmonyOS sometimes needs a moment after the first rename.
        val retry = ArrayList<File>()
        items.forEachIndexed { i, (file, kind) ->
            check()
            val root = roots.firstOrNull { file.path.startsWith("$it/") }
            if (root != null && !Rules.isLink(file) && stillQualifies(file, file.path.substring(root.length + 1), kind)) {
                stranded = false
                freed += remove(file)
                when {
                    stranded -> failed++
                    !file.exists() -> cleaned += file.path
                    Rules.isHuaweiTrash(file.name) -> retry += file
                    else -> failed++
                }
            } else {
                failed++
            }
            onItem(i + 1)
        }
        if (retry.isNotEmpty()) Thread.sleep(RETRY_PAUSE_MS)
        for (file in retry) {
            check()
            stranded = false
            freed += remove(file)
            if (file.exists() || stranded) failed++ else cleaned += file.path
        }
        return CleanOutcome(cleaned, failed, freed)
    }

    /**
     * Gives Trash files their own names back (".trashed-<expiry>-IMG_1.jpg" and Huawei's
     * "..trashed-<expiry>-IMG_1.jpg.hwbk" become IMG_1.jpg), which takes them out of Trash. A name that's
     * taken gets " (1)", " (2)" … before its extension. Files that changed since the scan are left alone.
     */
    fun restore(files: List<File>, onItem: (Int) -> Unit): RestoreOutcome {
        val roots = Storage.roots(ctx).map { it.first.path }
        val restored = ArrayList<Pair<String, String>>()
        var failed = 0
        files.forEachIndexed { i, file ->
            check()
            val original = Rules.originalName(file.name)
            val dir = file.parentFile
            val inStorage = roots.any { file.path.startsWith("$it/") }
            if (original == null || dir == null || !inStorage || Rules.isLink(file) || !file.isFile) {
                failed++
            } else {
                val target = freeName(dir, original)
                if (file.renameTo(target)) restored += file.path to target.path else failed++
            }
            onItem(i + 1)
        }
        return RestoreOutcome(restored, failed)
    }

    /** [name] in [dir], or "name (1).ext", "name (2).ext" … when it's taken. */
    private fun freeName(dir: File, name: String): File {
        var file = File(dir, name)
        if (!file.exists()) return file
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        val stem = name.substring(0, dot)
        val ext = name.substring(dot)
        var n = 1
        while (file.exists()) file = File(dir, "$stem (${n++})$ext")
        return file
    }

    private fun stillQualifies(file: File, rel: String, kind: Kind): Boolean {
        val inHidden = Rules.inHiddenFolder(rel)
        if (kind == Kind.COMPUTER_JUNK && file.isDirectory) return Rules.isMacZipFolder(file, rel, inHidden, now)
        return when (kind) {
            Kind.ORPHAN_APP -> file.isDirectory && Rules.isOrphanApp(ctx, rel)
            Kind.EMPTY_FOLDER -> file.isDirectory && Rules.mayRemoveEmptyFolder(file, rel, inHidden, now) && Rules.hasNoFiles(file)
            // Still Trash, or its 30 days ran out since the scan: either way it can go.
            Kind.TRASH -> file.isFile && !Rules.isAppArea(rel) &&
                Rules.fileKind(file, rel, inHidden, now).let { it == Kind.TRASH || it == Kind.EXPIRED_TRASH }
            else -> file.isFile && !Rules.isAppArea(rel) && Rules.fileKind(file, rel, inHidden, now) == kind
        }
    }

    /** Deletes [file] (a folder with everything inside); returns the bytes freed. */
    private fun remove(file: File): Long {
        var freed = 0L
        if (file.isDirectory && !Rules.isLink(file)) {
            for (f in file.listFiles().orEmpty()) {
                check()
                freed += remove(f)
            }
        }
        val size = if (file.isFile) file.length() else 0L
        if (delete(file)) freed += size
        return freed
    }

    /** Set when a renamed Huawei backup could be neither deleted nor given its name back. */
    private var stranded = false

    /**
     * Deletes one file or empty folder. HarmonyOS refuses to delete its Trash backups ("..trashed-…-name.jpg.hwbk")
     * but lets them be renamed, and once renamed they delete like any file. The new name is a plain one, not
     * another "..trashed-" name HarmonyOS might still guard, and the delete is tried a few times because it can
     * fail right after the rename. If it still fails, the file gets its own name back.
     */
    private fun delete(file: File): Boolean {
        if (file.delete()) return true
        if (!file.isFile || !Rules.isHuaweiTrash(file.name)) return false
        val dir = file.parentFile ?: return false
        val plain = File(dir, ".ftdelete-${System.nanoTime()}")
        if (!file.renameTo(plain)) return false
        for (pause in DELETE_PAUSES_MS) {
            if (plain.delete() || !plain.exists()) return true
            Thread.sleep(pause)
        }
        if (plain.delete() || !plain.exists()) return true
        if (!plain.renameTo(file)) stranded = true
        return false
    }

    private companion object {
        /** Waits between delete attempts of a renamed Huawei backup. */
        val DELETE_PAUSES_MS = longArrayOf(50, 150, 300)
        /** Wait before the second pass over Huawei backups that didn't go the first time. */
        const val RETRY_PAUSE_MS = 1000L
    }
}
