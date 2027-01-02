package cn.cyclestop.cyclekit.ui.theme

import cn.cyclestop.cyclekit.Distribution

import android.app.ActivityManager
import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.Immutable
import cn.cyclestop.cyclekit.packs.PackSelectionKey
import cn.cyclestop.cyclekit.packs.PackSelectionStore
import cn.cyclestop.cyclekit.packs.PackType
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

enum class HomeHeroArt(val storageValue: String, val labelZh: String) {
    STUDIO("studio", "日光画室"),
    OUTDOOR("outdoor", "户外冲坡"),
    ALPINE("alpine", "高山晨曦");

    fun toggled(): HomeHeroArt = when (this) {
        STUDIO -> OUTDOOR
        OUTDOOR -> STUDIO
        ALPINE -> STUDIO
    }

    companion object {
        fun fromStorageValue(raw: String?): HomeHeroArt = when {
            raw.equals("outdoor", ignoreCase = true) -> OUTDOOR
            raw.equals("alpine", ignoreCase = true) -> ALPINE
            else -> STUDIO
        }
    }
}

enum class Preferred3dQuality(val storageValue: String, val labelZh: String, val tierNumber: Int) {
    LOW("low", "低", 1),
    STANDARD("standard", "标准", 2),
    HIGH("high", "高", 3);

    companion object {
        fun fromStorageValue(raw: String?): Preferred3dQuality = when {
            raw.equals("low", ignoreCase = true) -> LOW
            raw.equals("high", ignoreCase = true) -> HIGH
            else -> STANDARD
        }
    }
}

enum class DefaultRideViewport(val storageValue: String, val labelZh: String) {
    THREE_D("3d", "3D 视图"),
    TWO_D("2d", "2D 码表");

    companion object {
        fun fromStorageValue(raw: String?): DefaultRideViewport =
            if (raw.equals("2d", ignoreCase = true)) TWO_D else THREE_D
    }
}

/**
 * 1:1 Kotlin mirror of Desktop `apps/desktop/src/shared/riderAppearance.ts`.
 * Persisted locally in [CycleKitPreferencesStore] and forwarded into the 3D ride WebView `config` message.
 */
