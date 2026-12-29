package cn.cyclestop.cyclekit.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import cn.cyclestop.cyclekit.packs.OpenPackValidator
import cn.cyclestop.cyclekit.packs.SkinPackEntry
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign

// === BEGIN GENERATED TOKENS (from cyclestop-design/tokens/generated/CycleStopTheme.generated.kt v2.0.0) ===
// Source : tokens/design-v2-tokens.json (v2.0.0)
// Target : cyclekit-mobile-m0/apps/android/app/src/main/java/cn/cyclestop/cyclekit/ui/theme/CycleStopTheme.kt
// DO NOT EDIT THIS BLOCK MANUALLY — sync from `node tools/generate-tokens.mjs`

/**
 * Cold-start & splash background constants (aligned with Android themes.xml & values-night/themes.xml).
 */
object CycleStopLaunchColors {
    val lightBackground = Color(0xFFF6F5F0)
    val darkBackground = Color(0xFF0F1218)
    const val lightBackgroundHex: String = "#F6F5F0"
    const val darkBackgroundHex: String = "#0F1218"
}

/**
 * CycleStop Design v2 — Kinetic Editorial (Route A · Theme T1)
 * 48 semantic color slots matching `CycleStopTheme.kt` 1:1.
 */
@Immutable
data class CycleStopColors(
    val isDark: Boolean,
    // Surfaces
    val bg: Color,
    val topbar: Color,
    val card: Color,
    val cardGlass: Color,
    val cardDashed: Color,
    val subtle: Color,
    val subtleHover: Color,
    val stage: Color,
    val inputBg: Color,
    // Lines & Borders
    val border: Color,
    val borderStrong: Color,
    val borderDashed: Color,
    val divider: Color,
    // Ink Hierarchy
    val ink: Color,
    val ink2: Color,
    val ink3: Color,
    val ink4: Color,
    // Deep Charcoal Focus Anchor
    val anchor: Color,
    val anchorSurface: Color,
    val anchorInk: Color,
    val anchorMuted: Color,
    val anchorLine: Color,
    val anchorGhost: Color,
    val anchorGhostHover: Color,
    val anchorGhostBorder: Color,
    // Crimson Red Sun Accent
    val red: Color,
    val redHover: Color,
    val redInk: Color,
    val redSoft: Color,
    val redBorder: Color,
    // Semantic Status Colors
    val ok: Color,
    val okDot: Color,
    val okSoft: Color,
    val okBright: Color,
    val warn: Color,
    val warnDot: Color,
    val warnSoft: Color,
    val warnBright: Color,
    val info: Color,
    val infoSoft: Color,
    val infoBorder: Color,
    val off: Color,
    val offSoft: Color,
    // Editorial Stamps, Tags & Overlays
    val glassTag: Color,
    val stampBg: Color,
    val stampInk: Color,
    val overlay: Color,
    val overlaySoft: Color
) {
    /**
     * Directional hero scrim matching Desktop `--cs-hero-scrim`.
     */
    val heroScrimBrush: Brush
        get() = if (isDark) {
            Brush.horizontalGradient(
                0.0f to Color(0xF00F1218),
                0.4f to Color(0xC70F1218),
                0.68f to Color(0x380F1218),
                1.0f to Color(0x0D0F1218)
            )
        } else {
            Brush.horizontalGradient(
                0.0f to Color(0xF0F6F5F0),
                0.38f to Color(0xB8F6F5F0),
                0.64f to Color(0x14F6F5F0),
                1.0f to Color.Transparent
            )
        }
}

