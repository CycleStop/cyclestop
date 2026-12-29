package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.Distribution

import android.content.Context
import androidx.compose.runtime.Immutable
import cn.cyclestop.cyclekit.auth.EmbeddedFetchAllowlist
import cn.cyclestop.cyclekit.auth.MobileOAuthClient
import cn.cyclestop.cyclekit.auth.OAuthException
import cn.cyclestop.cyclekit.auth.CycleKitAuthConstants
import cn.cyclestop.cyclekit.auth.SingleFlightTokenRefresher
import cn.cyclestop.cyclekit.auth.TokenRedactor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.time.LocalDate
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.roundToInt

@Immutable
data class CloudPlannedWorkoutSummary(
    val id: String,
    val dayIso: String,
    val title: String,
    val workoutId: String? = null,
    val estimatedLoad: Int = 0,
    val durationSeconds: Int = 0,
    val completed: Boolean = false,
    val isRestDay: Boolean = false,
    val planLabel: String? = null,
    val intensityFactor: Double? = null,
    val primaryZone: Int? = null,
    val steps: List<CatalogWorkoutStep> = emptyList(),
)

@Immutable
data class WellnessBaselineMetric(
    val todayValue: Double? = null,
    val avg7d: Double? = null,
    val normalLow60d: Double? = null,
    val normalHigh60d: Double? = null,
    val sampleCount60d: Int = 0,
) {
    val hasAnyData: Boolean
        get() = todayValue != null || avg7d != null || (normalLow60d != null && normalHigh60d != null)
}