@Immutable
data class RiderAppearanceState(
    val bodyProfileId: String = DEFAULT_BODY_PROFILE_ID,
    val kitId: String = DEFAULT_KIT_ID,
    val helmetId: String = DEFAULT_HELMET_ID,
    val shoeId: String = DEFAULT_SHOE_ID,
    val lensId: String = DEFAULT_LENS_ID,
    val sockTone: String = DEFAULT_SOCK_TONE,
    val bikeModelId: String = DEFAULT_BIKE_MODEL_ID,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("bodyProfileId", bodyProfileId)
        put("kitId", kitId)
        put("helmetId", helmetId)
        put("shoeId", shoeId)
        put("lensId", lensId)
        put("sockTone", sockTone)
        put("bikeModelId", bikeModelId)
    }

    companion object {
        const val DEFAULT_BODY_PROFILE_ID = "m2-standard"
        const val DEFAULT_KIT_ID = "c2-white"
        const val DEFAULT_HELMET_ID = "white"
        const val DEFAULT_SHOE_ID = "white"
        const val DEFAULT_LENS_ID = "dark-smoke"
        const val DEFAULT_SOCK_TONE = "white"
        const val DEFAULT_BIKE_MODEL_ID = "aero-ssr-lite"

        val VALID_BODY_PROFILE_IDS = listOf(
            "m1-climber",
            "m2-standard",
            "m3-sprinter",
            "f1-climber",
            "f2-athletic",
            "f3-tall",
        )
        val VALID_KIT_IDS = listOf(
            "c2-white",
            "pacer-cyan",
            "team-navy",
            "terracotta-red",
            "pine-green",
            "sunset-orange",
        )
        val VALID_HELMET_IDS = listOf("white", "black", "pacer-cyan")
        val VALID_SHOE_IDS = listOf("white", "black")
        val VALID_LENS_IDS = listOf("dark-smoke", "iridium-cyan", "amber-gold")
        val VALID_SOCK_TONES = listOf("white", "dark")
        val VALID_BIKE_MODEL_IDS = listOf(
            "aero-ssr-lite",
            "climbing-feather-sl",
            "endurance-roubaix-gt",
            "pacer-cyan-aero",
        )

        val DEFAULT = RiderAppearanceState()

        fun resolve(candidate: RiderAppearanceState?): RiderAppearanceState {
            if (candidate == null) return DEFAULT
            return RiderAppearanceState(
                bodyProfileId = candidate.bodyProfileId.takeIf { it in VALID_BODY_PROFILE_IDS }
                    ?: DEFAULT_BODY_PROFILE_ID,
                kitId = candidate.kitId.takeIf { it in VALID_KIT_IDS } ?: DEFAULT_KIT_ID,
                helmetId = candidate.helmetId.takeIf { it in VALID_HELMET_IDS } ?: DEFAULT_HELMET_ID,
                shoeId = candidate.shoeId.takeIf { it in VALID_SHOE_IDS } ?: DEFAULT_SHOE_ID,
                lensId = candidate.lensId.takeIf { it in VALID_LENS_IDS } ?: DEFAULT_LENS_ID,
                sockTone = candidate.sockTone.takeIf { it in VALID_SOCK_TONES } ?: DEFAULT_SOCK_TONE,
                bikeModelId = candidate.bikeModelId.takeIf { it in VALID_BIKE_MODEL_IDS }
                    ?: DEFAULT_BIKE_MODEL_ID,
            )
        }

        fun fromJsonString(raw: String?): RiderAppearanceState {
            if (raw.isNullOrBlank()) return DEFAULT
            val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return DEFAULT
            return resolve(
                RiderAppearanceState(
                    bodyProfileId = obj.optString("bodyProfileId", DEFAULT_BODY_PROFILE_ID),
                    kitId = obj.optString("kitId", DEFAULT_KIT_ID),
                    helmetId = obj.optString("helmetId", DEFAULT_HELMET_ID),
                    shoeId = obj.optString("shoeId", DEFAULT_SHOE_ID),
                    lensId = obj.optString("lensId", DEFAULT_LENS_ID),
                    sockTone = obj.optString("sockTone", DEFAULT_SOCK_TONE),
                    bikeModelId = obj.optString("bikeModelId", DEFAULT_BIKE_MODEL_ID),
                ),
            )
        }
    }
}

@Immutable
data class CycleKitPreferencesState(
    val ftpWatts: Int = CycleKitPreferencesStore.DEFAULT_FTP_WATTS,
    val riderWeightKg: Double = CycleKitPreferencesStore.DEFAULT_RIDER_WEIGHT_KG,
    val themeMode: cn.cyclestop.cyclekit.hudv2.AppThemeMode = cn.cyclestop.cyclekit.hudv2.AppThemeMode.SYSTEM,
    val darkTheme: Boolean = false,
    val heroArt: HomeHeroArt = HomeHeroArt.STUDIO,
    val favoriteWorkoutIds: Set<String> = emptySet(),
    val preferred3dQuality: Preferred3dQuality = Preferred3dQuality.STANDARD,
    val defaultViewport: DefaultRideViewport = DefaultRideViewport.THREE_D,
    val riderAppearance: RiderAppearanceState = RiderAppearanceState.DEFAULT,
    val graphics: GraphicsPreferences = GraphicsSettingsResolver.defaultPreferences(),
    val graphicsRuntime: GraphicsRuntimeSnapshot = GraphicsRuntimeSnapshot(),
    val recentRenderSummaries: List<String> = emptyList(),
    val sceneAtmospherePreferences: Map<String, String> = emptyMap(),
    val sceneRoamEnabled: Boolean = false,
)

/**
 * Pure key-value backend abstraction so `CycleKitPreferencesStore` is 100% testable in JVM unit tests.
 */
interface CycleKitPreferencesBackend {
    fun contains(key: String): Boolean
    fun getInt(key: String, defaultValue: Int): Int
    fun putInt(key: String, value: Int)
    fun getFloat(key: String, defaultValue: Float): Float
    fun putFloat(key: String, value: Float)
    fun getBoolean(key: String, defaultValue: Boolean): Boolean
    fun putBoolean(key: String, value: Boolean)
    fun getString(key: String, defaultValue: String?): String?
    fun putString(key: String, value: String)
    fun getStringSet(key: String, defaultValue: Set<String>): Set<String>
    fun putStringSet(key: String, value: Set<String>)
}

