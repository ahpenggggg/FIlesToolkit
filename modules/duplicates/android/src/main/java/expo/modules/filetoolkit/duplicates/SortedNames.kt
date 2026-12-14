package expo.modules.filetoolkit.duplicates

/**
 * Tells file names a person gave ("bali_001.jpg", "Sunset.png") from ones a camera or app gave
 * ("IMG_1234.jpg", "PXL_2024….jpg", "WhatsApp Image ….jpeg", "Screenshot_….png", "20240101_120000.jpg").
 * Names the File Renamer wrote ("Bali_00001.jpg", even "Photo_00001.jpg") rank above everything.
 * Keep in step with SortedNames in ios/Fingerprint.swift.
 */
object SortedNames {
    /** 3 = a name the File Renamer wrote, 2 = another name a person gave. */
    const val RENAMED = 3
    const val NAMED = 2

    private val auto = Regex(
        "^(?:(?:img|vid|pxl|dsc[nf]?|dcim|mvimg|pano|burst|photo|image|video|mov|gopr|gp|dji|sam|wp|p|cimg|imag" +
            "|screenshot|screen ?recording|screenrecorder|record|snapchat|fb_img|received|signal|whatsapp|telegram" +
            "|messenger|tiktok|picsart|camera|cam|capture|clip|download|temp|tmp|fullsizerender|edited|lv|trim)" +
            "(?:[ _\\-.(]|\\d|$)|[\\d _\\-.:()]+$|[0-9a-f\\-]{16,}$)",
        RegexOption.IGNORE_CASE,
    )
    private val copySuffix = Regex("(?:\\s*\\(\\d+\\)|[ _-]copy(?:[ _-]?\\d+)?)$", RegexOption.IGNORE_CASE)

    /**
     * The File Renamer's Base_00001 (zero-padded to 5 digits, 6 past 99999). Longer runs are timestamps
     * (FB_IMG_1700000000000), and a base holding a date (VID_20240101_123456) or a bare camera code is a camera's.
     */
    private val renamerName = Regex("^(.*\\p{L}.*)_\\d{5,6}$")
    private val dateRun = Regex("\\d{6}")
    private val cameraCodes = setOf("img", "vid", "dsc", "dscn", "dscf", "pxl", "mvimg", "cimg", "imag", "gopr", "dji")

    /** 3 = a File Renamer name, 2 = a name a person gave, 1 = such a name with a copy suffix ("bali_001 (1)"), 0 = a camera or app name. */
    fun rank(fileName: String): Int {
        val base = fileName.substringBeforeLast('.')
        val renamed = renamerName.matchEntire(base)?.groupValues?.get(1)
        if (renamed != null && !dateRun.containsMatchIn(renamed) && renamed.lowercase() !in cameraCodes) return RENAMED
        if (base.none { it.isLetter() } || auto.containsMatchIn(base)) return 0
        return if (copySuffix.containsMatchIn(base)) 1 else NAMED
    }
}