@Immutable
data class TodayStatusSnapshot(
    val ownerScope: String,
    val dayIso: String,
    val ctl: Double? = null,
    val atl: Double? = null,
    val tsb: Double? = null,
    val tsbPercent: Double? = null,
    val statusLabel: String = "状态上佳",
    val statusTone: String = "ok", // "ok" | "warn" | "neutral"
    val recoveryAdvice: String = "保持规律有氧与恢复节奏，结合体感安排今日强度。",
    val todayRiddenLoad: Int = 0,
    val todayPlannedRemainingLoad: Int = 0,
    val hrv: WellnessBaselineMetric = WellnessBaselineMetric(),
    val rhr: WellnessBaselineMetric = WellnessBaselineMetric(),
    val sleepTodaySeconds: Int? = null,
    val sleep7dAvgSeconds: Int? = null,
    val weightKg: Double? = null,
    val schedule14d: List<CloudPlannedWorkoutSummary> = emptyList(),
    val syncedAtEpochMs: Long = 0L,
    val fromOfflineCache: Boolean = false,
) {
    fun formatTsbValue(asPercent: Boolean): String {
        val raw = if (asPercent) tsbPercent else tsb
        if (raw == null || !raw.isFinite()) return "—"
        val sign = if (raw > 0.0) "+" else ""
        return if (asPercent) {
            String.format(Locale.US, "%s%.1f%%", sign, raw)
        } else {
            String.format(Locale.US, "%s%.1f", sign, raw)
        }
    }

    fun toShellContextPulseJson(): JSONObject = JSONObject().apply {
        put("statusLabel", statusLabel)
        put("statusTone", statusTone)
        put("tsbText", formatTsbValue(asPercent = false))
        put("riddenLoad", todayRiddenLoad)
        put("plannedRemainingLoad", todayPlannedRemainingLoad)
    }

    fun toJson(): JSONObject = JSONObject().apply {
        put("version", CACHE_VERSION)
        put("ownerScope", ownerScope)
        put("dayIso", dayIso)
        put("ctl", ctl ?: JSONObject.NULL)
        put("atl", atl ?: JSONObject.NULL)
        put("tsb", tsb ?: JSONObject.NULL)
        put("tsbPercent", tsbPercent ?: JSONObject.NULL)
        put("statusLabel", statusLabel)
        put("statusTone", statusTone)
        put("recoveryAdvice", recoveryAdvice)
        put("todayRiddenLoad", todayRiddenLoad)
        put("todayPlannedRemainingLoad", todayPlannedRemainingLoad)
        put("hrv", serializeMetric(hrv))
        put("rhr", serializeMetric(rhr))
        put("sleepTodaySeconds", sleepTodaySeconds ?: JSONObject.NULL)
        put("sleep7dAvgSeconds", sleep7dAvgSeconds ?: JSONObject.NULL)
        put("weightKg", weightKg ?: JSONObject.NULL)
        put("syncedAtEpochMs", syncedAtEpochMs)
        val arr = JSONArray()
        for (item in schedule14d) {
            arr.put(
                JSONObject().apply {
                    put("id", item.id)
                    put("dayIso", item.dayIso)
                    put("title", item.title)
                    put("workoutId", item.workoutId ?: JSONObject.NULL)
                    put("estimatedLoad", item.estimatedLoad)
                    put("durationSeconds", item.durationSeconds)
                    put("completed", item.completed)
                    put("isRestDay", item.isRestDay)
                    put("planLabel", item.planLabel ?: JSONObject.NULL)
                    put("intensityFactor", item.intensityFactor ?: JSONObject.NULL)
                    put("primaryZone", item.primaryZone ?: JSONObject.NULL)
                    if (item.steps.isNotEmpty()) {
                        val stepsArr = JSONArray()
                        for (st in item.steps) {
                            stepsArr.put(
                                JSONObject().apply {
                                    put("id", st.id)
                                    put("name", st.name)
                                    put("durationSeconds", st.durationSeconds)
                                    put("targetPowerFraction", st.targetPowerFraction)
                                    put("rampStartFraction", st.rampStartFraction ?: JSONObject.NULL)
                                    put("rampEndFraction", st.rampEndFraction ?: JSONObject.NULL)
                                    put("modePreset", st.modePreset ?: JSONObject.NULL)
                                    put("phase", st.phase)
                                    put("cadenceMinRpm", st.cadenceMinRpm ?: JSONObject.NULL)
                                    put("cadenceMaxRpm", st.cadenceMaxRpm ?: JSONObject.NULL)
                                },
                            )
                        }
                        put("steps", stepsArr)
                    }
                },
            )
        }
        put("schedule14d", arr)
    }

    companion object {
        const val CACHE_VERSION = 2

        private fun serializeMetric(m: WellnessBaselineMetric): JSONObject = JSONObject().apply {
            put("todayValue", m.todayValue ?: JSONObject.NULL)
            put("avg7d", m.avg7d ?: JSONObject.NULL)
            put("normalLow60d", m.normalLow60d ?: JSONObject.NULL)
            put("normalHigh60d", m.normalHigh60d ?: JSONObject.NULL)
            put("sampleCount60d", m.sampleCount60d)
        }

        private fun parseMetric(obj: JSONObject?): WellnessBaselineMetric {
            if (obj == null) return WellnessBaselineMetric()
            return WellnessBaselineMetric(
                todayValue = optFiniteDouble(obj, "todayValue"),
                avg7d = optFiniteDouble(obj, "avg7d"),
                normalLow60d = optFiniteDouble(obj, "normalLow60d"),
                normalHigh60d = optFiniteDouble(obj, "normalHigh60d"),
                sampleCount60d = obj.optInt("sampleCount60d", 0).coerceAtLeast(0),
            )
        }

        fun fromJson(obj: JSONObject, fromOfflineCache: Boolean = true): TodayStatusSnapshot? {
            if (obj.optInt("version", 0) < CACHE_VERSION) return null
            val ownerScope = obj.optString("ownerScope", "").trim()
            val dayIso = obj.optString("dayIso", "").trim()
            if (ownerScope.isEmpty() || dayIso.isEmpty()) return null
            val scheduleArr = obj.optJSONArray("schedule14d")
            val schedule = buildList {
                if (scheduleArr != null) {
                    for (i in 0 until scheduleArr.length()) {
                        val item = scheduleArr.optJSONObject(i) ?: continue
                        val id = item.optString("id", "").trim()
                        val itemDay = item.optString("dayIso", "").trim()
                        val title = item.optString("title", "").trim()
                        if (id.isEmpty() || itemDay.isEmpty() || title.isEmpty()) continue
                        val cachedSteps = buildList {
                            val sArr = item.optJSONArray("steps")
                            if (sArr != null) {
                                for (sIdx in 0 until sArr.length()) {
                                    val sObj = sArr.optJSONObject(sIdx) ?: continue
                                    val sDur = sObj.optInt("durationSeconds", 0)
                                    if (sDur <= 0) continue
                                    add(
                                        CatalogWorkoutStep(
                                            id = sObj.optString("id", "step-$sIdx").ifBlank { "step-$sIdx" },
                                            name = sObj.optString("name", "阶段 ${sIdx + 1}").ifBlank { "阶段 ${sIdx + 1}" },
                                            durationSeconds = sDur,
                                            targetPowerFraction = optFiniteDouble(sObj, "targetPowerFraction") ?: 0.6,
                                            rampStartFraction = optFiniteDouble(sObj, "rampStartFraction"),
                                            rampEndFraction = optFiniteDouble(sObj, "rampEndFraction"),
                                            modePreset = sObj.optString("modePreset", "").takeIf { it.isNotBlank() && it != "null" },
                                            phase = sObj.optString("phase", "WORK").ifBlank { "WORK" },
                                            cadenceMinRpm = optPositiveInt(sObj, "cadenceMinRpm"),
                                            cadenceMaxRpm = optPositiveInt(sObj, "cadenceMaxRpm"),
                                        ),
                                    )
                                }
                            }
                        }
                        add(
                            CloudPlannedWorkoutSummary(
                                id = id,
                                dayIso = itemDay,
                                title = title,
                                workoutId = item.optString("workoutId", "").takeIf { it.isNotBlank() && it != "null" },
                                estimatedLoad = item.optInt("estimatedLoad", 0).coerceAtLeast(0),
                                durationSeconds = item.optInt("durationSeconds", 0).coerceAtLeast(0),
                                completed = item.optBoolean("completed", false),
                                isRestDay = item.optBoolean("isRestDay", false),
                                planLabel = item.optString("planLabel", "").takeIf { it.isNotBlank() && it != "null" },
                                intensityFactor = optFiniteDouble(item, "intensityFactor"),
                                primaryZone = optPositiveInt(item, "primaryZone"),
                                steps = cachedSteps,
                            ),
                        )
                    }
                }
            }
            return TodayStatusSnapshot(
                ownerScope = ownerScope,
                dayIso = dayIso,
                ctl = optFiniteDouble(obj, "ctl"),
                atl = optFiniteDouble(obj, "atl"),
                tsb = optFiniteDouble(obj, "tsb"),
                tsbPercent = optFiniteDouble(obj, "tsbPercent"),
                statusLabel = obj.optString("statusLabel", "状态上佳").ifBlank { "状态上佳" },
                statusTone = obj.optString("statusTone", "ok").ifBlank { "ok" },
                recoveryAdvice = obj.optString("recoveryAdvice", "").ifBlank {
                    "保持规律有氧与恢复节奏，结合体感安排今日强度。"
                },
                todayRiddenLoad = obj.optInt("todayRiddenLoad", 0).coerceAtLeast(0),
                todayPlannedRemainingLoad = obj.optInt("todayPlannedRemainingLoad", 0).coerceAtLeast(0),
                hrv = parseMetric(obj.optJSONObject("hrv")),
                rhr = parseMetric(obj.optJSONObject("rhr")),
                sleepTodaySeconds = optPositiveInt(obj, "sleepTodaySeconds"),
                sleep7dAvgSeconds = optPositiveInt(obj, "sleep7dAvgSeconds"),
                weightKg = optFiniteDouble(obj, "weightKg"),
                schedule14d = schedule,
                syncedAtEpochMs = obj.optLong("syncedAtEpochMs", 0L).coerceAtLeast(0L),
                fromOfflineCache = fromOfflineCache,
            )
        }

        internal fun optFiniteDouble(obj: JSONObject, key: String): Double? {
            if (!obj.has(key) || obj.isNull(key)) return null
            val raw = obj.opt(key) ?: return null
            val parsed = when (raw) {
                is Number -> raw.toDouble()
                is String -> raw.trim().toDoubleOrNull()
                else -> null
            }
            return parsed?.takeIf { it.isFinite() }
        }

        internal fun optPositiveInt(obj: JSONObject, key: String): Int? {
            if (!obj.has(key) || obj.isNull(key)) return null
            val v = optFiniteDouble(obj, key)?.roundToInt() ?: return null
            return v.takeIf { it > 0 }
        }
    }
}

