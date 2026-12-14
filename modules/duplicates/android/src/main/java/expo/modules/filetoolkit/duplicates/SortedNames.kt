package expo.modules.filetoolkit.duplicates

/**
 * Tells file names a person gave ("bali_001.jpg", "Sunset.png") from ones a camera or app gave
 * ("IMG_1234.jpg", "PXL_2024….jpg", "WhatsApp Image ….jpeg", "Screenshot_….png", "20240101_120000.jpg").
 * Names exactly {name}_{number} ("bali_001.jpg", "Bali_00001.jpg", "IMG_00862.jpg") rank above everything.
 * Keep in step with SortedNames in ios/Fingerprint.swift.
 */
object SortedNames {
    /** 3 = a numbered name ({name}_{number}), 2 = another name a person gave. */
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
     * Exactly {name}_{number}, as the File Renamer writes: letters, one underscore, digits (Bali_00001, IMG_00862,
     * bali_001). Nothing else counts: no spaces, symbols or more underscores (IMG_FB_123, my_bali_001, fbgrp~28).
     */
    private val numberedName = Regex("^\\p{L}+_\\d+$")

    /** 3 = a numbered name, 2 = another name a person gave, 1 = such a name with a copy suffix ("bali (1)"), 0 = a camera or app name. */
    fun rank(fileName: String): Int {
        val base = fileName.substringBeforeLast('.')
        if (numberedName.matches(base)) return RENAMED
        if (base.none { it.isLetter() } || auto.containsMatchIn(base)) return 0
        return if (copySuffix.containsMatchIn(base)) 1 else NAMED
    }
}