val LightCycleStopColors = CycleStopColors(
    isDark = false,
    bg = Color(0xFFF6F5F0),
    topbar = Color(0xFFFBFBF8),
    card = Color(0xFFFFFFFF),
    cardGlass = Color(0xEBFFFFFF),
    cardDashed = Color(0xE6FBFAF6),
    subtle = Color(0xFFEFECE4),
    subtleHover = Color(0xFFE6E2D8),
    stage = Color(0xFFEBE8DF),
    inputBg = Color(0xFFFFFFFF),
    border = Color(0xFFE5E2D9),
    borderStrong = Color(0xFFD5D0C3),
    borderDashed = Color(0xFFCBC6B8),
    divider = Color(0xFFECE9E0),
    ink = Color(0xFF12151B),
    ink2 = Color(0xFF5A6270),
    ink3 = Color(0xFF7A8290),
    ink4 = Color(0xFF9AA2AF),
    anchor = Color(0xFF14181F),
    anchorSurface = Color(0xFF1E2430),
    anchorInk = Color(0xFFF6F5F0),
    anchorMuted = Color(0xFFA9B2C2),
    anchorLine = Color(0x1FFFFFFF),
    anchorGhost = Color(0x1AFFFFFF),
    anchorGhostHover = Color(0x2EFFFFFF),
    anchorGhostBorder = Color(0x2EFFFFFF),
    red = Color(0xFFE03A2D),
    redHover = Color(0xFFC93024),
    redInk = Color(0xFFFFFFFF),
    redSoft = Color(0x1CE03A2D),
    redBorder = Color(0x52E03A2D),
    ok = Color(0xFF15803D),
    okDot = Color(0xFF16A34A),
    okSoft = Color(0x1F16A34A),
    okBright = Color(0xFF6EE7B7),
    warn = Color(0xFFC26B06),
    warnDot = Color(0xFFD97706),
    warnSoft = Color(0x24D97706),
    warnBright = Color(0xFFFCD34D),
    info = Color(0xFF1D6FA8),
    infoSoft = Color(0x1A2B90D9),
    infoBorder = Color(0xFF2B90D9),
    off = Color(0xFF949CA8),
    offSoft = Color(0xFFF0EDE5),
    glassTag = Color(0xCC14181F),
    stampBg = Color(0xEBFFFFFF),
    stampInk = Color(0xFF12151B),
    overlay = Color(0x8F0F1218),
    overlaySoft = Color(0x3D0F1218)
)

val DarkCycleStopColors = CycleStopColors(
    isDark = true,
    bg = Color(0xFF0F1218),
    topbar = Color(0xFF131720),
    card = Color(0xFF171C25),
    cardGlass = Color(0xE0171C25),
    cardDashed = Color(0xD1171C25),
    subtle = Color(0xFF1E2430),
    subtleHover = Color(0xFF262E3D),
    stage = Color(0xFF12161E),
    inputBg = Color(0xFF12161F),
    border = Color(0xFF262D3B),
    borderStrong = Color(0xFF353E50),
    borderDashed = Color(0xFF3A4458),
    divider = Color(0xFF222835),
    ink = Color(0xFFF3F2ED),
    ink2 = Color(0xFFA3ACBC),
    ink3 = Color(0xFF7E889B),
    ink4 = Color(0xFF5C6577),
    anchor = Color(0xFF1E2532),
    anchorSurface = Color(0xFF252E3E),
    anchorInk = Color(0xFFF3F2ED),
    anchorMuted = Color(0xFFA3ACBC),
    anchorLine = Color(0x1AFFFFFF),
    anchorGhost = Color(0x14FFFFFF),
    anchorGhostHover = Color(0x26FFFFFF),
    anchorGhostBorder = Color(0x29FFFFFF),
    red = Color(0xFFE84538),
    redHover = Color(0xFFF25548),
    redInk = Color(0xFFFFFFFF),
    redSoft = Color(0x29E84538),
    redBorder = Color(0x6BE84538),
    ok = Color(0xFF4ADE80),
    okDot = Color(0xFF22C55E),
    okSoft = Color(0x2922C55E),
    okBright = Color(0xFF6EE7B7),
    warn = Color(0xFFFBBF24),
    warnDot = Color(0xFFF59E0B),
    warnSoft = Color(0x29F59E0B),
    warnBright = Color(0xFFFCD34D),
    info = Color(0xFF60A5FA),
    infoSoft = Color(0x293B82F6),
    infoBorder = Color(0xFF3B82F6),
    off = Color(0xFF7E889B),
    offSoft = Color(0xFF232A38),
    glassTag = Color(0xD60F1218),
    stampBg = Color(0xEB171C25),
    stampInk = Color(0xFFF3F2ED),
    overlay = Color(0xB8000000),
    overlaySoft = Color(0x70000000)
)

/**
 * Always-Dark Cockpit surface tokens (invariant across Light/Dark app themes).
 * Covers all 19 `cockpitAlwaysDark` SSOT tokens while preserving exact existing Android fields.
 */
