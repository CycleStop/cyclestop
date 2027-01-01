package cn.cyclestop.cyclekit.ui

enum class CycleStopVersionFormat {
    FULL,
    COMPACT,
    COPYABLE,
}

private val VALID_BUILD_NUMBER_REGEX = Regex("^[A-Za-z0-9._-]{1,32}$")

fun normalizeCycleStopBuildNumber(raw: Any?): String? {
    return when (raw) {
        null -> null
        is Int -> if (raw > 0) raw.toString() else null
        is Long -> if (raw > 0L) raw.toString() else null
        is Number -> {
            val l = raw.toLong()
            if (l > 0L && raw.toDouble() == l.toDouble()) l.toString() else null
        }
        is String -> {
            val trimmed = raw.trim()
            if (trimmed.isEmpty() || trimmed == "0" || !VALID_BUILD_NUMBER_REGEX.matches(trimmed)) {
                null
            } else {
                trimmed
            }
        }
        else -> null
    }
}

private fun normalizeCycleStopVersionCore(raw: String?): String {
    val trimmed = raw?.trim()?.trimStart('v', 'V').orEmpty()
    return trimmed.ifEmpty { "0.9.0" }
}

/**
 * Cross-platform CycleStop version formatter (Diana spec CS-VERSION-BUILD-2026-12-31):
 * - `FULL`: `CycleStop v0.9.0 (903)` (or `CycleStop v0.9.0` without valid build)
 * - `COMPACT`: `v0.9.0 (903)` (or `v0.9.0`)
 * - `COPYABLE`: `CycleStop v0.9.0 (903) · Android`
 * Never renders empty parentheses `()` or `(0)`.
 */
fun formatCycleStopVersion(
    version: String,
    build: Any? = null,
    format: CycleStopVersionFormat = CycleStopVersionFormat.FULL,
    platform: String = "Android",
    showBuild: Boolean = true,
): String {
    val cleanVersion = normalizeCycleStopVersionCore(version)
    val validBuild = if (showBuild) normalizeCycleStopBuildNumber(build) else null
    val buildSuffix = if (validBuild != null) " ($validBuild)" else ""

    return when (format) {
        CycleStopVersionFormat.COMPACT -> "v$cleanVersion$buildSuffix"
        CycleStopVersionFormat.FULL -> "CycleStop v$cleanVersion$buildSuffix"
        CycleStopVersionFormat.COPYABLE -> {
            val cleanPlatform = platform.trim()
            val base = "CycleStop v$cleanVersion$buildSuffix"
            if (cleanPlatform.isNotEmpty()) "$base · $cleanPlatform" else base
        }
    }
}

/**
 * Diagnostics `clientContext.appVersion` string (matches iPadOS `"0.9.0 (903)"` or pure `"0.9.0"`).
 */
fun formatDiagnosticsAppVersion(
    version: String,
    build: Any? = null,
): String {
    val cleanVersion = normalizeCycleStopVersionCore(version)
    val validBuild = normalizeCycleStopBuildNumber(build)
    return if (validBuild != null) "$cleanVersion ($validBuild)" else cleanVersion
}
