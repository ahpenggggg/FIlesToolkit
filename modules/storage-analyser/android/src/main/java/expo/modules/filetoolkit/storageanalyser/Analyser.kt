package expo.modules.filetoolkit.storageanalyser

import java.io.File
import java.io.IOException
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes
import java.util.PriorityQueue

/** What kind of file, by extension. Keep in step with Category in engine.ts. */
enum class Category(val key: String, val extensions: Set<String>) {
    VIDEOS("videos", setOf("mp4", "mkv", "mov", "avi", "3gp", "3g2", "webm", "m4v", "ts", "m2ts", "flv", "wmv", "mpg", "mpeg", "vob")),
    PHOTOS("photos", setOf("jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "dng", "raw", "tif", "tiff", "avif", "jfif")),
    AUDIO("audio", setOf("mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "amr", "wma", "mid", "midi", "ape")),
    DOCUMENTS("documents", setOf("pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "rtf", "odt", "ods", "odp", "csv", "epub", "md", "pages", "numbers", "key")),
    ARCHIVES("archives", setOf("zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "z01", "z02", "001", "iso")),
    APPS("apps", setOf("apk", "apks", "xapk", "apkm", "obb")),
    OTHER("other", emptySet());

    companion object {
        private val byExtension = entries.flatMap { c -> c.extensions.map { it to c } }.toMap()
        fun of(name: String): Category {
            val dot = name.lastIndexOf('.')
            return if (dot < 0) OTHER else byExtension[name.substring(dot + 1).lowercase()] ?: OTHER
        }
    }
}

class Found(val path: String, val size: Long, val modified: Long)

/**
 * One pass over a folder tree: every folder's total size and file count (kept, for browsing the tree afterwards),
 * totals by category, and the biggest files. Links aren't followed; folders that can't be read (Android/data and
 * Android/obb on Android 11+) are skipped and counted as unreadable.
 */
class Analyser(private val check: () -> Unit) {
    val folderSize = HashMap<String, Long>()
    val folderFiles = HashMap<String, Int>()
    val categoryBytes = LongArray(Category.entries.size)
    val categoryFiles = IntArray(Category.entries.size)
    var files = 0
        private set
    var bytes = 0L
        private set
    val unreadable = ArrayList<String>()
    private val biggest = PriorityQueue<Found>(compareBy { it.size })

    fun scan(root: File, keep: Int, onProgress: (files: Int, bytes: Long) -> Unit) {
        val sizes = ArrayDeque<LongArray>() // [bytes, files] of each open folder
        var last = 0L
        Files.walkFileTree(root.toPath(), object : SimpleFileVisitor<Path>() {
            override fun preVisitDirectory(dir: Path, attrs: BasicFileAttributes): FileVisitResult {
                check()
                sizes.addLast(LongArray(2))
                return FileVisitResult.CONTINUE
            }

            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                if (!attrs.isRegularFile) return FileVisitResult.CONTINUE
                val size = attrs.size()
                val name = file.fileName.toString()
                val top = sizes.last()
                top[0] += size
                top[1] += 1
                val c = Category.of(name).ordinal
                categoryBytes[c] += size
                categoryFiles[c] += 1
                files++
                bytes += size
                if (biggest.size < keep || size > biggest.peek()!!.size) {
                    biggest.add(Found(file.toString(), size, attrs.lastModifiedTime().toMillis()))
                    if (biggest.size > keep) biggest.poll()
                }
                if (files % 500 == 0) {
                    check()
                    val now = System.currentTimeMillis()
                    if (now - last >= 200) {
                        last = now
                        onProgress(files, bytes)
                    }
                }
                return FileVisitResult.CONTINUE
            }

            override fun visitFileFailed(file: Path, exc: IOException): FileVisitResult {
                unreadable.add(file.toString())
                return FileVisitResult.CONTINUE
            }

            override fun postVisitDirectory(dir: Path, exc: IOException?): FileVisitResult {
                val mine = sizes.removeLast()
                folderSize[dir.toString()] = mine[0]
                folderFiles[dir.toString()] = mine[1].toInt()
                sizes.lastOrNull()?.let {
                    it[0] += mine[0]
                    it[1] += mine[1]
                }
                return FileVisitResult.CONTINUE
            }
        })
        onProgress(files, bytes)
    }

    /** The biggest files, biggest first. */
    fun biggest(): List<Found> = biggest.sortedByDescending { it.size }
}
