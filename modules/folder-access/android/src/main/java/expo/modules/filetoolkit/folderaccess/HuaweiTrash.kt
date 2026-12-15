package expo.modules.filetoolkit.folderaccess

import java.io.File

/**
 * Trash names, and Huawei's Trash copies. Android's Trash renames a file to ".trashed-<expiry>-name" in its own
 * folder; Huawei (EMUI / HarmonyOS) keeps its own copy as "..trashed-<expiry>-name.hwbk", also in that folder.
 * HarmonyOS refuses to delete those copies (any app, even adb) but lets them be renamed, and once renamed they
 * delete like any file.
 */
object HuaweiTrash {
    /** ".trashed-…", ".pending-…" and Huawei's "..trashed-…" names; expiry in seconds. */
    val EXPIRING = Regex("""^\.\.?(pending|trashed)-(\d+)-.+""")

    private val TRASHED = Regex("""^\.\.?trashed-\d+-(.+)$""")

    /** What a Huawei copy is renamed to before it's deleted: a plain name, not one HarmonyOS might still guard. */
    const val TEMP_PREFIX = ".ftdelete-"

    /** Waits between delete attempts of a renamed copy: the delete can fail right after the rename. */
    private val DELETE_PAUSES_MS = longArrayOf(50, 150, 300)

    /** Huawei's Trash copy: "..trashed-<expiry>-name.hwbk". */
    fun isCopy(name: String) = name.endsWith(".hwbk") && EXPIRING.matches(name)

    /** Any Trash name, Android's or Huawei's. */
    fun isTrashName(name: String) = TRASHED.matches(name)

    /**
     * The name a Trash file had before: ".trashed-<expiry>-IMG_1.jpg" (Android) and "..trashed-<expiry>-IMG_1.jpg.hwbk"
     * (Huawei) were both IMG_1.jpg. Null when [name] isn't a Trash name.
     */
    fun originalName(name: String): String? {
        val base = TRASHED.matchEntire(name)?.groupValues?.get(1) ?: return null
        return base.removeSuffix(".hwbk").takeIf { it.isNotEmpty() && it != "." && it != ".." }
    }

    enum class Result {
        DELETED,
        /** Still there, under its own name. */
        KEPT,
        /** Renamed for deleting, then neither deleted nor given its name back. */
        STRANDED,
    }

    /**
     * Deletes one file or empty folder; a Huawei copy that won't go is renamed to a plain name first and deleted
     * then, tried a few times. If that still fails, the copy gets its own name back.
     */
    fun delete(file: File): Result {
        if (file.delete()) return Result.DELETED
        if (!file.isFile || !isCopy(file.name)) return Result.KEPT
        val dir = file.parentFile ?: return Result.KEPT
        val plain = File(dir, "$TEMP_PREFIX${System.nanoTime()}")
        if (!file.renameTo(plain)) return Result.KEPT
        for (pause in DELETE_PAUSES_MS) {
            if (plain.delete() || !plain.exists()) return Result.DELETED
            Thread.sleep(pause)
        }
        if (plain.delete() || !plain.exists()) return Result.DELETED
        return if (plain.renameTo(file)) Result.KEPT else Result.STRANDED
    }
}
