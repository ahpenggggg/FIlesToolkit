package expo.modules.filetoolkit.imagecompress

import java.io.File

/**
 * The lossless optimisers in libftimage.so (rust/src/lib.rs). Both check their own result: a PNG is decoded again
 * and compared pixel by pixel, a JPEG's DCT coefficients are compared one by one. A failed check, like any other
 * error, throws an IOException and writes nothing usable.
 */
object Optimizer {
    init {
        System.loadLibrary("ftimage")
    }

    enum class Format(val mime: String) { PNG("image/png"), JPEG("image/jpeg") }

    /** What the name or MIME type says: cheap, for choosing what to look at. */
    fun claimedFormat(name: String, mime: String): Format? = when {
        mime == "image/png" || name.endsWith(".png", ignoreCase = true) -> Format.PNG
        mime == "image/jpeg" || Regex("""\.(jpe?g|jfif)$""", RegexOption.IGNORE_CASE).containsMatchIn(name) -> Format.JPEG
        else -> null
    }

    /** What the file really is, from its first bytes (a PNG saved as ".JPG" is still a PNG), or null. */
    fun sniff(file: File): Format? {
        val head = ByteArray(8)
        val n = runCatching { file.inputStream().use { it.read(head) } }.getOrDefault(-1)
        return when {
            n >= 8 && head.contentEquals(PNG_SIGNATURE) -> Format.PNG
            n >= 3 && head[0] == 0xFF.toByte() && head[1] == 0xD8.toByte() && head[2] == 0xFF.toByte() -> Format.JPEG
            else -> null
        }
    }

    private val PNG_SIGNATURE = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)

    /** Optimises [input] into [output]. [level]: oxipng's preset (PNG only). */
    fun optimize(format: Format, input: File, output: File, level: Int) {
        output.delete()
        when (format) {
            Format.PNG -> nativePng(input.absolutePath, output.absolutePath, level, PNG_TIMEOUT_SECONDS)
            Format.JPEG -> nativeJpeg(input.absolutePath, output.absolutePath)
        }
    }

    /** oxipng stops trying more ways after this and keeps the best so far. */
    private const val PNG_TIMEOUT_SECONDS = 120

    @JvmStatic private external fun nativePng(input: String, output: String, level: Int, timeoutSeconds: Int): Int

    @JvmStatic private external fun nativeJpeg(input: String, output: String): Int
}