object CycleStopCockpitColors {
    val bg = Color(0xFF0A0E14)
    val skyTop = Color(0xFF0D1520)
    val skyMid = Color(0xFF162333)
    val skyBottom = Color(0xFF101A24)
    val glass = Color(0xC70F151E)
    val glassStrong = Color(0xEB0D121A)
    val border = Color(0x1FFFFFFF)
    val ink = Color(0xFFF3F2ED)
    val muted = Color(0xFF98A4B8)
    val gold = Color(0xFFFFE39A)
    val cyan = Color(0xFF65E9E1)
    val green = Color(0xFF34D399)
    val greenSoft = Color(0x2934D399)
    val dangerSoft = Color(0x3DE03A2D)
    val red = Color(0xFFE03A2D)
    val oledTop = Color(0xFF0D151E)
    val oledMid = Color(0xFF080E14)
    val oledBottom = Color(0xFF05090D)
    val shellTop = Color(0xFF212A34)
    val shellMid1 = Color(0xFF131922)
    val shellMid2 = Color(0xFF0B0F15)
    val shellBottom = Color(0xFF161D27)
    val introBgCenter = Color(0xFF1C2330)
    val introBgMid = Color(0xFF0E1219)
    val introBgEdge = Color(0xFF090C11)
    val introRingBg = Color(0x0AFFFFFF)
    val introRingBorder = Color(0x73E03A2D)
    val introRingShadow = Color(0x38E03A2D)
    val introRailStart = Color(0xFFE03A2D)
    val introRailEnd = Color(0xFFF06D2F)
}

object CycleStopRadii {
    val xs: Dp = 6.dp
    val sm: Dp = 8.dp
    val md: Dp = 11.dp
    val lg: Dp = 14.dp
    val xl: Dp = 18.dp
    val pill: Dp = 999.dp
}

@Immutable
data class FtpZoneSpec(
    val id: Int,
    val code: String,
    val label: String,
    val maxRatio: Double,
    val color: Color
)

@Immutable
data class HrZoneSpec(
    val id: Int,
    val code: String,
    val name: String,
    val maxRatio: Double,
    val color: Color
)

@Immutable
data class ZoneColorStop(
    val offset: Float,
    val color: Color
)

/**
 * Authoritative cross-platform 7-Zone Power Palette (Z1–Z7), 6-Zone HR Palette (HR0–HR5),
 * and 5-tier Grade Slope scale.
 */
object CycleStopZones {
    val Z1 = Color(0xFF8C98A4)
    val Z2 = Color(0xFF2B90D9)
    val Z3 = Color(0xFF22A86B)
    val Z4 = Color(0xFFE5B217)
    val Z5 = Color(0xFFF06D2F)
    val Z6 = Color(0xFFDC3545)
    val Z7 = Color(0xFF8A56C2)

    val HR0 = Color(0xFF9AA5B1)
    val HR1 = Color(0xFF629CD1)
    val HR2 = Color(0xFF22A86B)
    val HR3 = Color(0xFFE5B217)
    val HR4 = Color(0xFFF06D2F)
    val HR5 = Color(0xFFE03A2D)

    val slopeFlat = Color(0xFF2B90D9)
    val slopeGentle = Color(0xFF22A86B)
    val slopeModerate = Color(0xFFE5B217)
    val slopeSteep = Color(0xFFF06D2F)
    val slopeExtreme = Color(0xFFDC3545)

    val ftpZones: List<FtpZoneSpec> = listOf(
        FtpZoneSpec(1, "Z1", "Z1 RECOVERY", 0.55, Z1),
        FtpZoneSpec(2, "Z2", "Z2 ENDURANCE", 0.75, Z2),
        FtpZoneSpec(3, "Z3", "Z3 TEMPO", 0.90, Z3),
        FtpZoneSpec(4, "Z4", "Z4 THRESHOLD", 1.05, Z4),
        FtpZoneSpec(5, "Z5", "Z5 VO2 MAX", 1.20, Z5),
        FtpZoneSpec(6, "Z6", "Z6 ANAEROBIC", 1.50, Z6),
        FtpZoneSpec(7, "Z7", "Z7 SPRINT", Double.POSITIVE_INFINITY, Z7)
    )

    val hrZones: List<HrZoneSpec> = listOf(
        HrZoneSpec(0, "HR0", "基础", 0.50, HR0),
        HrZoneSpec(1, "HR1", "恢复", 0.60, HR1),
        HrZoneSpec(2, "HR2", "有氧", 0.70, HR2),
        HrZoneSpec(3, "HR3", "节奏", 0.80, HR3),
        HrZoneSpec(4, "HR4", "阈值", 0.90, HR4),
        HrZoneSpec(5, "HR5", "极限", Double.POSITIVE_INFINITY, HR5)
    )