/**
 * Pure JVM parsers & 60-day wellness baseline calculators for Platform endpoints:
 * - `GET /platform/api/v1/main/day-training`
 * - `GET /platform/api/v1/main/athlete/wellness`
 * - `GET /platform/api/v1/main/planned-workouts`
 */
object TodayStatusParser {

    data class DayTrainingParsed(
        val ctl: Double?,
        val atl: Double?,
        val tsb: Double?,
        val tsbPercent: Double?,
        val todayRiddenLoad: Int,
    )

    data class WellnessParsed(
        val hrv: WellnessBaselineMetric,
        val rhr: WellnessBaselineMetric,
        val sleepTodaySeconds: Int?,
        val sleep7dAvgSeconds: Int?,
        val latestWeightKg: Double?,
    )

    fun parseDayTraining(root: JSONObject, todayIso: String): DayTrainingParsed {
        val days = root.optJSONArray("days")
        var matchedDay: JSONObject? = null
        if (days != null) {
            for (i in 0 until days.length()) {
                val entry = days.optJSONObject(i) ?: continue
                if (entry.optString("day", "").trim() == todayIso) {
                    matchedDay = entry
                    break
                }
            }
            if (matchedDay == null && days.length() > 0) {
                matchedDay = days.optJSONObject(days.length() - 1)
            }
        }
        val ts = matchedDay?.optJSONObject("trainingState")
        val act = matchedDay?.optJSONObject("activitySummary")
        val ctl = ts?.let { TodayStatusSnapshot.optFiniteDouble(it, "ctl") }
        val atl = ts?.let { TodayStatusSnapshot.optFiniteDouble(it, "atl") }
        val rawTsb = ts?.let { TodayStatusSnapshot.optFiniteDouble(it, "tsb") }
            ?: if (ctl != null && atl != null) ctl - atl else null
        val rawTsbPct = ts?.let { TodayStatusSnapshot.optFiniteDouble(it, "tsbPercent") }
            ?: if (rawTsb != null && ctl != null && abs(ctl) > 0.01) (rawTsb / ctl) * 100.0 else null
        val ridden = act?.let { TodayStatusSnapshot.optFiniteDouble(it, "lp") }?.roundToInt()?.coerceAtLeast(0) ?: 0
        return DayTrainingParsed(
            ctl = ctl,
            atl = atl,
            tsb = rawTsb,
            tsbPercent = rawTsbPct,
            todayRiddenLoad = ridden,
        )
    }

    fun parseWellness60d(root: JSONObject, today: LocalDate): WellnessParsed {
        val items = root.optJSONArray("items") ?: JSONArray()
        val todayIso = today.toString()
        val sevenDaysStart = today.minusDays(6)

        var hrvToday: Double? = null
        var rhrToday: Double? = null
        var sleepToday: Int? = null
        var latestWeight: Double? = null
        var latestWeightDay: String = ""

        val hrvAll = mutableListOf<Double>()
        val hrv7d = mutableListOf<Double>()
        val rhrAll = mutableListOf<Double>()
        val rhr7d = mutableListOf<Double>()
        val sleep7d = mutableListOf<Int>()

        for (i in 0 until items.length()) {
            val row = items.optJSONObject(i) ?: continue
            val dayStr = row.optString("day", "").trim()
            val rowDate = runCatching { LocalDate.parse(dayStr) }.getOrNull() ?: continue
            val inLast7d = !rowDate.isBefore(sevenDaysStart) && !rowDate.isAfter(today)

            val hrvVal = TodayStatusSnapshot.optFiniteDouble(row, "hrvRmssd")?.takeIf { it in 5.0..300.0 }
            if (hrvVal != null) {
                hrvAll.add(hrvVal)
                if (inLast7d) hrv7d.add(hrvVal)
                if (dayStr == todayIso) hrvToday = hrvVal
            }

            val rhrVal = TodayStatusSnapshot.optFiniteDouble(row, "restingHr")?.takeIf { it in 25.0..140.0 }
            if (rhrVal != null) {
                rhrAll.add(rhrVal)
                if (inLast7d) rhr7d.add(rhrVal)
                if (dayStr == todayIso) rhrToday = rhrVal
            }

            val sleepVal = TodayStatusSnapshot.optFiniteDouble(row, "sleepSeconds")
                ?.roundToInt()
                ?.takeIf { it in 600..86_400 }
            if (sleepVal != null) {
                if (inLast7d) sleep7d.add(sleepVal)
                if (dayStr == todayIso) sleepToday = sleepVal
            }

            val weightVal = TodayStatusSnapshot.optFiniteDouble(row, "weightKg")?.takeIf { it in 30.0..200.0 }
            if (weightVal != null && dayStr >= latestWeightDay) {
                latestWeightDay = dayStr
                latestWeight = weightVal
            }
        }

        return WellnessParsed(
            hrv = buildBaseline(hrvToday, hrv7d, hrvAll),
            rhr = buildBaseline(rhrToday, rhr7d, rhrAll),
            sleepTodaySeconds = sleepToday,
            sleep7dAvgSeconds = if (sleep7d.isNotEmpty()) sleep7d.average().roundToInt() else null,
            latestWeightKg = latestWeight,
        )
    }

