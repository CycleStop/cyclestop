package cn.cyclestop.cyclekit.ui.theme

import androidx.compose.ui.text.font.FontFamily

/**
 * Public / demo-mode font provider: uses 100% Android system fonts (`FontFamily.Serif` /
 * `FontFamily.SansSerif`) with zero bundled `.ttf`/`.otf` or SIL OFL-1.1 resource dependencies.
 */
object CycleStopFontProvider {
    val usesSystemFontsOnly: Boolean = true
    val editorialSerif: FontFamily = FontFamily.Serif
    val sansUi: FontFamily = FontFamily.SansSerif
    val numericTabular: FontFamily = FontFamily.SansSerif
    val oflLicenseRawResId: Int? = null
}