    fun zoneForFtpRatio(ratio: Double): FtpZoneSpec {
        val safe = if (ratio.isFinite() && ratio >= 0.0) ratio else 0.0
        return ftpZones.firstOrNull { safe <= it.maxRatio } ?: ftpZones.last()
    }

    fun zoneColorForFtpRatio(ratio: Double): Color = zoneForFtpRatio(ratio).color

    fun zoneForId(zoneId: Int): FtpZoneSpec =
        ftpZones.firstOrNull { it.id == zoneId } ?: ftpZones.first()

    fun hrZoneForRatio(ratio: Double): HrZoneSpec {
        val safe = if (ratio.isFinite() && ratio >= 0.0) ratio else 0.0
        return hrZones.firstOrNull { safe <= it.maxRatio } ?: hrZones.last()
    }

    fun hrZoneForBpm(bpm: Int, maxHrBpm: Int = 190): HrZoneSpec {
        if (bpm <= 0 || maxHrBpm <= 0) return hrZones.first()
        return hrZoneForRatio(bpm.toDouble() / maxHrBpm.toDouble())
    }

    fun hrColorForBpm(bpm: Int, maxHrBpm: Int = 190): Color = hrZoneForBpm(bpm, maxHrBpm).color

    fun gradeColorForPercent(gradePct: Double): Color = when {
        gradePct >= 9.0 -> Z6
        gradePct >= 6.5 -> Z5
        gradePct >= 4.0 -> Z4
        gradePct >= 1.5 -> Z3
        else -> Z2
    }

    fun buildZoneColorStops(startRatio: Double, endRatio: Double): List<ZoneColorStop> {
        val safeStart = if (startRatio.isFinite() && startRatio >= 0.0) startRatio else 0.0
        val safeEnd = if (endRatio.isFinite() && endRatio >= 0.0) endRatio else 0.0
        if (safeStart == safeEnd) {
            val c = zoneColorForFtpRatio(safeStart)
            return listOf(ZoneColorStop(0f, c), ZoneColorStop(1f, c))
        }
        val direction = sign(safeEnd - safeStart)
        val distance = abs(safeEnd - safeStart)
        val lower = min(safeStart, safeEnd)
        val upper = max(safeStart, safeEnd)
        val thresholds = ftpZones.dropLast(1)
            .map { it.maxRatio }
            .filter { it > lower && it < upper }
            .let { list -> if (direction > 0) list.sorted() else list.sortedDescending() }

        val stops = mutableListOf(ZoneColorStop(0f, zoneColorForFtpRatio(safeStart)))
        for (threshold in thresholds) {
            val offset = (abs(threshold - safeStart) / distance).toFloat()
            stops.add(
                ZoneColorStop(
                    max(0f, offset - 0.006f),
                    zoneColorForFtpRatio(max(0.0, threshold - direction * 0.0001))
                )
            )
            stops.add(
                ZoneColorStop(
                    min(1f, offset + 0.006f),
                    zoneColorForFtpRatio(max(0.0, threshold + direction * 0.0001))
                )
            )
        }
        stops.add(ZoneColorStop(1f, zoneColorForFtpRatio(safeEnd)))
        return stops.sortedBy { it.offset }
    }
}

fun zoneColorForFtpRatio(ratio: Double): Color = CycleStopZones.zoneColorForFtpRatio(ratio)
// === END GENERATED TOKENS ===

/**
 * Hybrid mobile font stack (ISS-07 <= 2.2 MiB budget):
 * - [EditorialSerif]: Noto Serif SC SemiBold (600) subset (3,500 Level-1 CJK + CycleStop domain terms).
 *   Characters outside the subset fall back cleanly through Android Minikin's system Serif/CJK chain
 *   without tofu boxes.
 * - [SansUi]: Inter Latin + Latin-Ext static weights (400/500/600/700/800) with OpenType `tnum`/`lnum`
 *   features for crisp cycling telemetry; CJK body copy delegates seamlessly to system sans-serif.
 */
object CycleStopFontFamilies {
    val usesSystemFontsOnly: Boolean
        get() = CycleStopFontProvider.usesSystemFontsOnly

    val EditorialSerif: FontFamily = CycleStopFontProvider.editorialSerif

    val SansUi: FontFamily = CycleStopFontProvider.sansUi

    val NumericTabular: FontFamily = CycleStopFontProvider.numericTabular