    private data class ComputedStepMetrics(
        val durationSeconds: Int,
        val intensityFactor: Double,
        val estimatedLoad: Int,
        val primaryZone: Int,
    )

    private val ZONE_FTP_MIDPOINTS = mapOf(
        1 to 0.50,
        2 to 0.65,
        3 to 0.83,
        4 to 0.98,
        5 to 1.13,
        6 to 1.35,
        7 to 1.60,
    )

    private fun clampRatio(raw: Double): Double {
        if (!raw.isFinite() || raw <= 0.0) return 0.55
        return ((raw.coerceIn(0.2, 2.5)) * 10_000.0).roundToInt() / 10_000.0
    }

    private fun toFtpRatio(obj: JSONObject, key: String, unit: String, baselineFtpWatts: Int): Double? {
        val num = TodayStatusSnapshot.optFiniteDouble(obj, key) ?: return null
        if (num <= 0.0) return null
        val ratio = if (unit.equals("W", ignoreCase = true)) {
            num / baselineFtpWatts.coerceIn(80, 500).toDouble()
        } else {
            // Platform %FTP values are e.g. "98" (meaning 98% FTP); guard against fractional 0.98 too
            if (num > 3.0) num / 100.0 else num
        }
        return clampRatio(ratio)
    }

    private fun parsePlannedBodySteps(
        rawSteps: JSONArray?,
        baselineFtpWatts: Int,
    ): List<CatalogWorkoutStep> {
        if (rawSteps == null || rawSteps.length() == 0) return emptyList()
        val out = mutableListOf<CatalogWorkoutStep>()
        val maxCount = minOf(rawSteps.length(), 128)
        for (idx in 0 until maxCount) {
            val s = rawSteps.optJSONObject(idx) ?: continue
            val dur = TodayStatusSnapshot.optFiniteDouble(s, "durationSeconds")?.roundToInt()
                ?: TodayStatusSnapshot.optFiniteDouble(s, "duration_seconds")?.roundToInt()
                ?: continue
            if (dur <= 0 || dur > 43_200) continue
            val id = s.optString("id", "").trim().ifEmpty { "step-${idx + 1}" }
            val phase = s.optString("phase", "WORK").trim().uppercase(Locale.ROOT)
                .takeIf { it in setOf("WARMUP", "WORK", "RECOVERY", "COOLDOWN") } ?: "WORK"
            val name = s.optString("name", "").trim().ifEmpty {
                when (phase) {
                    "WARMUP" -> "热身阶段"
                    "RECOVERY" -> "恢复阶段"
                    "COOLDOWN" -> "冷身阶段"
                    else -> "主训练段"
                }
            }

            val cadObj = s.optJSONObject("cadenceTarget") ?: s.optJSONObject("cadence_target")
            val cadMin = cadObj?.let { TodayStatusSnapshot.optPositiveInt(it, "minRpm") ?: TodayStatusSnapshot.optPositiveInt(it, "min_rpm") }
            val cadMax = cadObj?.let { TodayStatusSnapshot.optPositiveInt(it, "maxRpm") ?: TodayStatusSnapshot.optPositiveInt(it, "max_rpm") }

            val targetObj = s.optJSONObject("target")
            val targetType = targetObj?.optString("type", "")?.trim()?.uppercase(Locale.ROOT).orEmpty()
            val unit = targetObj?.optString("unit", "%FTP")?.trim().orEmpty().ifEmpty { "%FTP" }

            var targetPower = 0.0
            var rampStart: Double? = null
            var rampEnd: Double? = null
            var modePreset: String? = "erg"

            when (targetType) {
                "FREE" -> {
                    targetPower = 0.0
                    modePreset = "free_ride"
                }
                "FIXED" -> {
                    targetPower = targetObj?.let { toFtpRatio(it, "value", unit, baselineFtpWatts) } ?: 0.65
                }
                "RAMP" -> {
                    val st = targetObj?.let { toFtpRatio(it, "start", unit, baselineFtpWatts) } ?: 0.55
                    val en = targetObj?.let { toFtpRatio(it, "end", unit, baselineFtpWatts) } ?: st
                    rampStart = st
                    rampEnd = en
                    targetPower = (st + en) / 2.0
                }
                "RANGE" -> {
                    val mn = targetObj?.let { toFtpRatio(it, "min", unit, baselineFtpWatts) } ?: 0.65
                    val mx = targetObj?.let { toFtpRatio(it, "max", unit, baselineFtpWatts) } ?: mn
                    targetPower = clampRatio((mn + mx) / 2.0)
                }
                "ZONE" -> {
                    val fromZ = targetObj?.optInt("from", 2)?.coerceIn(1, 7) ?: 2
                    val toZ = targetObj?.optInt("to", fromZ)?.coerceIn(1, 7) ?: fromZ
                    val fromR = ZONE_FTP_MIDPOINTS[fromZ] ?: 0.65
                    val toR = ZONE_FTP_MIDPOINTS[toZ] ?: fromR
                    targetPower = clampRatio((fromR + toR) / 2.0)
                }
                else -> {
                    // Fallback for direct fraction fields if present
                    val direct = TodayStatusSnapshot.optFiniteDouble(s, "targetPowerFraction")
                    if (direct != null && direct > 0.0) {
                        targetPower = clampRatio(direct)
                    } else {
                        targetPower = 0.0
                        modePreset = "free_ride"
                    }
                }
            }

            out.add(
                CatalogWorkoutStep(
                    id = id,
                    name = name,
                    durationSeconds = dur,
                    targetPowerFraction = targetPower,
                    rampStartFraction = rampStart,
                    rampEndFraction = rampEnd,
                    modePreset = modePreset,
                    phase = phase,
                    cadenceMinRpm = cadMin,
                    cadenceMaxRpm = cadMax,
                ),
            )
        }
        return out
    }

