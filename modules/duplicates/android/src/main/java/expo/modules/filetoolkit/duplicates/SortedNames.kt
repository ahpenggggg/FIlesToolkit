package expo.modules.filetoolkit.duplicates

/**
 * Tells file names a person gave ("bali_001.jpg", "Sunset.png") from ones a camera or app gave
 * ("IMG_1234.jpg", "PXL_2024….jpg", "WhatsApp Image ….jpeg", "Screenshot_….png", "20240101_120000.jpg").
 * Numbered names ("bali_001.jpg", and the File Renamer's "Bali_00001.jpg", even "Photo_00001.jpg") rank above everything.
 * Keep in step with SortedNames in ios/Fingerprint.swift.
 */
object SortedNames {
    /** 3 = a numbered name ({name}_{num}), 2 = another name a person gave. */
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
     * Exactly {name}_{num}, as the File Renamer writes: a name of letters only (no spaces, symbols or more
     * underscores, so IMG_FB_123 and my_bali_001 don't count), one underscore, up to 6 digits (Bali_00001, bali_001).
     * Longer runs are timestamps. 5–6 digits only rule out camera codes (so the renamer's Photo_00001 counts);
     * a shorter number also rules out camera and app words (IMG_1234, SAM_0001, Screenshot_123 don't count).
     */
    private val numberedName = Regex("^(\\p{L}+)_(\\d{1,6})$")
    private val cameraCodes = setOf("img", "vid", "dsc", "dscn", "dscf", "pxl", "mvimg", "cimg", "imag", "gopr", "dji")

    /** 3 = a numbered name, 2 = another name a person gave, 1 = such a name with a copy suffix ("bali (1)"), 0 = a camera or app name. */
    fun rank(fileName: String): Int {
        val base = fileName.substringBeforeLast('.')
        numberedName.matchEntire(base)?.let { m ->
            val (name, number) = m.destructured
            val ownName = if (number.length >= 5) name.lowercase() !in cameraCodes else !auto.containsMatchIn(name)
            if (ownName) return RENAMED
        }
        if (base.none { it.isLetter() } || auto.containsMatchIn(base)) return 0
        return if (copySuffix.containsMatchIn(base)) 1 else NAMED
    }
}