class InMemoryPreferencesBackend : CycleKitPreferencesBackend {
    private val map = LinkedHashMap<String, Any>()

    override fun contains(key: String): Boolean = map.containsKey(key)

    override fun getInt(key: String, defaultValue: Int): Int =
        (map[key] as? Int) ?: defaultValue

    override fun putInt(key: String, value: Int) {
        map[key] = value
    }

    override fun getFloat(key: String, defaultValue: Float): Float =
        (map[key] as? Float) ?: defaultValue

    override fun putFloat(key: String, value: Float) {
        map[key] = value
    }

    override fun getBoolean(key: String, defaultValue: Boolean): Boolean =
        (map[key] as? Boolean) ?: defaultValue

    override fun putBoolean(key: String, value: Boolean) {
        map[key] = value
    }

    override fun getString(key: String, defaultValue: String?): String? =
        (map[key] as? String) ?: defaultValue

    override fun putString(key: String, value: String) {
        map[key] = value
    }

    @Suppress("UNCHECKED_CAST")
    override fun getStringSet(key: String, defaultValue: Set<String>): Set<String> =
        (map[key] as? Set<String>)?.toSet() ?: defaultValue

    override fun putStringSet(key: String, value: Set<String>) {
        map[key] = value.toSet()
    }
}

private class SharedPreferencesBackend(
    private val prefs: SharedPreferences
) : CycleKitPreferencesBackend {
    override fun contains(key: String): Boolean = prefs.contains(key)
    override fun getInt(key: String, defaultValue: Int): Int = prefs.getInt(key, defaultValue)
    override fun putInt(key: String, value: Int) {
        prefs.edit().putInt(key, value).apply()
    }

    override fun getFloat(key: String, defaultValue: Float): Float = prefs.getFloat(key, defaultValue)
    override fun putFloat(key: String, value: Float) {
        prefs.edit().putFloat(key, value).apply()
    }

    override fun getBoolean(key: String, defaultValue: Boolean): Boolean = prefs.getBoolean(key, defaultValue)
    override fun putBoolean(key: String, value: Boolean) {
        prefs.edit().putBoolean(key, value).apply()
    }

    override fun getString(key: String, defaultValue: String?): String? = prefs.getString(key, defaultValue)
    override fun putString(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }

    override fun getStringSet(key: String, defaultValue: Set<String>): Set<String> =
        prefs.getStringSet(key, defaultValue)?.toSet() ?: defaultValue

    override fun putStringSet(key: String, value: Set<String>) {
        prefs.edit().putStringSet(key, value.toSet()).apply()
    }
}

/**
 * Local SharedPreferences-backed store for rider preferences (FTP, weight, theme, hero art,
 * favorite workouts, 3D quality/viewport, and rider garage appearance).
 * Strictly non-secret UI/training preferences; credentials stay in `TokenVault`.
 */