    private fun computeStepMetrics(steps: List<CatalogWorkoutStep>): ComputedStepMetrics? {
        if (steps.isEmpty()) return null
        var totalSeconds = 0
        var weightedPow4 = 0.0
        val zoneSeconds = IntArray(8)
        for (st in steps) {
            val dur = st.durationSeconds.coerceAtLeast(1)
            val meanRatio = when {
                st.modePreset == "free_ride" && st.targetPowerFraction <= 0.0 -> 0.55
                st.rampStartFraction != null && st.rampEndFraction != null ->
                    (st.rampStartFraction + st.rampEndFraction) / 2.0
                st.targetPowerFraction > 0.0 -> st.targetPowerFraction
                else -> 0.55
            }
            totalSeconds += dur
            weightedPow4 += dur * meanRatio.pow(4.0)
            val z = zoneForRatio(meanRatio)
            if (st.phase == "WORK" || steps.none { it.phase == "WORK" }) {
                zoneSeconds[z] += dur
            }
        }
        if (totalSeconds <= 0) return null
        val intensityFactor = ((weightedPow4 / totalSeconds).pow(0.25) * 100.0).roundToInt() / 100.0
        val estimatedLoad = ((totalSeconds / 3600.0) * intensityFactor * intensityFactor * 100.0)
            .roundToInt()
            .coerceAtLeast(1)
        var bestZone = zoneForRatio(intensityFactor)
        var bestDur = -1
        for (z in 1..7) {
            if (zoneSeconds[z] > bestDur) {
                bestDur = zoneSeconds[z]
                bestZone = z
            }
        }
        return ComputedStepMetrics(
            durationSeconds = totalSeconds,
            intensityFactor = intensityFactor,
            estimatedLoad = estimatedLoad,
            primaryZone = bestZone,
        )
    }

    private fun zoneForRatio(ratio: Double): Int = when {
        ratio < 0.56 -> 1
        ratio < 0.76 -> 2
        ratio < 0.90 -> 3
        ratio < 1.05 -> 4
        ratio < 1.20 -> 5
        ratio < 1.50 -> 6
        else -> 7
    }

    private fun optCleanString(obj: JSONObject?, vararg keys: String): String? {
        if (obj == null) return null
        for (k in keys) {
            if (!obj.has(k) || obj.isNull(k)) continue
            val v = obj.optString(k, "").trim()
            if (v.isNotEmpty() && !v.equals("null", ignoreCase = true)) return v
        }
        return null
    }

