package expo.modules.filetoolkit.huaweicleaner

import expo.modules.filetoolkit.folderaccess.HuaweiTrash
import java.io.File
import java.nio.file.Files

/**
 * [deleted]: the chosen items that are gone. [removed]: every file deleted, Trash copies included (for the media
 * library). [copies]: Huawei Trash copies deleted. [copiesLeft]: copies that wouldn't go.
 */
class EraseOutcome(val deleted: List<String>, val failed: Int, val freed: Long, val copies: Int, val copiesLeft: Int, val removed: List<String>)

/**
 * Deletes files and folders for good, and with them the Trash copies HarmonyOS leaves behind. On a Huawei phone,
 * deleting IMG_1.jpg can leave "..trashed-<expiry>-IMG_1.jpg.hwbk" in the same folder, which keeps the space taken
 * and which HarmonyOS won't let be deleted as it is (see HuaweiTrash). So after each folder's chosen files go, the
 * folder is read again and every new Trash copy of a deleted name is deleted too; once more after a short wait at
 * the end, in case one shows up late. A folder is emptied completely, copies and all, before it's removed.
 */
class Eraser(private val check: () -> Unit) {

    /** A folder that lost files: the Trash names it held before, and the names deleted from it. */
    private class Touched(val before: Set<String>) {
        val names = HashSet<String>()
    }

    private val touched = LinkedHashMap<File, Touched>()
    private val removed = ArrayList<String>()
    private var freed = 0L
    private var copies = 0
    /** Copies of deleted files still there at the end (in folders that were kept). */
    private var copiesLeft = 0

    fun erase(targets: List<File>, onItem: (Int) -> Unit): EraseOutcome {
        val deleted = ArrayList<String>()
        var failed = 0
        var done = 0
        // Folder by folder, so each folder is read again once for its copies rather than once per file.
        for ((dir, items) in targets.groupBy { it.parentFile }) {
            for (target in items) {
                check()
                if (eraseOne(dir, target)) deleted += target.path else failed++
                onItem(++done)
            }
            if (dir != null) touched[dir]?.let { sweep(dir, it) }
        }
        if (touched.isNotEmpty()) {
            Thread.sleep(LATE_COPY_WAIT_MS)
            for ((dir, t) in touched) {
                check()
                sweep(dir, t)
                copiesLeft += copiesOf(dir, t).size
            }
        }
        return EraseOutcome(deleted, failed, freed, copies, copiesLeft, removed)
    }

    private fun eraseOne(dir: File?, target: File): Boolean {
        if (!target.exists() && !isLink(target)) return false
        if (target.isDirectory && !isLink(target)) {
            removeTree(target)
            return !target.exists()
        }
        if (dir != null) {
            touched.getOrPut(dir) { Touched(trashNames(dir)) }.names += target.name
        }
        deleteFile(target, counted = true)
        return !target.exists() && !isLink(target)
    }

    /** Deletes one file (or link); [counted]: its bytes count as freed (not for copies of files already counted). */
    private fun deleteFile(file: File, counted: Boolean): Boolean {
        val size = if (isLink(file)) 0L else file.length()
        val copy = HuaweiTrash.isCopy(file.name)
        return when (HuaweiTrash.delete(file)) {
            HuaweiTrash.Result.DELETED -> {
                if (counted) freed += size
                if (copy) copies++
                removed += file.path
                true
            }
            else -> false
        }
    }

    /**
     * Empties [dir] and removes it. Deleting its files can make HarmonyOS leave copies in it, which keep it from
     * going: those are deleted too, for a few rounds. Copies that were there before count as freed space; the
     * ones made while emptying it don't (they hold the same bytes as the files already counted).
     */
    private fun removeTree(dir: File) {
        for (f in dir.listFiles().orEmpty()) {
            check()
            if (f.isDirectory && !isLink(f)) removeTree(f) else deleteFile(f, counted = true)
        }
        for (pause in TREE_PAUSES_MS) {
            if (dir.delete()) return
            val left = dir.listFiles() ?: return
            for (f in left) {
                check()
                if (f.isDirectory && !isLink(f)) removeTree(f) else deleteFile(f, counted = false)
            }
            Thread.sleep(pause)
        }
        dir.delete()
    }

    /** Deletes the Trash copies of names deleted from [dir] that weren't there before. */
    private fun sweep(dir: File, t: Touched) {
        for (f in copiesOf(dir, t)) {
            check()
            deleteFile(f, counted = false)
        }
    }

    /** Trash copies in [dir] of the names deleted from it, that weren't there before. */
    private fun copiesOf(dir: File, t: Touched): List<File> = dir.listFiles().orEmpty().filter { f ->
        val original = HuaweiTrash.originalName(f.name)
        original != null && f.name !in t.before && !f.isDirectory && !isLink(f) &&
            // A copy deleted by renaming can itself leave a copy of the temporary name.
            (original in t.names || original.startsWith(HuaweiTrash.TEMP_PREFIX))
    }

    private fun trashNames(dir: File): Set<String> =
        dir.list()?.filterTo(HashSet()) { HuaweiTrash.isTrashName(it) } ?: emptySet()

    private fun isLink(f: File) = Files.isSymbolicLink(f.toPath())

    private companion object {
        /** Wait before looking once more for copies that show up a moment after the delete. */
        const val LATE_COPY_WAIT_MS = 600L
        /** Waits between rounds of emptying a folder that copies keep appearing in. */
        val TREE_PAUSES_MS = longArrayOf(0, 150, 400, 800)
    }
}