    /** Explicit system Serif fallback reference for rare CJK editorial strings if needed. */
    val SystemSerifFallback: FontFamily = FontFamily.Serif

    fun resolveSystemFontRole(role: String?): FontFamily = when (role?.trim()?.lowercase()) {
        "system-serif" -> FontFamily.Serif
        "system-mono" -> FontFamily.Monospace
        "system-sans", "system-ui", "system-rounded" -> FontFamily.SansSerif
        else -> FontFamily.SansSerif
    }
}

/**
 * Kinetic Editorial typography tokens mirroring Desktop `--cs-font-heading`,
 * `--cs-font-sans`, eyebrow uppercase tracking, and tabular metrics (`tnum`).
 */
object CycleStopTypography {
    val displayEditorial = TextStyle(
        fontFamily = CycleStopFontFamilies.EditorialSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 30.sp,
        lineHeight = 35.sp,
        letterSpacing = (-0.6).sp
    )

    val eyebrow = TextStyle(
        fontFamily = CycleStopFontFamilies.SansUi,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 11.sp,
        lineHeight = 14.sp,
        letterSpacing = 1.3.sp
    )

    val brandWordmark = TextStyle(
        fontFamily = CycleStopFontFamilies.SansUi,
        fontWeight = FontWeight.Bold,
        fontSize = 19.sp,
        lineHeight = 20.sp,
        letterSpacing = (-0.5).sp
    )

    val cardTitle = TextStyle(
        fontFamily = CycleStopFontFamilies.SansUi,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 20.sp,
        lineHeight = 25.sp,
        letterSpacing = (-0.4).sp
    )

    val metricLarge = TextStyle(
        fontFamily = CycleStopFontFamilies.NumericTabular,
        fontWeight = FontWeight.ExtraBold,
        fontSize = 28.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.6).sp,
        fontFeatureSettings = "tnum"
    )

    val metricMedium = TextStyle(
        fontFamily = CycleStopFontFamilies.NumericTabular,
        fontWeight = FontWeight.Bold,
        fontSize = 18.sp,
        lineHeight = 22.sp,
        fontFeatureSettings = "tnum"
    )

    val metricSmall = TextStyle(
        fontFamily = CycleStopFontFamilies.NumericTabular,
        fontWeight = FontWeight.SemiBold,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontFeatureSettings = "tnum"
    )

    val materialTypography = Typography(
        displaySmall = displayEditorial,
        headlineSmall = cardTitle,
        labelSmall = eyebrow
    )
}

/**
 * Enables tabular numerals (`tnum`) and Inter numeric font family for jitter-free real-time metrics.
 */
fun tabularStyle(base: TextStyle = TextStyle.Default): TextStyle =
    base.copy(
        fontFamily = base.fontFamily ?: CycleStopFontFamilies.NumericTabular,
        fontFeatureSettings = "tnum"
    )

/**
 * Compiles a validated [SkinPackEntry] semantic token map into [CycleStopColors].
 *
 * Protected surface invariant:
 * - Community skins may freely choose workbench palette & aesthetic.
 * - Host-protected status/safety/emergency/cockpit-isolation colors remain host-controlled
 *   unless safely derived while preserving safety signal contrast.
 */
object ThemeSkinCompiler {
    fun parseComposeColor(raw: String?): Color? {
        if (raw.isNullOrBlank()) return null
        val rgba = OpenPackValidator.parseColorRgba(raw) ?: return null
        return Color(
            red = rgba.r.toFloat().coerceIn(0f, 1f),
            green = rgba.g.toFloat().coerceIn(0f, 1f),
            blue = rgba.b.toFloat().coerceIn(0f, 1f),
            alpha = rgba.a.toFloat().coerceIn(0f, 1f),
        )
    }