    fun parsePlannedWorkouts14d(
        root: JSONObject,
        todayIso: String,
        baselineFtpWatts: Int = 250,
    ): Pair<List<CloudPlannedWorkoutSummary>, Int> {
        val items = root.optJSONArray("items")
            ?: root.optJSONArray("plannedWorkouts")
            ?: root.optJSONArray("data")
            ?: JSONArray()
        val list = mutableListOf<CloudPlannedWorkoutSummary>()
        var todayRemainingLoad = 0

        for (i in 0 until items.length()) {
            val row = items.optJSONObject(i) ?: continue
            // Filter cancelled entries per Platform PlannedWorkoutEntrySchema (`cancelledAt !== null`)
            if (optCleanString(row, "cancelledAt", "cancelled_at") != null) continue
            val status = row.optString("status", "").trim().lowercase(Locale.ROOT)
            if (status in setOf("cancelled", "canceled", "deleted", "skipped")) continue

            val tpObj = row.optJSONObject("trainingPlan") ?: row.optJSONObject("training_plan")
            if (tpObj?.optString("slotStatus", "")?.trim()?.equals("SKIPPED", ignoreCase = true) == true) {
                continue
            }

            val id = optCleanString(row, "planId", "plan_id", "id") ?: continue
            val dayIso = optCleanString(row, "scheduledDay", "scheduled_day", "scheduledDate", "scheduled_date", "day", "date")
                ?: continue

            val bodyObj = row.optJSONObject("body")
            val title = optCleanString(bodyObj, "title", "name")
                ?: optCleanString(row, "title", "name")
                ?: "今日训练课程"

            val workoutId = optCleanString(
                row,
                "sourceWorkoutId",
                "source_workout_id",
                "workoutId",
                "workout_id",
                "officialWorkoutId",
            )

            val steps = parsePlannedBodySteps(bodyObj?.optJSONArray("steps"), baselineFtpWatts)
            val stepMetrics = computeStepMetrics(steps)

            val durationSec = TodayStatusSnapshot.optFiniteDouble(row, "durationMs")?.let { (it / 1000.0).roundToInt() }
                ?: TodayStatusSnapshot.optFiniteDouble(row, "duration_ms")?.let { (it / 1000.0).roundToInt() }
                ?: TodayStatusSnapshot.optFiniteDouble(row, "durationSeconds")?.roundToInt()
                ?: TodayStatusSnapshot.optFiniteDouble(row, "duration_seconds")?.roundToInt()
                ?: TodayStatusSnapshot.optFiniteDouble(row, "durationSec")?.roundToInt()
                ?: TodayStatusSnapshot.optFiniteDouble(row, "durationMin")?.let { (it * 60.0).roundToInt() }
                ?: stepMetrics?.durationSeconds
                ?: 0

            val kind = row.optString("kind", "").trim().lowercase(Locale.ROOT)
            val slotRole = tpObj?.optString("slotRole", "")?.trim()?.lowercase(Locale.ROOT).orEmpty()
            val isRestDay = kind == "rest" || slotRole == "rest" || title.contains("休息")

            val explicitLoad = TodayStatusSnapshot.optFiniteDouble(row, "estimatedLp")
                ?: TodayStatusSnapshot.optFiniteDouble(row, "plannedLoad")
                ?: TodayStatusSnapshot.optFiniteDouble(row, "targetLoad")
                ?: TodayStatusSnapshot.optFiniteDouble(row, "estimatedLoad")
                ?: TodayStatusSnapshot.optFiniteDouble(row, "trainingLoad")
                ?: TodayStatusSnapshot.optFiniteDouble(row, "load")
            val estLoad = if (isRestDay) {
                0
            } else {
                (explicitLoad?.roundToInt() ?: stepMetrics?.estimatedLoad ?: 0).coerceAtLeast(0)
            }

            val activityObj = row.optJSONObject("activity")
            val linkedActivityId = optCleanString(activityObj, "activityId", "activity_id")
                ?: optCleanString(row, "linkedActivityId", "completedActivityId", "completed_activity_id")
            val completed = status == "completed" || linkedActivityId != null

            val planLabel = tpObj?.let { tp ->
                val planTitle = optCleanString(tp, "planTitle", "plan_title")
                val weekIndex = tp.optInt("weekIndex", 0)
                val totalWeeks = tp.optInt("totalWeeks", 0)
                when {
                    !planTitle.isNullOrEmpty() && weekIndex > 0 && totalWeeks > 0 ->
                        "$planTitle · 第 $weekIndex/$totalWeeks 周"
                    !planTitle.isNullOrEmpty() -> planTitle
                    else -> null
                }
            }

            val summary = CloudPlannedWorkoutSummary(
                id = id,
                dayIso = dayIso,
                title = title,
                workoutId = workoutId,
                estimatedLoad = estLoad,
                durationSeconds = durationSec.coerceAtLeast(0),
                completed = completed,
                isRestDay = isRestDay,
                planLabel = planLabel,
                intensityFactor = stepMetrics?.intensityFactor,
                primaryZone = stepMetrics?.primaryZone,
                steps = steps,
            )
            list.add(summary)
            if (dayIso == todayIso && !completed && !isRestDay) {
                todayRemainingLoad += estLoad
            }
        }

        return list.sortedBy { it.dayIso } to todayRemainingLoad
    }

    fun classifyTrainingStatus(tsb: Double?, hrv: WellnessBaselineMetric): Triple<String, String, String> {
        if (tsb == null || !tsb.isFinite()) {
            return Triple(
                "积累基线",
                "neutral",
                "完成更多训练与恢复记录后，系统将自动生成个人体能状态与恢复区间。",
            )
        }
        val hrvLowFlag = hrv.todayValue != null &&
            hrv.normalLow60d != null &&
            hrv.todayValue < hrv.normalLow60d
        return when {
            tsb >= 10.0 && !hrvLowFlag -> Triple(
                "精力充沛",
                "ok",
                "体能储备充足、疲劳已充分消退，适合安排高质量阈值或赛段突破测试。",
            )
            tsb >= 0.0 -> Triple(
                "状态上佳",
                "ok",
                if (hrvLowFlag) {
                    "体能平衡良好，但今日 HRV 略低于个人常态区间，建议热身后根据体感微调强度。"
                } else {
                    "体能与恢复处于理想平衡区，可按今日计划稳步推进节奏或甜区训练。"
                },
            )
            tsb >= -10.0 -> Triple(
                "稳态进阶",
                "ok",
                "处于有效刺激区间，保持碳水补给与充足睡眠以稳固近期适应成果。",
            )
            tsb >= -25.0 -> Triple(
                "轻度疲劳",
                "warn",
                "近期训练负荷累积较明显，建议控制强度在有氧恢复区间并优先保证睡眠质量。",
            )
            else -> Triple(
                "深度疲劳",
                "warn",
                "当前疲劳度较高，建议安排轻松恢复骑或完整休息日，避免过度训练风险。",
            )
        }
    }

    private fun buildBaseline(
        todayValue: Double?,
        last7d: List<Double>,
        all60d: List<Double>,
    ): WellnessBaselineMetric {
        val avg7 = if (last7d.isNotEmpty()) round1(last7d.average()) else null
        val sorted = all60d.sorted()
        val (low, high) = when {
            sorted.size >= 5 -> round1(percentile(sorted, 0.10)) to round1(percentile(sorted, 0.90))
            sorted.size >= 2 -> round1(sorted.first()) to round1(sorted.last())
            else -> null to null
        }
        return WellnessBaselineMetric(
            todayValue = todayValue?.let(::round1),
            avg7d = avg7,
            normalLow60d = low,
            normalHigh60d = high,
            sampleCount60d = sorted.size,
        )
    }