class CycleKitPreferencesStore(
    private val backend: CycleKitPreferencesBackend,
    private val resolvedAutoPreset: BaseGraphicsPreset = BaseGraphicsPreset.STANDARD,
) : PackSelectionStore {
    private val _state = MutableStateFlow(readState())
    val state: StateFlow<CycleKitPreferencesState> = _state.asStateFlow()

    private fun readState(): CycleKitPreferencesState {
        val rawFtp = backend.getInt(KEY_FTP_WATTS, DEFAULT_FTP_WATTS)
        val rawWeight = backend.getFloat(KEY_RIDER_WEIGHT_KG, DEFAULT_RIDER_WEIGHT_KG.toFloat()).toDouble()
        val rawThemeMode = backend.getString(KEY_THEME_MODE, null)
        val legacyDarkExplicit: Boolean? = if (backend.contains(KEY_DARK_THEME)) {
            backend.getBoolean(KEY_DARK_THEME, false)
        } else {
            null
        }
        val themeMode = cn.cyclestop.cyclekit.hudv2.AppThemeMode.fromStorageValue(
            raw = rawThemeMode,
            legacyDarkTheme = if (rawThemeMode == null) legacyDarkExplicit else null,
        )
        val dark = when (themeMode) {
            cn.cyclestop.cyclekit.hudv2.AppThemeMode.DARK -> true
            cn.cyclestop.cyclekit.hudv2.AppThemeMode.LIGHT -> false
            cn.cyclestop.cyclekit.hudv2.AppThemeMode.SYSTEM -> legacyDarkExplicit ?: false
        }
        val heroArt = HomeHeroArt.fromStorageValue(backend.getString(KEY_HERO_ART, HomeHeroArt.STUDIO.storageValue))
        val favorites = backend.getStringSet(KEY_FAVORITE_WORKOUTS, emptySet())
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .toSet()
        val rawLegacyQuality = backend.getString(KEY_PREFERRED_3D_QUALITY, null)
        val quality = Preferred3dQuality.fromStorageValue(
            rawLegacyQuality ?: Preferred3dQuality.STANDARD.storageValue,
        )
        val viewport = DefaultRideViewport.fromStorageValue(
            backend.getString(KEY_DEFAULT_VIEWPORT, DefaultRideViewport.THREE_D.storageValue),
        )
        val appearance = RiderAppearanceState.fromJsonString(
            backend.getString(KEY_RIDER_APPEARANCE_JSON, null),
        )
        val graphics = GraphicsPreferences.fromJsonString(
            raw = backend.getString(KEY_GRAPHICS_JSON, null),
            legacyQuality = if (rawLegacyQuality != null) quality else null,
            resolvedAutoPreset = resolvedAutoPreset,
        )
        val graphicsRuntime = GraphicsRuntimeSnapshot.fromJsonString(
            raw = backend.getString(KEY_GRAPHICS_RUNTIME_JSON, null),
            resolvedAutoPreset = resolvedAutoPreset,
        )
        val recentSummaries = parseRecentRenderSummaries(
            backend.getString(KEY_RECENT_RENDER_SUMMARIES_JSON, null),
        )
        val sceneAtmospheres = parseSceneAtmospherePreferences(
            backend.getString(KEY_SCENE_ATMOSPHERE_PREFERENCES_JSON, null),
        )
        val sceneRoamEnabled = backend.getBoolean(KEY_SCENE_ROAM_ENABLED, false)

        return CycleKitPreferencesState(
            ftpWatts = clampFtpWatts(rawFtp),
            riderWeightKg = clampRiderWeightKg(rawWeight),
            themeMode = themeMode,
            darkTheme = dark,
            heroArt = heroArt,
            favoriteWorkoutIds = favorites,
            preferred3dQuality = quality,
            defaultViewport = viewport,
            riderAppearance = appearance,
            graphics = graphics,
            graphicsRuntime = graphicsRuntime,
            recentRenderSummaries = recentSummaries,
            sceneAtmospherePreferences = sceneAtmospheres,
            sceneRoamEnabled = sceneRoamEnabled,
        )
    }

    fun setFtpWatts(watts: Int): Int {
        val clamped = clampFtpWatts(watts)
        backend.putInt(KEY_FTP_WATTS, clamped)
        _state.update { it.copy(ftpWatts = clamped) }
        return clamped
    }

    fun setRiderWeightKg(weightKg: Double): Double {
        val clamped = clampRiderWeightKg(weightKg)
        backend.putFloat(KEY_RIDER_WEIGHT_KG, clamped.toFloat())
        _state.update { it.copy(riderWeightKg = clamped) }
        return clamped
    }

    fun setThemeMode(mode: cn.cyclestop.cyclekit.hudv2.AppThemeMode, systemIsDark: Boolean = _state.value.darkTheme) {
        backend.putString(KEY_THEME_MODE, mode.wireValue)
        val resolved = mode.resolveIsDark(systemIsDark)
        backend.putBoolean(KEY_DARK_THEME, resolved)
        _state.update { it.copy(themeMode = mode, darkTheme = resolved) }
    }

    fun setDarkTheme(dark: Boolean) {
        val mode = if (dark) cn.cyclestop.cyclekit.hudv2.AppThemeMode.DARK else cn.cyclestop.cyclekit.hudv2.AppThemeMode.LIGHT
        backend.putString(KEY_THEME_MODE, mode.wireValue)
        backend.putBoolean(KEY_DARK_THEME, dark)
        _state.update { it.copy(themeMode = mode, darkTheme = dark) }
    }

    fun toggleDarkTheme(): Boolean {
        val next = !_state.value.darkTheme
        setDarkTheme(next)
        return next
    }

    fun setHeroArt(art: HomeHeroArt) {
        backend.putString(KEY_HERO_ART, art.storageValue)
        _state.update { it.copy(heroArt = art) }
    }

    fun toggleHeroArt(): HomeHeroArt {
        val next = _state.value.heroArt.toggled()
        setHeroArt(next)
        return next
    }

    fun setPreferred3dQuality(quality: Preferred3dQuality) {
        backend.putString(KEY_PREFERRED_3D_QUALITY, quality.storageValue)
        val nextPreset = when (quality) {
            Preferred3dQuality.LOW -> GraphicsPreset.LOW
            Preferred3dQuality.STANDARD -> GraphicsPreset.STANDARD
            Preferred3dQuality.HIGH -> GraphicsPreset.HIGH
        }
        val nextGraphics = GraphicsSettingsResolver.applyPresetSelection(
            current = _state.value.graphics,
            next = nextPreset,
            resolvedAutoPreset = _state.value.graphicsRuntime.resolvedAutoPreset,
        )
        backend.putString(KEY_GRAPHICS_JSON, nextGraphics.toJsonString())
        _state.update { it.copy(preferred3dQuality = quality, graphics = nextGraphics) }
    }

    fun setGraphics(graphics: GraphicsPreferences): GraphicsPreferences {
        backend.putString(KEY_GRAPHICS_JSON, graphics.toJsonString())
        val mappedQuality = when (
            GraphicsSettingsResolver.activeBasePreset(graphics, _state.value.graphicsRuntime.resolvedAutoPreset)
        ) {
            BaseGraphicsPreset.LOW -> Preferred3dQuality.LOW
            BaseGraphicsPreset.STANDARD -> Preferred3dQuality.STANDARD
            BaseGraphicsPreset.HIGH -> Preferred3dQuality.HIGH
        }
        backend.putString(KEY_PREFERRED_3D_QUALITY, mappedQuality.storageValue)
        _state.update { it.copy(graphics = graphics, preferred3dQuality = mappedQuality) }
        return graphics
    }

    fun setGraphicsRuntime(snapshot: GraphicsRuntimeSnapshot) {
        // P2-02: Only persist non-live snapshots (`last_trial` / `none`) to SharedPreferences; live stays in memory.
        if (snapshot.snapshotType != GraphicsSnapshotType.LIVE) {
            backend.putString(KEY_GRAPHICS_RUNTIME_JSON, snapshot.copy(sessionActive = false).toJsonString())
        }
        _state.update { it.copy(graphicsRuntime = snapshot) }
    }

    fun recordRenderSummary(summaryJson: String) {
        val sanitized = GraphicsSettingsResolver.sanitizeRenderSummaryJson(summaryJson) ?: return
        val serialized = sanitized.toString()
        val next = (_state.value.recentRenderSummaries + serialized).takeLast(MAX_RECENT_RENDER_SUMMARIES).toMutableList()
        while (next.isNotEmpty() && JSONArray(next).toString().toByteArray(Charsets.UTF_8).size > MAX_RENDER_SUMMARIES_BYTES) {
            next.removeAt(0)
        }
        val arr = JSONArray()
        next.forEach { arr.put(it) }
        backend.putString(KEY_RECENT_RENDER_SUMMARIES_JSON, arr.toString())
        _state.update { it.copy(recentRenderSummaries = next.toList()) }
    }

    fun setDefaultViewport(viewport: DefaultRideViewport) {
        backend.putString(KEY_DEFAULT_VIEWPORT, viewport.storageValue)
        _state.update { it.copy(defaultViewport = viewport) }
    }

    fun setRiderAppearance(appearance: RiderAppearanceState): RiderAppearanceState {
        val resolved = RiderAppearanceState.resolve(appearance)
        backend.putString(KEY_RIDER_APPEARANCE_JSON, resolved.toJson().toString())
        _state.update { it.copy(riderAppearance = resolved) }
        return resolved
    }

    fun toggleFavoriteWorkout(workoutId: String): Boolean {
        val normalized = workoutId.trim()
        if (normalized.isEmpty()) return false
        var nowFavorite = false
        _state.update { prev ->
            val next = prev.favoriteWorkoutIds.toMutableSet()
            if (next.contains(normalized)) {
                next.remove(normalized)
                nowFavorite = false
            } else {
                next.add(normalized)
                nowFavorite = true
            }
            backend.putStringSet(KEY_FAVORITE_WORKOUTS, next)
            prev.copy(favoriteWorkoutIds = next.toSet())
        }
        return nowFavorite
    }

    fun isFavoriteWorkout(workoutId: String): Boolean =
        _state.value.favoriteWorkoutIds.contains(workoutId.trim())

    fun setSceneRoamEnabled(enabled: Boolean) {
        backend.putBoolean(KEY_SCENE_ROAM_ENABLED, enabled)
        _state.update { it.copy(sceneRoamEnabled = enabled) }
    }

    fun setSceneAtmospherePreference(worldOrSegmentId: String?, presetId: String) {
        val canonical = cn.cyclestop.cyclekit.viewport.SceneWeatherCatalog.canonicalWorldKey(worldOrSegmentId)
            ?: worldOrSegmentId?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
            ?: return
        val normalizedPreset = presetId.trim().lowercase().takeIf { it.isNotEmpty() } ?: return
        _state.update { prev ->
            if (prev.sceneAtmospherePreferences[canonical] == normalizedPreset) return@update prev
            val next = prev.sceneAtmospherePreferences.toMutableMap()
            next[canonical] = normalizedPreset
            val obj = JSONObject()
            next.forEach { (k, v) -> obj.put(k, v) }
            backend.putString(KEY_SCENE_ATMOSPHERE_PREFERENCES_JSON, obj.toString())
            prev.copy(sceneAtmospherePreferences = next.toMap())
        }
    }

    override fun getSelection(type: PackType): PackSelectionKey? {
        val raw = backend.getString(packSelectionPrefKey(type), null) ?: return null
        if (raw.isBlank()) return null
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        return PackSelectionKey.fromJson(obj)
    }

    override fun setSelection(type: PackType, key: PackSelectionKey?) {
        backend.putString(packSelectionPrefKey(type), key?.toJson()?.toString().orEmpty())
    }

    override fun getSkinSlotSelection(isDarkSlot: Boolean): PackSelectionKey? {
        val key = if (isDarkSlot) KEY_SKIN_SLOT_DARK else KEY_SKIN_SLOT_LIGHT
        val raw = backend.getString(key, null) ?: return null
        if (raw.isBlank()) return null
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        return PackSelectionKey.fromJson(obj)
    }

    override fun setSkinSlotSelection(isDarkSlot: Boolean, key: PackSelectionKey?) {
        val prefKey = if (isDarkSlot) KEY_SKIN_SLOT_DARK else KEY_SKIN_SLOT_LIGHT
        backend.putString(prefKey, key?.toJson()?.toString().orEmpty())
    }

    private fun packSelectionPrefKey(type: PackType): String =
        "${KEY_PACK_SELECTION_PREFIX}${type.wireValue}"

    companion object {
        private const val PREFS_NAME = Distribution.PREFS
        private const val KEY_PACK_SELECTION_PREFIX = "open_pack_selection_"
        private const val KEY_SKIN_SLOT_LIGHT = "open_pack_skin_slot_light"
        private const val KEY_SKIN_SLOT_DARK = "open_pack_skin_slot_dark"
        private const val KEY_FTP_WATTS = "ftp_watts"
        private const val KEY_RIDER_WEIGHT_KG = "rider_weight_kg"
        private const val KEY_THEME_MODE = "theme_mode"
        private const val KEY_DARK_THEME = "dark_theme"
        private const val KEY_HERO_ART = "home_hero_art"
        private const val KEY_FAVORITE_WORKOUTS = "favorite_workout_ids"
        private const val KEY_PREFERRED_3D_QUALITY = "preferred_3d_quality"
        private const val KEY_DEFAULT_VIEWPORT = "default_ride_viewport"
        private const val KEY_RIDER_APPEARANCE_JSON = "rider_appearance_json"
        private const val KEY_GRAPHICS_JSON = "graphics_json"
        private const val KEY_GRAPHICS_RUNTIME_JSON = "graphics_runtime_json"
        private const val KEY_RECENT_RENDER_SUMMARIES_JSON = "recent_render_summaries_json"
        private const val KEY_SCENE_ATMOSPHERE_PREFERENCES_JSON = "scene_atmosphere_preferences_json"
        private const val KEY_SCENE_ROAM_ENABLED = "scene_roam_enabled"
        private const val MAX_RECENT_RENDER_SUMMARIES = 5
        private const val MAX_RENDER_SUMMARIES_BYTES = 24 * 1024

        private fun parseSceneAtmospherePreferences(raw: String?): Map<String, String> {
            if (raw.isNullOrBlank()) return emptyMap()
            return runCatching {
                val obj = JSONObject(raw)
                val out = LinkedHashMap<String, String>()
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next().trim().lowercase()
                    val v = obj.optString(k, "").trim().lowercase()
                    if (k.isNotEmpty() && v.isNotEmpty()) out[k] = v
                }
                out.toMap()
            }.getOrDefault(emptyMap())
        }

        private fun parseRecentRenderSummaries(raw: String?): List<String> {
            if (raw.isNullOrBlank()) return emptyList()
            return runCatching {
                val arr = JSONArray(raw)
                buildList {
                    for (i in 0 until arr.length()) {
                        val item = arr.optString(i, "").trim()
                        if (item.isNotEmpty()) add(item)
                    }
                }.takeLast(MAX_RECENT_RENDER_SUMMARIES)
            }.getOrDefault(emptyList())
        }

        const val DEFAULT_FTP_WATTS = 250
        const val MIN_FTP_WATTS = 80
        const val MAX_FTP_WATTS = 500

        const val DEFAULT_RIDER_WEIGHT_KG = 70.0
        const val MIN_RIDER_WEIGHT_KG = 35.0
        const val MAX_RIDER_WEIGHT_KG = 150.0

        fun clampFtpWatts(watts: Int): Int = watts.coerceIn(MIN_FTP_WATTS, MAX_FTP_WATTS)

        fun clampRiderWeightKg(weightKg: Double): Double {
            val safe = if (weightKg.isFinite()) weightKg else DEFAULT_RIDER_WEIGHT_KG
            val clamped = safe.coerceIn(MIN_RIDER_WEIGHT_KG, MAX_RIDER_WEIGHT_KG)
            return (clamped * 10.0).roundToInt() / 10.0
        }

        internal fun storageName(ownerScope: String?): String {
            if (ownerScope == null || ownerScope == "guest") return PREFS_NAME
            require(cn.cyclestop.cyclekit.auth.MobileAccountController.isValidOwnerScope(ownerScope))
            return "${PREFS_NAME}_${ownerScope.substringAfter(':')}"
        }

        fun create(context: Context, ownerScope: String? = null): CycleKitPreferencesStore {
            val appCtx = context.applicationContext
            val prefs = appCtx.getSharedPreferences(storageName(ownerScope), Context.MODE_PRIVATE)
            val deviceMaxPixels = runCatching {
                val am = appCtx.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                val memInfo = ActivityManager.MemoryInfo()
                am?.getMemoryInfo(memInfo)
                val gb = memInfo.totalMem.toDouble() / (1024.0 * 1024.0 * 1024.0)
                when {
                    gb <= 0.0 -> GraphicsSettingsResolver.MOBILE_BALANCED_MAX_PIXELS
                    gb <= 4.5 -> GraphicsSettingsResolver.MOBILE_POWER_SAVER_MAX_PIXELS
                    gb <= 6.5 -> GraphicsSettingsResolver.MOBILE_BALANCED_MAX_PIXELS
                    else -> GraphicsSettingsResolver.MOBILE_CRISP_MAX_PIXELS
                }
            }.getOrDefault(GraphicsSettingsResolver.MOBILE_BALANCED_MAX_PIXELS)
            val autoPreset = GraphicsSettingsResolver.defaultAutoPresetForMaxPixels(deviceMaxPixels)
            return CycleKitPreferencesStore(
                backend = SharedPreferencesBackend(prefs),
                resolvedAutoPreset = autoPreset,
            )
        }
    }
}