    fun compile(
        skin: SkinPackEntry?,
        darkTheme: Boolean,
        fallback: CycleStopColors = if (darkTheme) DarkCycleStopColors else LightCycleStopColors,
    ): CycleStopColors {
        if (skin == null) return fallback
        val tokens = skin.tokensForMode(darkTheme)
        if (tokens.isEmpty()) return fallback

        val bg = parseComposeColor(tokens["window.background"]) ?: fallback.bg
        val card = parseComposeColor(tokens["surface.primary"]) ?: fallback.card
        val subtle = parseComposeColor(tokens["surface.secondary"] ?: tokens["surface.subtle"])
            ?: if (darkTheme) card.copy(alpha = 0.85f) else bg
        val topbar = parseComposeColor(tokens["surface.topbar"]) ?: card
        val ink = parseComposeColor(tokens["text.primary"]) ?: fallback.ink
        val ink2 = parseComposeColor(tokens["text.secondary"]) ?: fallback.ink2
        val ink3 = parseComposeColor(tokens["text.muted"]) ?: ink2.copy(alpha = 0.78f)
        val border = parseComposeColor(tokens["border.subtle"]) ?: fallback.border
        val borderStrong = parseComposeColor(tokens["border.strong"]) ?: border
        val accent = parseComposeColor(tokens["accent.primary"]) ?: fallback.red
        val accentHover = parseComposeColor(tokens["accent.hover"]) ?: accent
        val anchor = parseComposeColor(tokens["surface.anchor"]) ?: fallback.anchor
        val anchorInk = parseComposeColor(tokens["text.onAnchor"]) ?: fallback.anchorInk

        return fallback.copy(
            isDark = darkTheme,
            bg = bg,
            topbar = topbar,
            card = card,
            cardGlass = card.copy(alpha = if (darkTheme) 0.88f else 0.92f),
            cardDashed = card.copy(alpha = if (darkTheme) 0.82f else 0.90f),
            subtle = subtle,
            subtleHover = subtle,
            stage = bg,
            inputBg = card,
            border = border,
            borderStrong = borderStrong,
            borderDashed = borderStrong,
            divider = border,
            ink = ink,
            ink2 = ink2,
            ink3 = ink3,
            anchor = anchor,
            anchorInk = anchorInk,
            // Workbench primary accent adopts validated skin accent while safety/alert surfaces keep host tokens
            red = accent,
            redHover = accentHover,
            redSoft = accent.copy(alpha = if (darkTheme) 0.16f else 0.11f),
            redBorder = accent.copy(alpha = if (darkTheme) 0.42f else 0.32f),
            stampBg = card.copy(alpha = 0.92f),
            stampInk = ink,
        )
    }
}

val LocalCycleStopColors = staticCompositionLocalOf { LightCycleStopColors }

object CycleStopTheme {
    val colors: CycleStopColors
        @Composable
        get() = LocalCycleStopColors.current
}

@Composable
fun CycleStopTheme(
    darkTheme: Boolean = false,
    activeSkinPack: SkinPackEntry? = null,
    content: @Composable () -> Unit
) {
    val baseColors = if (darkTheme) DarkCycleStopColors else LightCycleStopColors
    val csColors = ThemeSkinCompiler.compile(activeSkinPack, darkTheme, baseColors)
    val effectiveTypography = if (activeSkinPack != null) {
        val roleFamily = CycleStopFontFamilies.resolveSystemFontRole(activeSkinPack.typography.systemFontRole)
        Typography(
            displaySmall = CycleStopTypography.displayEditorial.copy(fontFamily = roleFamily),
            headlineSmall = CycleStopTypography.cardTitle.copy(fontFamily = roleFamily),
            labelSmall = CycleStopTypography.eyebrow.copy(fontFamily = roleFamily),
        )
    } else {
        CycleStopTypography.materialTypography
    }
    val materialScheme = if (darkTheme) {
        darkColorScheme(
            primary = csColors.red,
            onPrimary = csColors.redInk,
            secondary = csColors.info,
            onSecondary = Color.White,
            background = csColors.bg,
            onBackground = csColors.ink,
            surface = csColors.card,
            onSurface = csColors.ink,
            surfaceVariant = csColors.subtle,
            onSurfaceVariant = csColors.ink2,
            outline = csColors.border,
            outlineVariant = csColors.divider,
            error = csColors.red,
            onError = csColors.redInk
        )
    } else {
        lightColorScheme(
            primary = csColors.red,
            onPrimary = csColors.redInk,
            secondary = csColors.info,
            onSecondary = Color.White,
            background = csColors.bg,
            onBackground = csColors.ink,
            surface = csColors.card,
            onSurface = csColors.ink,
            surfaceVariant = csColors.subtle,
            onSurfaceVariant = csColors.ink2,
            outline = csColors.border,
            outlineVariant = csColors.divider,
            error = csColors.red,
            onError = csColors.redInk
        )
    }

    CompositionLocalProvider(LocalCycleStopColors provides csColors) {
        MaterialTheme(
            colorScheme = materialScheme,
            typography = effectiveTypography,
            content = content
        )
    }
}