    private fun percentile(sorted: List<Double>, q: Double): Double {
        if (sorted.isEmpty()) return 0.0
        val idx = ((sorted.size - 1) * q.coerceIn(0.0, 1.0))
        val lo = floor(idx).toInt().coerceIn(0, sorted.lastIndex)
        val hi = (lo + 1).coerceIn(0, sorted.lastIndex)
        val frac = idx - lo
        return sorted[lo] + (sorted[hi] - sorted[lo]) * frac
    }

    private fun round1(v: Double): Double = (v * 10.0).roundToInt() / 10.0
}

/**
 * Lightweight read-only client for Today's Status (长期体能/短期疲劳/状态平衡 + 60d HRV/RHR/Sleep + 14d Schedule)
 * with local offline disk caching (`filesDir/${Distribution.DATA}/catalog/today-status-cache.json`).
 *
 * Security invariants:
 * - Zero backend changes: consumes existing `/platform/api/v1/main/{day-training,athlete/wellness,planned-workouts}`.
 * - Strictly disables HTTP redirects, enforces bounded JSON payload limits, retries once on 401
 *   via `SingleFlightTokenRefresher`, and never writes tokens to cache or logs.
 */
class TodayStatusAndScheduleClient(
    private val tokenRefresher: SingleFlightTokenRefresher,
    private val cacheFile: File,
    private val session: (() -> Pair<String, Long>)? = null,
    httpClient: OkHttpClient = MobileOAuthClient.defaultNoRedirectHttpClient(),
    platformOrigin: String = CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN,
    private val todayProvider: () -> LocalDate = { LocalDate.now() },
    private val clockMs: () -> Long = System::currentTimeMillis,
) {
    private val normalizedOrigin: String =
        EmbeddedFetchAllowlist.normalizeAllowedOrigin(platformOrigin)
            ?: throw IllegalArgumentException("platformOrigin must be a valid HTTPS origin")

    private val client: OkHttpClient = httpClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .connectTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .callTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val _state = MutableStateFlow<TodayStatusSnapshot?>(null)
    val state: StateFlow<TodayStatusSnapshot?> = _state.asStateFlow()

    @Volatile
    private var lastSyncedAtMs: Long = 0L

    @Synchronized fun loadCachedForScope(ownerScope: String): TodayStatusSnapshot? {
        if (session != null && session.invoke().first != ownerScope) return null
        val scope = ownerScope.trim()
        if (scope.isEmpty() || !cacheFile.exists()) {
            _state.value = null
            return null
        }
        val parsed = runCatching {
            val raw = cacheFile.readText(StandardCharsets.UTF_8)
            val obj = JSONObject(raw)
            val snap = TodayStatusSnapshot.fromJson(obj, fromOfflineCache = true)
            snap?.takeIf { it.ownerScope == scope }
        }.getOrNull()
        _state.value = parsed
        return parsed
    }

    @Synchronized fun clearForLogout() {
        lastSyncedAtMs = 0L
        _state.value = null
        runCatching { if (cacheFile.exists()) cacheFile.delete() }
    }

    suspend fun refresh(
        ownerScope: String,
        force: Boolean = false,
        cooldownMs: Long = DEFAULT_COOLDOWN_MS,
    ): Result<TodayStatusSnapshot> = withContext(Dispatchers.IO) {
        val scope = ownerScope.trim()
        if (scope.isEmpty()) {
            return@withContext Result.failure(IllegalArgumentException("ownerScope required"))
        }
        val expected = session?.invoke()
        if (expected != null && expected.first != scope) return@withContext Result.failure(IllegalStateException("SESSION_CHANGED"))
        val now = clockMs()
        val cached = _state.value?.takeIf { it.ownerScope == scope } ?: loadCachedForScope(scope)
        if (!force && cached != null && !cached.fromOfflineCache && now - lastSyncedAtMs < cooldownMs) {
            return@withContext Result.success(cached)
        }

        val initialToken = acquireToken(staleToken = null)
            ?: return@withContext cached?.let { Result.success(it) }
                ?: Result.failure(IllegalStateException("UNAUTHENTICATED"))

        val today = todayProvider()
        val todayIso = today.toString()
        val wellnessFromIso = today.minusDays(59).toString()
        val plannedToIso = today.plusDays(13).toString()

        val dayTrainingUrl = "$normalizedOrigin/platform/api/v1/main/day-training?fromDay=$todayIso&toDay=$todayIso&includeActivities=false"
        val wellnessUrl = "$normalizedOrigin/platform/api/v1/main/athlete/wellness?from=$wellnessFromIso&to=$todayIso"
        val plannedUrl = "$normalizedOrigin/platform/api/v1/main/planned-workouts?from=$todayIso&to=$plannedToIso"

        val dayJson = fetchJsonWithRetry(dayTrainingUrl, initialToken, MAX_DAY_TRAINING_BYTES)
        val wellnessJson = if (cn.cyclestop.cyclekit.BuildConfig.IS_DEMO_PACK_MODE) null else fetchJsonWithRetry(wellnessUrl, initialToken, MAX_WELLNESS_BYTES)
        val plannedJson = fetchJsonWithRetry(plannedUrl, initialToken, MAX_PLANNED_BYTES)

        if (dayJson == null && wellnessJson == null && plannedJson == null) {
            return@withContext cached?.let { Result.success(it) }
                ?: Result.failure(IllegalStateException("TODAY_STATUS_UNAVAILABLE"))
        }

        val dayParsed = dayJson?.let { TodayStatusParser.parseDayTraining(it, todayIso) }
        val wellnessParsed = wellnessJson?.let { TodayStatusParser.parseWellness60d(it, today) }
        val plannedParsed = plannedJson?.let { TodayStatusParser.parsePlannedWorkouts14d(it, todayIso) }

        val effectiveCtl = dayParsed?.ctl ?: cached?.ctl
        val effectiveAtl = dayParsed?.atl ?: cached?.atl
        val effectiveTsb = dayParsed?.tsb ?: cached?.tsb
        val effectiveTsbPct = dayParsed?.tsbPercent ?: cached?.tsbPercent
        val effectiveHrv = wellnessParsed?.hrv ?: cached?.hrv ?: WellnessBaselineMetric()
        val effectiveRhr = wellnessParsed?.rhr ?: cached?.rhr ?: WellnessBaselineMetric()
        val (statusLabel, statusTone, advice) = TodayStatusParser.classifyTrainingStatus(effectiveTsb, effectiveHrv)

        val snapshot = TodayStatusSnapshot(
            ownerScope = scope,
            dayIso = todayIso,
            ctl = effectiveCtl,
            atl = effectiveAtl,
            tsb = effectiveTsb,
            tsbPercent = effectiveTsbPct,
            statusLabel = statusLabel,
            statusTone = statusTone,
            recoveryAdvice = advice,
            todayRiddenLoad = dayParsed?.todayRiddenLoad ?: cached?.todayRiddenLoad ?: 0,
            todayPlannedRemainingLoad = plannedParsed?.second ?: cached?.todayPlannedRemainingLoad ?: 0,
            hrv = effectiveHrv,
            rhr = effectiveRhr,
            sleepTodaySeconds = wellnessParsed?.sleepTodaySeconds ?: cached?.sleepTodaySeconds,
            sleep7dAvgSeconds = wellnessParsed?.sleep7dAvgSeconds ?: cached?.sleep7dAvgSeconds,
            weightKg = wellnessParsed?.latestWeightKg ?: cached?.weightKg,
            schedule14d = plannedParsed?.first ?: cached?.schedule14d ?: emptyList(),
            syncedAtEpochMs = clockMs(),
            fromOfflineCache = false,
        )

        synchronized(this@TodayStatusAndScheduleClient) {
            if (expected != session?.invoke()) return@withContext Result.failure(IllegalStateException("SESSION_CHANGED"))
            lastSyncedAtMs = snapshot.syncedAtEpochMs
            _state.value = snapshot
            persistCacheBestEffort(snapshot)
        }
        Result.success(snapshot)
    }

    private suspend fun acquireToken(staleToken: String?): String? {
        return try {
            if (staleToken != null) {
                tokenRefresher.refreshAfterUnauthorized(staleToken)
            } else {
                tokenRefresher.getValidAccessToken(forceRefresh = false)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: OAuthException) {
            null
        } catch (_: Exception) {
            null
        }
    }

    private suspend fun fetchJsonWithRetry(
        url: String,
        initialToken: String,
        maxBytes: Int,
    ): JSONObject? {
        var result = executeGetJson(url, initialToken, maxBytes)
        if (result.first == 401) {
            val rotated = acquireToken(staleToken = initialToken) ?: return null
            result = executeGetJson(url, rotated, maxBytes)
        }
        return if (result.first in 200..299) result.second else null
    }

    private fun executeGetJson(
        url: String,
        token: String,
        maxBytes: Int,
    ): Pair<Int, JSONObject?> {
        if (!TokenRedactor.isSafeHeaderToken(token)) return 0 to null
        val req = Request.Builder()
            .url(url)
            .get()
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .build()
        val resp: Response = try {
            client.newCall(req).execute()
        } catch (_: Exception) {
            return 0 to null
        }
        return resp.use { res ->
            if (res.isRedirect || res.code in 300..399) {
                return@use res.code to null
            }
            val text = readBoundedUtf8(res, maxBytes) ?: return@use res.code to null
            val json = runCatching { JSONObject(text) }.getOrNull()
            res.code to json
        }
    }

    private fun readBoundedUtf8(response: Response, maxBytes: Int): String? {
        val cl = response.header("Content-Length")?.trim()?.toLongOrNull()
        if (cl != null && cl > maxBytes.toLong()) return null
        val body = response.body ?: return null
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        var total = 0
        return try {
            body.byteStream().use { ins ->
                while (true) {
                    val n = ins.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > maxBytes) return null
                    out.write(buf, 0, n)
                }
            }
            out.toString(StandardCharsets.UTF_8.name())
        } catch (_: Exception) {
            null
        }
    }

    private fun persistCacheBestEffort(snapshot: TodayStatusSnapshot) {
        runCatching {
            cacheFile.parentFile?.mkdirs()
            val tmp = File(cacheFile.parentFile, "${cacheFile.name}.tmp")
            tmp.writeText(snapshot.toJson().toString(), StandardCharsets.UTF_8)
            if (!tmp.renameTo(cacheFile)) {
                cacheFile.writeText(snapshot.toJson().toString(), StandardCharsets.UTF_8)
                tmp.delete()
            }
        }
    }

    companion object {
        private const val REQUEST_TIMEOUT_SECONDS = 12L
        private const val DEFAULT_COOLDOWN_MS = 10_000L
        private const val MAX_DAY_TRAINING_BYTES = 64 * 1024
        private const val MAX_WELLNESS_BYTES = 128 * 1024
        private const val MAX_PLANNED_BYTES = 512 * 1024

        fun create(
            context: Context,
            tokenRefresher: SingleFlightTokenRefresher,
            httpClient: OkHttpClient,
            session: () -> Pair<String, Long>,
        ): TodayStatusAndScheduleClient {
            val cacheFile = File(context.filesDir, "${Distribution.DATA}/catalog/today-status-cache.json")
            return TodayStatusAndScheduleClient(
                tokenRefresher = tokenRefresher,
                cacheFile = cacheFile,
                httpClient = httpClient,
                platformOrigin = Distribution.API,
                session = session,
            )
        }
    }
}
