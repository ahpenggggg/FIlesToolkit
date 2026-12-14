package expo.modules.filetoolkit.duplicates

/**
 * Tells file names a person gave ("bali_001.jpg", "Sunset.png") from ones a camera or app gave
 * ("IMG_1234.jpg", "PXL_2024….jpg", "WhatsApp Image ….jpeg", "Screenshot_….png", "20240101_120000.jpg").
 * Names exactly {ALLCAPS}_{number} ("ISABE_123.jpg", "BALI_00001.jpg", "IMG_00862.jpg") rank above everything and are
 * protected: never pre-selected. Among them an ordinary word beats a camera or app word (ISABE_123 over VID_123).
 * Keep in step with SortedNames in ios/Fingerprint.swift.
 */
object SortedNames {
    /** Ranks at or above this are {ALLCAPS}_{number}: protected. */
    const val PROTECTED = 3
    /** Ranks at or above this are names a person gave. */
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
     * Exactly {ALLCAPS}_{number}, as the File Renamer writes: letters with no lower case, one underscore, digits.
     * Letters without case count as capitals, so Chinese is fine (BALI_00001, IMG_00862, IMG陈金品_123, 陈金品_123).
     * Nothing else counts: no lower case (bali_001, Bali_00001, img陈金品_123), spaces, symbols or more underscores
     * (IMG_FB_123, FBGRP~28).
     */
    private val numberedName = Regex("^[\\p{Lu}\\p{Lt}\\p{Lo}\\p{Lm}]+_\\d+$")

    /**
     * 4 = {ALLCAPS}_{number} with an ordinary word (ISABE_123), 3 = {ALLCAPS}_{number} with a camera or app word
     * (VID_123, IMG_00862), 2 = another name a person gave, 1 = such a name with a copy suffix ("bali (1)"), 0 = a camera or app name.
     */
    fun rank(fileName: String): Int {
        val base = fileName.substringBeforeLast('.')
        val cameraWord = auto.containsMatchIn(base)
        if (numberedName.matches(base)) return if (cameraWord) PROTECTED else PROTECTED + 1
        if (base.none { it.isLetter() } || cameraWord) return 0
        return if (copySuffix.containsMatchIn(base)) 1 else NAMED
    }
}
