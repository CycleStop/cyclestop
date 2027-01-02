package cn.cyclestop.cyclekit.packs

import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.text.Normalizer
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/**
 * Pure-Kotlin on-device asset pack validator (zero Python dependency).
 *
 * Enforces `spec/asset-packs/v0.1`:
 * - Canonical `packDigest` byte-identical to `tools/packctl/src/packctl/digest.py`
 * - Strict path traversal, case-collision, NFC/NFD, nested archive, and executable/font rejection
 * - Anti-self-certification of official status (rejects self-declared official fields/files)
 * - Schema version `0.1.0`, `engineApi` range containing `1.0.0`, read-only capability whitelist
 * - Per-domain safety guardrails (Scene geo/coords/budget, Rider skeleton DAG/drivetrain/LOD,
 *   Skin WCAG 4.5/3 + wet-hand touch targets + protected surfaces + system fonts,
 *   HUD read-only 7-field whitelist + <=10Hz + tabular-nums + zero-blur scrim + safetyTopLayer)
 */
object OpenPackValidator {

    const val SUPPORTED_SPEC_MAJOR = 0
    const val SUPPORTED_SPEC_MINOR = 1
    const val SUPPORTED_SPEC_MAX_PATCH = 0
    val SUPPORTED_SPEC_MINORS = setOf(1, 2)
    val SUPPORTED_HOST_ENGINE_API = Triple(1, 0, 0)
    const val SKIN_V2_HERO_MAX_BYTES = 1_572_864L // 1.5 MiB
    const val SKIN_V2_HERO_MAX_EDGE_PX = 2048
    val SKIN_V2_HERO_MEDIA_TYPES = setOf("image/webp", "image/jpeg")

    private val PACK_ID_RE = Regex("^[a-z][a-z0-9-]{1,31}(\\.[a-z0-9][a-z0-9-]{0,31}){1,5}$")
    private val SEMVER_RE = Regex("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$")
    private val ENGINE_API_RE = Regex("^>=(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\s+<(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$")
    private val SAFE_REL_PATH_RE = Regex("^[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$")
    private val SHA256_HEX_RE = Regex("^[0-9a-f]{64}$")
    private val HTTPS_URL_RE = Regex("^https://[A-Za-z0-9.-]+(?::[0-9]+)?(?:/[^\\s]*)?$")
    private val COLOR_VALUE_RE = Regex(
        "^(?:#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?|rgba\\(\\s*(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})\\s*,\\s*(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})\\s*,\\s*(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})\\s*,\\s*(?:0|1|0\\.[0-9]{1,4})\\s*\\))$"
    )
    private val HEX_RGB_RE = Regex("^#[0-9A-Fa-f]{6}$")
    private val TOKEN_KEY_RE = Regex("^(window|surface|text|accent|border|status|chart|zone|control)\\.[a-z][a-zA-Z0-9._-]{0,48}$")

    private val FORBIDDEN_ARCHIVE_EXTS = setOf(
        "zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz", "zst"
    )
    private val FORBIDDEN_EXECUTABLE_OR_FONT_EXTS = setOf(
        "js", "mjs", "cjs", "ts", "tsx", "jsx", "html", "htm", "css", "svg",
        "wasm", "so", "dll", "dylib", "exe", "sh", "bat", "py", "glsl", "wgsl",
        "ttf", "otf", "woff", "woff2", "ttc"
    )
    private val ALLOWED_MANIFEST_KEYS = setOf(
        "schemaVersion", "type", "id", "version", "engineApi", "name", "description",
        "entry", "targetZone", "capabilities", "license", "author", "contributors",
        "homepage", "repository", "contributionNote", "files", "rights"
    )
    private val SELF_CERT_KEYS = setOf(
        "official", "isOfficial", "officialVerified", "certified", "trustSource",
        "officialEvidence", "trustLedger", "releaseTrustVerified", "officialBadge"
    )
    private val ALLOWED_CAPABILITIES_BY_TYPE: Map<PackType, Set<String>> = mapOf(
        PackType.SCENE to setOf("scene.render.v1", "scene.route.v1"),
        PackType.RIDER to setOf("rider.render.v1", "rider.avatar.v1"),
        PackType.SKIN to setOf("skin.tokens.v1", "skin.artwork.v2"),
        PackType.HUD to setOf("hud.read.v1", "hud.primitives.v2"),
    )
    private val REQUIRED_RIDER_BONES = setOf(
        "pelvis", "spine", "head",
        "leftArm", "leftHand", "rightArm", "rightHand",
        "leftLeg", "leftFoot", "rightLeg", "rightFoot"
    )
    private val ALLOWED_SYSTEM_FONT_ROLES = setOf(
        "system-sans", "system-ui", "system-rounded", "system-serif", "system-mono"
    )
    val ALLOWED_HUD_TELEMETRY_FIELDS = setOf(
        "elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01", "speedKmh"
    )
    private val ALLOWED_HUD_WIDGET_KINDS = setOf("number", "ring", "bar", "label")
    private val HUD_V2_FALLBACK_ALLOWLIST: Map<String, Set<String>> = mapOf(
        "display-number" to setOf("number"),
        "arc-gauge" to setOf("ring"),
        "diagonal-bar" to setOf("bar"),
        "inclinometer" to setOf("number"),
        "sparkline" to setOf("bar", "number"),
    )
    private val HUD_V2_BIND_ALLOWLIST: Map<String, Set<String>> = mapOf(
        "display-number" to ALLOWED_HUD_TELEMETRY_FIELDS,
        "arc-gauge" to setOf("powerW", "cadenceRpm", "speedKmh"),
        "diagonal-bar" to setOf("speedKmh", "powerW", "cadenceRpm", "progress01"),
        "inclinometer" to setOf("gradePct"),
        "sparkline" to setOf("heartRateBpm", "powerW", "speedKmh"),
    )
    private val HUD_V2_SWEEP_ALLOWLIST = setOf(180, 224, 243, 270)
    private val FORBIDDEN_LEGACY_TERMS = listOf(
        "t" + "s" + "s",
        "c" + "t" + "l",
        "a" + "t" + "l",
        "t" + "s" + "b",
        "n" + "p",
    )
    private val FORBIDDEN_EMBEDDED_PAYLOAD_PATTERNS = listOf(
        Regex("data:[a-zA-Z0-9.+_-]+/[a-zA-Z0-9.+_-]+;base64,", RegexOption.IGNORE_CASE),
        Regex("<\\s*script\\b", RegexOption.IGNORE_CASE),
        Regex("<\\s*svg\\b", RegexOption.IGNORE_CASE),
        Regex("javascript:", RegexOption.IGNORE_CASE),
    )

    sealed class ValidationOutcome<out T> {
        data class Valid<T>(val value: T) : ValidationOutcome<T>()
        data class Invalid(val code: String, val message: String) : ValidationOutcome<Nothing>()
    }

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    /**
     * Canonical packDigest matching `tools/packctl/src/packctl/digest.py`:
     * `sha256("cyclestop-asset-pack-v0.1\nmanifest:" + sha256Hex(canonicalManifestUtf8) + "\n" + sorted file lines)`.
     */
    fun computePackDigest(manifestJson: JSONObject, fileDigests: Map<String, String>): String {
        val canonicalManifest = canonicalJsonString(manifestJson).toByteArray(StandardCharsets.UTF_8)
        val manifestHash = sha256Hex(canonicalManifest)
        val md = MessageDigest.getInstance("SHA-256")
        md.update("cyclestop-asset-pack-v0.1\n".toByteArray(StandardCharsets.UTF_8))
        md.update("manifest:".toByteArray(StandardCharsets.UTF_8))
        md.update(manifestHash.toByteArray(StandardCharsets.US_ASCII))
        md.update("\n".toByteArray(StandardCharsets.UTF_8))
        for (relPath in fileDigests.keys.sorted()) {
            val line = "file:$relPath:${fileDigests.getValue(relPath)}\n"
            md.update(line.toByteArray(StandardCharsets.UTF_8))
        }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        return "sha256:$hex"
    }

    /**
     * Deterministic compact JSON serializer matching Python's
     * `json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)`.
     */
    fun canonicalJsonString(value: Any?): String = buildString {
        appendCanonicalJson(this, value)
    }

    private fun appendCanonicalJson(sb: StringBuilder, value: Any?) {
        when (value) {
            null, JSONObject.NULL -> sb.append("null")
            is Boolean -> sb.append(if (value) "true" else "false")
            is Int, is Long, is Short, is Byte -> sb.append(value.toString())
            is Double -> {
                if (!value.isFinite()) throw IllegalArgumentException("Non-finite double in JSON")
                sb.append(formatCanonicalDouble(value))
            }
            is Float -> {
                val d = value.toDouble()
                if (!d.isFinite()) throw IllegalArgumentException("Non-finite float in JSON")
                sb.append(formatCanonicalDouble(d))
            }
            is Number -> sb.append(value.toString())
            is String -> appendEscapedJsonString(sb, value)
            is JSONObject -> {
                sb.append('{')
                val sortedKeys = buildList {
                    val it = value.keys()
                    while (it.hasNext()) add(it.next())
                }.sorted()
                sortedKeys.forEachIndexed { idx, key ->
                    if (idx > 0) sb.append(',')
                    appendEscapedJsonString(sb, key)
                    sb.append(':')
                    appendCanonicalJson(sb, value.get(key))
                }
                sb.append('}')
            }
            is JSONArray -> {
                sb.append('[')
                for (i in 0 until value.length()) {
                    if (i > 0) sb.append(',')
                    appendCanonicalJson(sb, value.get(i))
                }
                sb.append(']')
            }
            else -> appendEscapedJsonString(sb, value.toString())
        }
    }

    private fun formatCanonicalDouble(d: Double): String {
        if (d == 0.0) return "0.0"
        return d.toString()
    }

    private fun appendEscapedJsonString(sb: StringBuilder, s: String) {
        sb.append('"')
        for (ch in s) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append(String.format(Locale.US, "\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
    }

    val allowedManifestFileMaxBytes: Long = 1L * 1024L * 1024L // 1 MiB ceiling for manifest.json
    const val MAX_PACK_FILE_COUNT: Int = 1024

    fun maxUnpackedBytesForType(type: PackType, allowSkinV2Artwork: Boolean = false): Long = when (type) {
        PackType.SCENE -> 64L * 1024L * 1024L
        PackType.RIDER -> 24L * 1024L * 1024L
        PackType.SKIN -> if (allowSkinV2Artwork) 3L * 1024L * 1024L else 1L * 1024L * 1024L
        PackType.HUD -> 1L * 1024L * 1024L
    }

    /**
     * Strict JSON duplicate-key scanner (spec §3.2 #2: duplicate keys forbidden).
     * `org.json.JSONObject` silently overwrites duplicate keys, so we scan raw UTF-8 JSON first.
     */
    fun hasDuplicateJsonKeys(raw: String): Boolean {
        val n = raw.length
        var i = 0

        fun skipWs() {
            while (i < n && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n')) i++
        }

        fun readString(): String? {
            if (i >= n || raw[i] != '"') return null
            i++
            val sb = StringBuilder()
            while (i < n) {
                val c = raw[i++]
                when (c) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        if (i >= n) return null
                        when (val esc = raw[i++]) {
                            '"', '\\', '/' -> sb.append(esc)
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (i + 4 > n) return null
                                val code = raw.substring(i, i + 4).toIntOrNull(16) ?: return null
                                sb.append(code.toChar())
                                i += 4
                            }
                            else -> return null
                        }
                    }
                    else -> sb.append(c)
                }
            }
            return null
        }

        fun scanValue(): Boolean {
            skipWs()
            if (i >= n) return false
            return when (raw[i]) {
                '{' -> {
                    i++
                    skipWs()
                    val seen = HashSet<String>()
                    if (i < n && raw[i] == '}') {
                        i++
                        return false
                    }
                    while (i < n) {
                        skipWs()
                        val key = readString() ?: return false
                        if (!seen.add(key)) return true
                        skipWs()
                        if (i >= n || raw[i] != ':') return false
                        i++
                        if (scanValue()) return true
                        skipWs()
                        if (i < n && raw[i] == ',') {
                            i++
                        } else if (i < n && raw[i] == '}') {
                            i++
                            return false
                        } else {
                            return false
                        }
                    }
                    false
                }
                '[' -> {
                    i++
                    skipWs()
                    if (i < n && raw[i] == ']') {
                        i++
                        return false
                    }
                    while (i < n) {
                        if (scanValue()) return true
                        skipWs()
                        if (i < n && raw[i] == ',') {
                            i++
                        } else if (i < n && raw[i] == ']') {
                            i++
                            return false
                        } else {
                            return false
                        }
                    }
                    false
                }
                '"' -> {
                    readString()
                    false
                }
                else -> {
                    while (i < n && raw[i] !in charArrayOf(',', '}', ']', ' ', '\t', '\r', '\n')) i++
                    false
                }
            }
        }

        return scanValue()
    }

    /**
     * Validates a v2 non-geographic scene segment JSON (`open-packs/segments/<segmentId>.json`):
     * - Must have matching id, supported version/revision, valid non-empty contentHash,
     *   `hasRealGeoPath == false` (no real geographic coordinates), and NO forged `worldBinding`.
     */
    fun validateOpenPackSegmentPayload(
        rawSegmentJson: String,
        expectedSegmentId: String,
    ): ValidationOutcome<JSONObject> {
        if (hasDuplicateJsonKeys(rawSegmentJson)) {
            return ValidationOutcome.Invalid("SEGMENT_DUPLICATE_JSON_KEY", "赛段 JSON 包含重复键: $expectedSegmentId")
        }
        val obj = runCatching { JSONObject(rawSegmentJson) }.getOrNull()
            ?: return ValidationOutcome.Invalid("SEGMENT_JSON_PARSE_ERROR", "赛段 JSON 解析失败: $expectedSegmentId")
        val id = obj.optString("id", "").trim()
        if (id != expectedSegmentId) {
            return ValidationOutcome.Invalid(
                "SEGMENT_ID_MISMATCH",
                "赛段文件 ID '$id' 与索引声明 '$expectedSegmentId' 不一致"
            )
        }
        val schemaVer = obj.optInt("schemaVersion", 2)
        val revision = obj.optInt("revision", 1)
        if (schemaVer !in 1..2 || revision < 1) {
            return ValidationOutcome.Invalid(
                "SEGMENT_VERSION_UNSUPPORTED",
                "赛段版本不受支持 (schemaVersion=$schemaVer, revision=$revision)"
            )
        }
        val worldBinding = obj.optJSONObject("worldBinding")
        if (worldBinding != null && worldBinding.optString("worldId", "").isNotBlank()) {
            return ValidationOutcome.Invalid(
                "SEGMENT_FORGED_WORLD_BINDING",
                "开放示范赛段禁止伪造官方 worldBinding: ${worldBinding.optString("worldId")}"
            )
        }
        val geoFlag = obj.optBoolean("hasRealGeoPath", false) ||
            (obj.optJSONObject("geo")?.optBoolean("hasRealGeoPath", false) == true)
        if (geoFlag) {
            return ValidationOutcome.Invalid(
                "SEGMENT_GEO_PATH_FORBIDDEN",
                "开放赛段禁止声明真实地理轨迹 (hasRealGeoPath=true)"
            )
        }
        val contentHash = obj.optString("contentHash", "").trim()
        val hashHex = contentHash.removePrefix("sha256:")
        if (!SHA256_HEX_RE.matches(hashHex)) {
            return ValidationOutcome.Invalid(
                "SEGMENT_INVALID_CONTENT_HASH",
                "赛段缺少合法 SHA-256 contentHash: $expectedSegmentId"
            )
        }
        val metrics = obj.optJSONObject("metrics")
        val distM = metrics?.optDouble("distanceMeters", Double.NaN) ?: Double.NaN
        if (!distM.isFinite() || distM < 10.0) {
            return ValidationOutcome.Invalid("SEGMENT_INVALID_DISTANCE", "赛段距离非法: $expectedSegmentId")
        }
        val grid = obj.optJSONObject("profileGrid")
        val yArr = grid?.optJSONArray("yAltitudeMeters")
        val gArr = grid?.optJSONArray("gradePercent")
        if (yArr == null || gArr == null || yArr.length() < 2 || gArr.length() < 2) {
            return ValidationOutcome.Invalid("SEGMENT_MISSING_PROFILE_GRID", "赛段缺少高程/坡度网格: $expectedSegmentId")
        }
        return ValidationOutcome.Valid(obj)
    }

    fun isSafePackRelativePath(rawPath: String): Boolean {
        if (rawPath.isBlank()) return false
        if (rawPath.startsWith("/") || rawPath.contains('\\') || rawPath.contains('\u0000')) return false
        if (rawPath.length >= 2 && rawPath[1] == ':') return false
        if (rawPath.any { it.code < 0x20 || it.code == 0x7F }) return false
        if (!SAFE_REL_PATH_RE.matches(rawPath)) return false
        val segments = rawPath.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." || it.contains("..") }) return false
        val ext = rawPath.substringAfterLast('.', "").lowercase(Locale.ROOT)
        if (ext in FORBIDDEN_ARCHIVE_EXTS || ext in FORBIDDEN_EXECUTABLE_OR_FONT_EXTS) return false
        return true
    }

    fun parseSchemaMinor(version: String): Int? {
        val parts = version.split('.')
        if (parts.size != 3) return null
        val major = parts[0].toIntOrNull() ?: return null
        val minor = parts[1].toIntOrNull() ?: return null
        val patch = parts[2].toIntOrNull() ?: return null
        if (major != SUPPORTED_SPEC_MAJOR || minor !in SUPPORTED_SPEC_MINORS || patch !in 0..SUPPORTED_SPEC_MAX_PATCH) {
            return null
        }
        return minor
    }

    fun isSupportedSchemaVersion(version: String): Boolean = parseSchemaMinor(version) != null

    fun isCompatibleEngineApi(range: String): Boolean {
        val match = ENGINE_API_RE.matchEntire(range.trim()) ?: return false
        val lower = Triple(
            match.groupValues[1].toInt(),
            match.groupValues[2].toInt(),
            match.groupValues[3].toInt(),
        )
        val upper = Triple(
            match.groupValues[4].toInt(),
            match.groupValues[5].toInt(),
            match.groupValues[6].toInt(),
        )
        if (compareSemver(lower, upper) >= 0) return false
        return compareSemver(SUPPORTED_HOST_ENGINE_API, lower) >= 0 &&
            compareSemver(SUPPORTED_HOST_ENGINE_API, upper) < 0
    }

    private fun compareSemver(a: Triple<Int, Int, Int>, b: Triple<Int, Int, Int>): Int {
        if (a.first != b.first) return a.first.compareTo(b.first)
        if (a.second != b.second) return a.second.compareTo(b.second)
        return a.third.compareTo(b.third)
    }

    fun hasForbiddenArchiveMagic(bytes: ByteArray): Boolean {
        if (bytes.size >= 4 &&
            bytes[0] == 0x50.toByte() && bytes[1] == 0x4B.toByte() &&
            (bytes[2] == 0x03.toByte() || bytes[2] == 0x05.toByte() || bytes[2] == 0x07.toByte())
        ) return true // ZIP
        if (bytes.size >= 2 && bytes[0] == 0x1F.toByte() && bytes[1] == 0x8B.toByte()) return true // GZIP
        if (bytes.size >= 6 &&
            bytes[0] == 0x37.toByte() && bytes[1] == 0x7A.toByte() &&
            bytes[2] == 0xBC.toByte() && bytes[3] == 0xAF.toByte() &&
            bytes[4] == 0x27.toByte() && bytes[5] == 0x1C.toByte()
        ) return true // 7z
        return false
    }

    fun validateManifestJson(
        manifestObj: JSONObject,
        expectedType: PackType? = null,
    ): ValidationOutcome<PackManifest> {
        val keys = manifestObj.keys().asSequence().toSet()
        val selfCertHit = keys.firstOrNull { it in SELF_CERT_KEYS }
        if (selfCertHit != null) {
            return ValidationOutcome.Invalid(
                "SELF_CERTIFICATION_FORBIDDEN",
                "清单禁止自标官方身份或内嵌自证字段: $selfCertHit"
            )
        }
        val unknownKey = keys.firstOrNull { it !in ALLOWED_MANIFEST_KEYS }
        if (unknownKey != null) {
            return ValidationOutcome.Invalid(
                "MANIFEST_UNKNOWN_KEY",
                "清单包含未定义字段: $unknownKey"
            )
        }

        val schemaVersion = manifestObj.optString("schemaVersion", "").trim()
        if (!isSupportedSchemaVersion(schemaVersion)) {
            return ValidationOutcome.Invalid(
                "UNSUPPORTED_SCHEMA_VERSION",
                "不支持的规范版本: $schemaVersion（当前支持 0.1.0）"
            )
        }

        val type = PackType.fromWireValue(manifestObj.optString("type", ""))
            ?: return ValidationOutcome.Invalid("INVALID_PACK_TYPE", "无效的资产包类型")
        if (expectedType != null && type != expectedType) {
            return ValidationOutcome.Invalid(
                "PACK_TYPE_MISMATCH",
                "资产包类型不匹配: 期望 ${expectedType.wireValue}，实际 ${type.wireValue}"
            )
        }

        val id = manifestObj.optString("id", "").trim()
        if (!PACK_ID_RE.matches(id)) {
            return ValidationOutcome.Invalid("INVALID_PACK_ID", "无效的反向域名 packId: $id")
        }

        val version = manifestObj.optString("version", "").trim()
        if (!SEMVER_RE.matches(version)) {
            return ValidationOutcome.Invalid("INVALID_PACK_VERSION", "无效的语义版本: $version")
        }

        val engineApi = manifestObj.optString("engineApi", "").trim()
        if (!isCompatibleEngineApi(engineApi)) {
            return ValidationOutcome.Invalid(
                "INCOMPATIBLE_ENGINE_API",
                "资产包 engineApi '$engineApi' 与当前宿主引擎 API 1.0.0 不兼容"
            )
        }

        val entry = manifestObj.optString("entry", "").trim()
        if (entry != type.entryFileName) {
            return ValidationOutcome.Invalid(
                "INVALID_ENTRY_FILE",
                "入口文件 '$entry' 与类型 ${type.wireValue} 要求 '${type.entryFileName}' 不一致"
            )
        }

        val name = parseLocalizedText(manifestObj.optJSONObject("name"))
            ?: return ValidationOutcome.Invalid("INVALID_NAME", "缺少有效的 name 字段")
        val description = if (manifestObj.has("description") && !manifestObj.isNull("description")) {
            parseLocalizedText(manifestObj.optJSONObject("description"))
                ?: return ValidationOutcome.Invalid("INVALID_DESCRIPTION", "description 字段格式无效")
        } else null

        val targetZone = manifestObj.optString("targetZone", "").trim().takeIf { it.isNotEmpty() }
        if (targetZone != null && targetZone != "community" && targetZone != "official-candidate") {
            return ValidationOutcome.Invalid("INVALID_TARGET_ZONE", "非法的 targetZone: $targetZone")
        }

        val capsArr = manifestObj.optJSONArray("capabilities")
            ?: return ValidationOutcome.Invalid("MISSING_CAPABILITIES", "缺少 capabilities 白名单")
        if (capsArr.length() == 0 || capsArr.length() > 4) {
            return ValidationOutcome.Invalid("INVALID_CAPABILITIES_COUNT", "capabilities 数量必须在 1..4 之间")
        }
        val allowedCaps = ALLOWED_CAPABILITIES_BY_TYPE.getValue(type)
        val caps = LinkedHashSet<String>()
        for (i in 0 until capsArr.length()) {
            val cap = capsArr.optString(i, "").trim()
            if (cap !in allowedCaps) {
                return ValidationOutcome.Invalid(
                    "FORBIDDEN_CAPABILITY",
                    "声明了越权或不支持的能力 '$cap'"
                )
            }
            if (!caps.add(cap)) {
                return ValidationOutcome.Invalid("DUPLICATE_CAPABILITY", "重复声明能力: $cap")
            }
        }

        val license = manifestObj.optString("license", "").trim()
        if (license.length < 2 || license.isBlank()) {
            return ValidationOutcome.Invalid("INVALID_LICENSE", "缺少有效的 SPDX 许可声明")
        }

        val authorObj = manifestObj.optJSONObject("author")
            ?: return ValidationOutcome.Invalid("MISSING_AUTHOR", "缺少必填 author 署名")
        val authorName = authorObj.optString("name", "").trim()
        if (authorName.isEmpty()) {
            return ValidationOutcome.Invalid("BLANK_AUTHOR_NAME", "author.name 禁止为空白")
        }
        val authorHomepage = parseOptionalHttpsUrl(authorObj, "homepage")
            ?: return ValidationOutcome.Invalid("INVALID_AUTHOR_HOMEPAGE", "author.homepage 必须是合法 HTTPS URL")
        val authorRepo = parseOptionalHttpsUrl(authorObj, "repository")
            ?: return ValidationOutcome.Invalid("INVALID_AUTHOR_REPOSITORY", "author.repository 必须是合法 HTTPS URL")
        val author = PackAuthor(
            name = authorName,
            id = authorObj.optString("id", "").trim().takeIf { it.isNotEmpty() },
            role = authorObj.optString("role", "").trim().takeIf { it.isNotEmpty() },
            homepage = authorHomepage.ifEmpty { null },
            repository = authorRepo.ifEmpty { null },
        )

        val contribArr = manifestObj.optJSONArray("contributors")
            ?: return ValidationOutcome.Invalid("MISSING_CONTRIBUTORS", "缺少必填 contributors 数组")
        val contributors = mutableListOf<PackContributor>()
        for (i in 0 until contribArr.length()) {
            val cObj = contribArr.optJSONObject(i)
                ?: return ValidationOutcome.Invalid("INVALID_CONTRIBUTOR", "contributors[$i] 非对象")
            val cName = cObj.optString("name", "").trim()
            val cRole = cObj.optString("role", "").trim()
            if (cName.isEmpty() || cRole.isEmpty()) {
                return ValidationOutcome.Invalid("BLANK_CONTRIBUTOR", "contributors[$i] 的 name 和 role 不能为空")
            }
            val cHome = parseOptionalHttpsUrl(cObj, "homepage")
                ?: return ValidationOutcome.Invalid("INVALID_CONTRIBUTOR_URL", "contributors[$i].homepage 非法")
            val cRepo = parseOptionalHttpsUrl(cObj, "repository")
                ?: return ValidationOutcome.Invalid("INVALID_CONTRIBUTOR_URL", "contributors[$i].repository 非法")
            val cNote = if (cObj.has("contributionNote") && !cObj.isNull("contributionNote")) {
                cObj.optString("contributionNote", "").trim().takeIf { it.isNotEmpty() }
                    ?: return ValidationOutcome.Invalid("BLANK_CONTRIBUTION_NOTE", "contributors[$i].contributionNote 不能为空白")
            } else null
            contributors.add(
                PackContributor(
                    name = cName,
                    role = cRole,
                    id = cObj.optString("id", "").trim().takeIf { it.isNotEmpty() },
                    homepage = cHome.ifEmpty { null },
                    repository = cRepo.ifEmpty { null },
                    contributionNote = cNote,
                )
            )
        }

        val homepage = parseOptionalHttpsUrl(manifestObj, "homepage")
            ?: return ValidationOutcome.Invalid("INVALID_HOMEPAGE", "manifest.homepage 必须是合法 HTTPS URL")
        val repository = parseOptionalHttpsUrl(manifestObj, "repository")
            ?: return ValidationOutcome.Invalid("INVALID_REPOSITORY", "manifest.repository 必须是合法 HTTPS URL")
        val contributionNote = if (manifestObj.has("contributionNote") && !manifestObj.isNull("contributionNote")) {
            manifestObj.optString("contributionNote", "").trim().takeIf { it.isNotEmpty() && it.length <= 500 }
                ?: return ValidationOutcome.Invalid("INVALID_CONTRIBUTION_NOTE", "contributionNote 不可为空白或超过 500 字")
        } else null

        val rightsArr = manifestObj.optJSONArray("rights")
            ?: return ValidationOutcome.Invalid("MISSING_RIGHTS", "缺少必填 rights 权利表")
        if (rightsArr.length() == 0) {
            return ValidationOutcome.Invalid("EMPTY_RIGHTS", "rights 权利表不能为空")
        }
        val rightsList = mutableListOf<PackRightsRecord>()
        val rightIds = HashSet<String>()
        for (i in 0 until rightsArr.length()) {
            val rObj = rightsArr.optJSONObject(i)
                ?: return ValidationOutcome.Invalid("INVALID_RIGHTS_ENTRY", "rights[$i] 非对象")
            val rId = rObj.optString("id", "").trim()
            val rSource = rObj.optString("source", "").trim()
            val rHolder = rObj.optString("holder", "").trim()
            val rLic = rObj.optString("license", "").trim()
            val rScope = rObj.optString("redistributionScope", "").trim()
            if (rId.isEmpty() || rHolder.isEmpty() || rLic.isEmpty() ||
                rSource !in setOf("original", "third-party", "adapted") ||
                rScope !in setOf("open-source-tree", "community-distribution", "official-curated", "workshop-separate")
            ) {
                return ValidationOutcome.Invalid("INVALID_RIGHTS_FIELDS", "rights[$i] 字段不完整或非法")
            }
            if (!rightIds.add(rId)) {
                return ValidationOutcome.Invalid("DUPLICATE_RIGHTS_ID", "重复的 rights.id: $rId")
            }
            rightsList.add(
                PackRightsRecord(
                    id = rId,
                    source = rSource,
                    holder = rHolder,
                    license = rLic,
                    redistributionScope = rScope,
                    sourceVersion = rObj.optString("sourceVersion", "").trim().takeIf { it.isNotEmpty() },
                    sourceUrl = rObj.optString("sourceUrl", "").trim().takeIf { it.isNotEmpty() },
                    licenseTextPath = rObj.optString("licenseTextPath", "").trim().takeIf { it.isNotEmpty() },
                    proofRef = rObj.optString("proofRef", "").trim().takeIf { it.isNotEmpty() },
                    modifications = rObj.optString("modifications", "").trim().takeIf { it.isNotEmpty() },
                    attributionText = rObj.optString("attributionText", "").trim().takeIf { it.isNotEmpty() },
                )
            )
        }

        val filesArr = manifestObj.optJSONArray("files")
            ?: return ValidationOutcome.Invalid("MISSING_FILES", "缺少 files 文件清单")
        if (filesArr.length() == 0 || filesArr.length() > 1024) {
            return ValidationOutcome.Invalid("INVALID_FILES_COUNT", "files 文件数必须在 1..1024 之间")
        }
        val files = mutableListOf<PackFileEntry>()
        val foldedPaths = HashSet<String>()
        var hasEntryFile = false
        for (i in 0 until filesArr.length()) {
            val fObj = filesArr.optJSONObject(i)
                ?: return ValidationOutcome.Invalid("INVALID_FILE_ENTRY", "files[$i] 非对象")
            val fPath = fObj.optString("path", "").trim()
            if (!isSafePackRelativePath(fPath) || fPath == "manifest.json") {
                return ValidationOutcome.Invalid("UNSAFE_FILE_PATH", "非法或禁止的文件路径: $fPath")
            }
            val folded = Normalizer.normalize(fPath, Normalizer.Form.NFC).lowercase(Locale.ROOT)
            if (!foldedPaths.add(folded)) {
                return ValidationOutcome.Invalid("PATH_COLLISION", "检测到大小写或 Unicode 路径冲突: $fPath")
            }
            val lowerName = fPath.lowercase(Locale.ROOT)
            if (lowerName.contains("official-evidence") || lowerName.contains("trust-ledger")) {
                return ValidationOutcome.Invalid("SELF_EVIDENCE_FILE_FORBIDDEN", "禁止在包内附带官方证据或信任账本文件: $fPath")
            }
            val mediaType = fObj.optString("mediaType", "").trim()
            val bytes = fObj.optLong("bytes", -1L)
            val sha256 = fObj.optString("sha256", "").trim()
            val rightsRef = fObj.optString("rights", "").trim()
            if (bytes < 0L || !SHA256_HEX_RE.matches(sha256) || rightsRef !in rightIds) {
                return ValidationOutcome.Invalid("INVALID_FILE_METADATA", "files[$i] ($fPath) 元数据或 rights 引用非法")
            }
            if (fPath == entry) hasEntryFile = true
            files.add(
                PackFileEntry(
                    path = fPath,
                    mediaType = mediaType,
                    bytes = bytes,
                    sha256 = sha256,
                    rights = rightsRef,
                )
            )
        }
        if (!hasEntryFile) {
            return ValidationOutcome.Invalid("MISSING_ENTRY_IN_FILES", "files[] 未声明入口文件 $entry")
        }

        return ValidationOutcome.Valid(
            PackManifest(
                schemaVersion = schemaVersion,
                type = type,
                id = id,
                version = version,
                engineApi = engineApi,
                name = name,
                description = description,
                entry = entry,
                targetZone = targetZone,
                capabilities = caps.toList(),
                license = license,
                author = author,
                contributors = contributors,
                homepage = homepage.ifEmpty { null },
                repository = repository.ifEmpty { null },
                contributionNote = contributionNote,
                files = files,
                rights = rightsList,
            )
        )
    }

    fun validateSceneEntry(entryObj: JSONObject): ValidationOutcome<ScenePackEntry> {
        val raw = entryObj.toString()
        if (containsForbiddenPayload(raw)) {
            return ValidationOutcome.Invalid("SCENE_FORBIDDEN_PAYLOAD", "scene.json 包含禁止的内嵌脚本或 Data URI")
        }
        val schemaVersion = entryObj.optString("schemaVersion", "").trim()
        if (!isSupportedSchemaVersion(schemaVersion)) {
            return ValidationOutcome.Invalid("SCENE_SCHEMA_UNSUPPORTED", "不支持的 scene schemaVersion: $schemaVersion")
        }
        val coord = entryObj.optJSONObject("coordinateSystem")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_COORDS", "缺少 coordinateSystem")
        if (coord.optString("mode") != "local-relative" ||
            coord.optString("handedness") != "right-handed" ||
            coord.optString("upAxis") != "Y" ||
            !coord.optBoolean("originZeroed", false) ||
            coord.optString("distanceUnit") != "mm" ||
            coord.optString("elevationUnit") != "mm" ||
            coord.optString("headingUnit") != "urad" ||
            coord.optString("gradeUnit") != "bps"
        ) {
            return ValidationOutcome.Invalid("SCENE_INVALID_COORDS", "coordinateSystem 不符合局部右手相对坐标规范")
        }

        val geo = entryObj.optJSONObject("geoCompliance")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_GEO_COMPLIANCE", "缺少 geoCompliance 声明")
        if (!geo.optBoolean("relativeCoordinatesOnly", false) ||
            !geo.optBoolean("containsNoBordersOrAdminDivisions", false) ||
            !geo.optBoolean("containsNoSensitiveLocations", false) ||
            !geo.optBoolean("containsNoUnredactedAerialImagery", false) ||
            !geo.optBoolean("fitPositionlessOutput", false)
        ) {
            return ValidationOutcome.Invalid("SCENE_GEO_COMPLIANCE_FAILED", "场景未通过地理合规硬门槛声明")
        }

        val world = entryObj.optJSONObject("world")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_WORLD", "缺少 world 定义")
        val worldId = world.optString("id", "").trim()
        val worldName = parseLocalizedText(world.optJSONObject("name"))
            ?: return ValidationOutcome.Invalid("SCENE_INVALID_WORLD_NAME", "缺少有效的 world.name")
        val defaultWeatherId = world.optString("defaultWeatherId", "").trim()
        if (worldId.isEmpty() || defaultWeatherId.isEmpty()) {
            return ValidationOutcome.Invalid("SCENE_INVALID_WORLD", "world.id 或 defaultWeatherId 为空")
        }

        val weatherArr = entryObj.optJSONArray("weatherVariants")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_WEATHER", "缺少 weatherVariants")
        if (weatherArr.length() == 0) {
            return ValidationOutcome.Invalid("SCENE_EMPTY_WEATHER", "weatherVariants 不能为空")
        }
        val weatherVariants = mutableListOf<SceneWeatherVariant>()
        for (i in 0 until weatherArr.length()) {
            val w = weatherArr.optJSONObject(i) ?: continue
            val modifiesPhysics = w.optBoolean("modifiesPhysics", true)
            if (modifiesPhysics) {
                return ValidationOutcome.Invalid("SCENE_WEATHER_MODIFIES_PHYSICS", "天气变体禁止修改骑行物理")
            }
            weatherVariants.add(
                SceneWeatherVariant(
                    id = w.optString("id", "").trim(),
                    preset = w.optString("preset", "").trim(),
                    modifiesPhysics = false,
                    sunElevationDeg = w.optDouble("sunElevationDeg", Double.NaN).takeIf { it.isFinite() },
                    fogDensity = w.optDouble("fogDensity", Double.NaN).takeIf { it.isFinite() },
                )
            )
        }
        if (weatherVariants.none { it.id == defaultWeatherId }) {
            return ValidationOutcome.Invalid("SCENE_DEFAULT_WEATHER_MISSING", "defaultWeatherId 未在 weatherVariants 中声明")
        }

        val segmentsArr = entryObj.optJSONArray("segments")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_SEGMENTS", "缺少 segments")
        if (segmentsArr.length() == 0) {
            return ValidationOutcome.Invalid("SCENE_EMPTY_SEGMENTS", "segments 不能为空")
        }
        val segments = mutableListOf<SceneSegmentDescriptor>()
        for (i in 0 until segmentsArr.length()) {
            val s = segmentsArr.optJSONObject(i)
                ?: return ValidationOutcome.Invalid("SCENE_INVALID_SEGMENT", "segments[$i] 非对象")
            val segId = s.optString("id", "").trim()
            val segName = parseLocalizedText(s.optJSONObject("name"))
                ?: return ValidationOutcome.Invalid("SCENE_INVALID_SEGMENT_NAME", "segments[$i] 缺少 name")
            val startMm = s.optLong("startDistanceMm", -1L)
            val endMm = s.optLong("endDistanceMm", -1L)
            if (segId.isEmpty() || startMm != 0L || endMm < 10_000L) {
                return ValidationOutcome.Invalid("SCENE_INVALID_SEGMENT_RANGE", "赛段里程范围非法: $segId")
            }
            val samplesArr = s.optJSONArray("samples")
                ?: return ValidationOutcome.Invalid("SCENE_MISSING_SAMPLES", "赛段缺少 samples")
            if (samplesArr.length() < 2) {
                return ValidationOutcome.Invalid("SCENE_TOO_FEW_SAMPLES", "赛段采样点不足 2 个")
            }
            val samples = mutableListOf<SceneRouteSample>()
            var prevDist = -1L
            for (j in 0 until samplesArr.length()) {
                val p = samplesArr.optJSONObject(j)
                    ?: return ValidationOutcome.Invalid("SCENE_INVALID_SAMPLE", "采样点[$j] 非对象")
                val dist = p.optLong("distanceMm", -1L)
                if (dist < 0L || dist <= prevDist) {
                    return ValidationOutcome.Invalid("SCENE_NON_MONOTONIC_SAMPLES", "赛段里程必须严格单调递增")
                }
                if (j == 0 && dist != 0L) {
                    return ValidationOutcome.Invalid("SCENE_ORIGIN_NOT_ZERO", "赛段起点里程必须为 0")
                }
                prevDist = dist
                samples.add(
                    SceneRouteSample(
                        distanceMm = dist,
                        elevationMm = p.optLong("elevationMm", 0L),
                        headingUrad = p.optInt("headingUrad", 0),
                        gradeBps = p.optInt("gradeBps", 0),
                    )
                )
            }
            val sections = buildList {
                val secArr = s.optJSONArray("sections")
                if (secArr != null) {
                    for (k in 0 until secArr.length()) {
                        val sec = secArr.optJSONObject(k) ?: continue
                        add(
                            SceneSegmentSection(
                                id = sec.optString("id", "sec-$k"),
                                startDistanceMm = sec.optLong("startDistanceMm", 0L),
                                endDistanceMm = sec.optLong("endDistanceMm", endMm),
                                surface = sec.optString("surface", "asphalt"),
                            )
                        )
                    }
                }
            }
            segments.add(
                SceneSegmentDescriptor(
                    id = segId,
                    name = segName,
                    topology = s.optString("topology", "one-way"),
                    startDistanceMm = startMm,
                    endDistanceMm = endMm,
                    totalAscentMm = s.optLong("totalAscentMm", 0L).coerceAtLeast(0L),
                    maxGradeBps = s.optInt("maxGradeBps", 0),
                    interpolation = s.optString("interpolation", "linear"),
                    allowReverse = s.optBoolean("allowReverse", false),
                    sections = sections,
                    samples = samples,
                )
            )
        }

        val budget = entryObj.optJSONObject("budget")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_BUDGET", "缺少 budget 预算声明")
        val budgetTier = budget.optString("budgetTier", "")
        val maxTex = budget.optInt("maxTextureEdgePx", 9999)
        val drawCalls = budget.optInt("mobileVisibleDrawCalls", 9999)
        val vram = budget.optDouble("decodedVramMiB", 9999.0)
        val tris = budget.optInt("mobileVisibleTriangles", 999999)
        val triLimit = if (budgetTier == "mobile-high") 250_000 else 150_000
        if (budgetTier !in setOf("mobile-standard", "mobile-high") ||
            maxTex !in 1..2048 ||
            drawCalls !in 0..200 ||
            !vram.isFinite() || vram < 0.0 || vram > 128.0 ||
            tris !in 0..triLimit ||
            !budget.optBoolean("obeysHostCanvasPixelBudget", false)
        ) {
            return ValidationOutcome.Invalid("SCENE_BUDGET_EXCEEDED", "场景资源超出移动端安全性能预算")
        }

        val preview = entryObj.optJSONObject("preview")
            ?: return ValidationOutcome.Invalid("SCENE_MISSING_PREVIEW", "缺少 preview 声明")
        val thumbPath = preview.optString("thumbnailPath", "").trim()
        if (!isSafePackRelativePath(thumbPath)) {
            return ValidationOutcome.Invalid("SCENE_INVALID_THUMBNAIL", "非法的 preview.thumbnailPath: $thumbPath")
        }

        return ValidationOutcome.Valid(
            ScenePackEntry(
                schemaVersion = schemaVersion,
                worldId = worldId,
                worldName = worldName,
                defaultWeatherId = defaultWeatherId,
                syntheticDemoOnly = world.optBoolean("syntheticDemoOnly", false),
                segments = segments,
                weatherVariants = weatherVariants,
                previewThumbnailPath = thumbPath,
                budgetTier = budgetTier,
                maxTextureEdgePx = maxTex,
                mobileVisibleDrawCalls = drawCalls,
                decodedVramMiB = vram,
                mobileVisibleTriangles = tris,
            )
        )
    }

    fun validateRiderEntry(entryObj: JSONObject): ValidationOutcome<RiderPackEntry> {
        val raw = entryObj.toString()
        if (containsForbiddenPayload(raw)) {
            return ValidationOutcome.Invalid("RIDER_FORBIDDEN_PAYLOAD", "rider.json 包含禁止的内嵌脚本或 Data URI")
        }
        val schemaVersion = entryObj.optString("schemaVersion", "").trim()
        if (!isSupportedSchemaVersion(schemaVersion)) {
            return ValidationOutcome.Invalid("RIDER_SCHEMA_UNSUPPORTED", "不支持的 rider schemaVersion: $schemaVersion")
        }
        val units = entryObj.optJSONObject("units")
            ?: return ValidationOutcome.Invalid("RIDER_MISSING_UNITS", "缺少 units")
        if (units.optString("lengthUnit") != "meter" ||
            units.optString("upAxis") != "Y" ||
            units.optString("forwardAxis") != "+Z"
        ) {
            return ValidationOutcome.Invalid("RIDER_INVALID_UNITS", "车手单位必须为 meter / Y-up / +Z-forward")
        }

        val skeletonTier = entryObj.optString("skeletonTier", "")
        val maxBones = when (skeletonTier) {
            "standard" -> 80
            "high" -> 120
            else -> return ValidationOutcome.Invalid("RIDER_INVALID_SKELETON_TIER", "非法 skeletonTier: $skeletonTier")
        }
        val bonesArr = entryObj.optJSONArray("bones")
            ?: return ValidationOutcome.Invalid("RIDER_MISSING_BONES", "缺少 bones")
        if (bonesArr.length() < 11 || bonesArr.length() > maxBones) {
            return ValidationOutcome.Invalid("RIDER_BONE_COUNT_OUT_OF_RANGE", "骨骼数量超出档位上限 ($maxBones)")
        }
        val bones = mutableListOf<RiderBoneDescriptor>()
        var rootCount = 0
        for (i in 0 until bonesArr.length()) {
            val b = bonesArr.optJSONObject(i) ?: return ValidationOutcome.Invalid("RIDER_INVALID_BONE", "bones[$i] 非对象")
            val bId = b.optString("id", "").trim()
            val parentIdx = b.optInt("parentIndex", -2)
            if (bId.isEmpty() || parentIdx < -1 || parentIdx >= bonesArr.length() || parentIdx == i) {
                return ValidationOutcome.Invalid("RIDER_INVALID_BONE_PARENT", "非法骨骼父索引: $bId -> $parentIdx")
            }
            if (parentIdx == -1) rootCount += 1
            val quat = b.optJSONArray("localRotationQuat")
            if (quat == null || quat.length() != 4 || (0 until 4).any { !quat.optDouble(it, Double.NaN).isFinite() }) {
                return ValidationOutcome.Invalid("RIDER_INVALID_QUAT", "骨骼四元数非法: $bId")
            }
            bones.add(RiderBoneDescriptor(id = bId, parentIndex = parentIdx))
        }
        if (rootCount != 1) {
            return ValidationOutcome.Invalid("RIDER_INVALID_ROOT_COUNT", "骨架必须有且仅有 1 个根节点，当前=$rootCount")
        }
        val boneIds = bones.map { it.id }.toSet()
        val missingCoreBone = REQUIRED_RIDER_BONES.firstOrNull { it !in boneIds }
        if (missingCoreBone != null) {
            return ValidationOutcome.Invalid("RIDER_MISSING_CORE_BONE", "缺少核心骨骼: $missingCoreBone")
        }
        // DAG cycle check
        for (i in bones.indices) {
            var cur = i
            var steps = 0
            while (cur != -1) {
                if (steps++ > bones.size) {
                    return ValidationOutcome.Invalid("RIDER_SKELETON_CYCLE", "骨架存在非法环路")
                }
                cur = bones[cur].parentIndex
            }
        }

        val anchors = entryObj.optJSONObject("frameAnchors")
            ?: return ValidationOutcome.Invalid("RIDER_MISSING_ANCHORS", "缺少 frameAnchors")
        val requiredAnchors = listOf("saddle", "stem", "frontAxle", "rearAxle", "crank", "leftPedal", "rightPedal")
        for (anchor in requiredAnchors) {
            val vec = anchors.optJSONArray(anchor)
            if (vec == null || vec.length() != 3) {
                return ValidationOutcome.Invalid("RIDER_MISSING_ANCHOR", "缺少车架锚点: $anchor")
            }
        }
        if (!anchors.optBoolean("drivetrainOwnedByHost", false)) {
            return ValidationOutcome.Invalid("RIDER_DRIVETRAIN_NOT_HOST_OWNED", "传动与速度必须由宿主控制")
        }
        val wheelRadius = anchors.optDouble("visualWheelRadiusM", Double.NaN)
        if (!wheelRadius.isFinite() || wheelRadius !in 0.25..0.42) {
            return ValidationOutcome.Invalid("RIDER_INVALID_WHEEL_RADIUS", "visualWheelRadiusM 超出合理范围")
        }

        val concurrency = entryObj.optJSONObject("concurrency")
            ?: return ValidationOutcome.Invalid("RIDER_MISSING_CONCURRENCY", "缺少 concurrency 声明")
        val sixSupported = concurrency.optBoolean("sixRiderSupported", false)
        val allowDowngrade = concurrency.optBoolean("allowHostNonSelfDowngrade", false)
        val lodsArr = entryObj.optJSONArray("lods") ?: JSONArray()
        if (!sixSupported || (lodsArr.length() == 0 && !allowDowngrade)) {
            return ValidationOutcome.Invalid("RIDER_CONCURRENCY_UNSUPPORTED", "6 人并发须至少提供 1 级 LOD 或允许宿主降级")
        }

        val budget = entryObj.optJSONObject("budget")
            ?: return ValidationOutcome.Invalid("RIDER_MISSING_BUDGET", "缺少 budget")
        val drawCalls = budget.optInt("singleRiderDrawCalls", 99)
        val maxTex = budget.optInt("maxTextureEdgePx", 9999)
        if (drawCalls !in 1..20 || maxTex !in 1..2048) {
            return ValidationOutcome.Invalid("RIDER_BUDGET_EXCEEDED", "车手绘制预算超限")
        }

        val bodyProfiles = buildList {
            val arr = entryObj.optJSONArray("bodyProfiles") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val bp = arr.optJSONObject(i) ?: continue
                val h = bp.optJSONArray("heightRangeM")
                val s = bp.optJSONArray("shoulderWidthRangeM")
                if (h != null && h.length() == 2 && s != null && s.length() == 2) {
                    add(
                        RiderBodyProfileDescriptor(
                            id = bp.optString("id", "default"),
                            heightRangeM = h.optDouble(0, 1.6) to h.optDouble(1, 1.9),
                            shoulderWidthRangeM = s.optDouble(0, 0.35) to s.optDouble(1, 0.5),
                        )
                    )
                }
            }
        }
        if (bodyProfiles.isEmpty()) {
            return ValidationOutcome.Invalid("RIDER_EMPTY_BODY_PROFILES", "bodyProfiles 不能为空")
        }

        val slots = buildList {
            val arr = entryObj.optJSONArray("slots") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val sl = arr.optJSONObject(i) ?: continue
                val compat = buildList {
                    val ca = sl.optJSONArray("compatibleBodyProfiles")
                    if (ca != null) {
                        for (j in 0 until ca.length()) {
                            ca.optString(j, "").trim().takeIf { it.isNotEmpty() }?.let { add(it) }
                        }
                    }
                }
                add(
                    RiderGearSlotDescriptor(
                        slot = sl.optString("slot", ""),
                        anchor = sl.optString("anchor", ""),
                        compatibleBodyProfiles = compat,
                        allowColorTint = sl.optBoolean("allowColorTint", false),
                    )
                )
            }
        }

        val previewThumb = entryObj.optJSONObject("preview")?.optString("thumbnailPath", "")?.trim().orEmpty()
        if (!isSafePackRelativePath(previewThumb)) {
            return ValidationOutcome.Invalid("RIDER_INVALID_PREVIEW", "非法的 preview.thumbnailPath")
        }

        return ValidationOutcome.Valid(
            RiderPackEntry(
                schemaVersion = schemaVersion,
                skeletonVersion = entryObj.optString("skeletonVersion", "rider-skel-v1"),
                skeletonTier = skeletonTier,
                restPose = entryObj.optString("restPose", "neutral-seated"),
                bones = bones,
                bodyProfiles = bodyProfiles,
                visualWheelRadiusM = wheelRadius,
                drivetrainOwnedByHost = true,
                meshCount = entryObj.optJSONArray("meshes")?.length() ?: 0,
                lodCount = lodsArr.length(),
                allowHostNonSelfDowngrade = allowDowngrade,
                slots = slots,
                singleRiderDrawCalls = drawCalls,
                maxTextureEdgePx = maxTex,
                previewThumbnailPath = previewThumb,
            )
        )
    }

    /**
     * Inspects raw WebP (VP8X/VP8L/VP8 ) or JPEG (SOF0..SOF3) header bytes and returns `(width, height)`.
     */
    fun inspectHeroImageDimensions(bytes: ByteArray, mediaType: String): Pair<Int, Int>? {
        fun u8(idx: Int): Int = bytes[idx].toInt() and 0xFF
        if (mediaType == "image/webp") {
            if (bytes.size < 30 ||
                bytes[0] != 'R'.code.toByte() || bytes[1] != 'I'.code.toByte() || bytes[2] != 'F'.code.toByte() || bytes[3] != 'F'.code.toByte() ||
                bytes[8] != 'W'.code.toByte() || bytes[9] != 'E'.code.toByte() || bytes[10] != 'B'.code.toByte() || bytes[11] != 'P'.code.toByte()
            ) return null
            var offset = 12
            while (offset + 8 <= bytes.size) {
                val c0 = bytes[offset].toInt().toChar()
                val c1 = bytes[offset + 1].toInt().toChar()
                val c2 = bytes[offset + 2].toInt().toChar()
                val c3 = bytes[offset + 3].toInt().toChar()
                val fourcc = "$c0$c1$c2$c3"
                val chunkSize = u8(offset + 4) or (u8(offset + 5) shl 8) or (u8(offset + 6) shl 16) or (u8(offset + 7) shl 24)
                val p = offset + 8
                if (fourcc == "VP8X" && p + 10 <= bytes.size) {
                    val w = 1 + (u8(p + 4) or (u8(p + 5) shl 8) or (u8(p + 6) shl 16))
                    val h = 1 + (u8(p + 7) or (u8(p + 8) shl 8) or (u8(p + 9) shl 16))
                    return if (w > 0 && h > 0) (w to h) else null
                } else if (fourcc == "VP8L" && p + 5 <= bytes.size && u8(p) == 0x2F) {
                    val bits = u8(p + 1) or (u8(p + 2) shl 8) or (u8(p + 3) shl 16) or (u8(p + 4) shl 24)
                    val w = (bits and 0x3FFF) + 1
                    val h = ((bits ushr 14) and 0x3FFF) + 1
                    return if (w > 0 && h > 0) (w to h) else null
                } else if (fourcc == "VP8 " && p + 10 <= bytes.size && u8(p + 3) == 0x9D && u8(p + 4) == 0x01 && u8(p + 5) == 0x2A) {
                    val w = (u8(p + 6) or (u8(p + 7) shl 8)) and 0x3FFF
                    val h = (u8(p + 8) or (u8(p + 9) shl 8)) and 0x3FFF
                    return if (w > 0 && h > 0) (w to h) else null
                }
                offset += 8 + chunkSize + (chunkSize % 2)
            }
            return null
        }
        if (mediaType == "image/jpeg") {
            if (bytes.size < 4 || u8(0) != 0xFF || u8(1) != 0xD8) return null
            var offset = 2
            while (offset + 2 <= bytes.size) {
                if (u8(offset) != 0xFF) { offset++; continue }
                while (offset < bytes.size && u8(offset) == 0xFF) offset++
                if (offset >= bytes.size) break
                val marker = u8(offset++)
                if (marker == 0xD9) break
                if (marker == 0xD8 || marker == 0x01 || marker in 0xD0..0xD7) continue
                if (offset + 2 > bytes.size) break
                val segLen = (u8(offset) shl 8) or u8(offset + 1)
                if (segLen < 2 || offset + segLen > bytes.size) return null
                if (marker in 0xC0..0xC3 && segLen >= 7) {
                    val h = (u8(offset + 3) shl 8) or u8(offset + 4)
                    val w = (u8(offset + 5) shl 8) or u8(offset + 6)
                    return if (w > 0 && h > 0) (w to h) else null
                }
                offset += segLen
            }
            return null
        }
        return null
    }

    fun validateSkinEntry(
        entryObj: JSONObject,
        manifest: PackManifest? = null,
        heroArtworkBytes: ByteArray? = null,
    ): ValidationOutcome<SkinPackEntry> {
        val raw = entryObj.toString()
        if (containsForbiddenPayload(raw) || raw.contains("http://", ignoreCase = true) || raw.contains("https://", ignoreCase = true)) {
            return ValidationOutcome.Invalid("SKIN_FORBIDDEN_PAYLOAD", "skin.json 包含禁止的内嵌脚本/SVG/外链/Data URI")
        }
        val schemaVersion = entryObj.optString("schemaVersion", "").trim()
        val specMinor = parseSchemaMinor(schemaVersion)
            ?: return ValidationOutcome.Invalid("SKIN_SCHEMA_UNSUPPORTED", "不支持的 skin schemaVersion: $schemaVersion")
        if (manifest != null) {
            val manifestMinor = parseSchemaMinor(manifest.schemaVersion)
            if (manifestMinor != null && manifestMinor != specMinor) {
                return ValidationOutcome.Invalid("SKIN_SCHEMA_VERSION_MISMATCH", "skin.json 规范系列与 manifest 不一致")
            }
        }
        val hasHeroRef = entryObj.has("heroArtworkRef") && !entryObj.isNull("heroArtworkRef")
        val hasScrimStops = entryObj.has("scrimStops") && !entryObj.isNull("scrimStops")
        if (specMinor == 1 && (hasHeroRef || hasScrimStops)) {
            return ValidationOutcome.Invalid("SKIN_V2_FIELD_IN_V1", "v0.1 皮肤包不允许声明 heroArtworkRef 或 scrimStops")
        }

        val heroRef = if (hasHeroRef) {
            val ref = entryObj.optString("heroArtworkRef", "").trim()
            val extOk = ref.lowercase(Locale.ROOT).let { it.endsWith(".webp") || it.endsWith(".jpg") || it.endsWith(".jpeg") }
            if (!isSafePackRelativePath(ref) || !extOk) {
                return ValidationOutcome.Invalid("SKIN_HERO_ARTWORK_PATH_INVALID", "heroArtworkRef 必须为包内合法 .webp/.jpg/.jpeg 相对路径: $ref")
            }
            if (manifest != null) {
                val fRec = manifest.files.firstOrNull { it.path == ref }
                    ?: return ValidationOutcome.Invalid("SKIN_HERO_ARTWORK_UNDECLARED", "heroArtworkRef 未在 manifest.files[] 中声明: $ref")
                if (fRec.mediaType !in SKIN_V2_HERO_MEDIA_TYPES) {
                    return ValidationOutcome.Invalid("SKIN_HERO_ARTWORK_MEDIA_TYPE", "heroArtworkRef mediaType 仅允许 image/webp 或 image/jpeg")
                }
                if (fRec.bytes > SKIN_V2_HERO_MAX_BYTES) {
                    return ValidationOutcome.Invalid("SKIN_HERO_ARTWORK_BYTES_EXCEEDED", "heroArtworkRef 超过 1.5 MiB 字节上限")
                }
                if (heroArtworkBytes != null) {
                    val dims = inspectHeroImageDimensions(heroArtworkBytes, fRec.mediaType)
                        ?: return ValidationOutcome.Invalid("SKIN_HERO_ARTWORK_MAGIC_INVALID", "heroArtworkRef 魔数校验失败")
                    if (max(dims.first, dims.second) > SKIN_V2_HERO_MAX_EDGE_PX) {
                        return ValidationOutcome.Invalid("SKIN_HERO_ARTWORK_EDGE_EXCEEDED", "heroArtworkRef 最长边超过 2048px 上限")
                    }
                }
            }
            ref
        } else null

        val scrimStopsSpec = if (hasScrimStops) {
            val scObj = entryObj.optJSONObject("scrimStops")
                ?: return ValidationOutcome.Invalid("SKIN_SCRIM_STOPS_INVALID", "scrimStops 必须为对象")
            val angle = scObj.optDouble("angleDeg", Double.NaN)
            val stopsArr = scObj.optJSONArray("stops")
            if (!angle.isFinite() || angle !in 0.0..360.0 || stopsArr == null || stopsArr.length() !in 2..6) {
                return ValidationOutcome.Invalid("SKIN_SCRIM_STOPS_INVALID", "scrimStops 角度须在 0..360 且包含 2..6 个停点")
            }
            var prevPos = -1.0
            val stops = mutableListOf<SkinScrimStopSpec>()
            for (i in 0 until stopsArr.length()) {
                val st = stopsArr.optJSONObject(i)
                    ?: return ValidationOutcome.Invalid("SKIN_SCRIM_STOPS_INVALID", "scrimStops.stops[$i] 非对象")
                val pos = st.optDouble("position", Double.NaN)
                val col = st.optString("color", "").trim()
                if (!pos.isFinite() || pos !in 0.0..1.0 || pos < prevPos || !COLOR_VALUE_RE.matches(col)) {
                    return ValidationOutcome.Invalid("SKIN_SCRIM_STOPS_INVALID", "scrimStops 停点位置须单调递增于 0..1 且颜色合法")
                }
                prevPos = pos
                stops.add(SkinScrimStopSpec(position = pos, color = col))
            }
            SkinScrimStopsSpec(angleDeg = angle, stops = stops)
        } else null

        val typography = entryObj.optJSONObject("typography")
            ?: return ValidationOutcome.Invalid("SKIN_MISSING_TYPOGRAPHY", "缺少 typography")
        val fontRole = typography.optString("systemFontRole", "").trim()
        if (fontRole !in ALLOWED_SYSTEM_FONT_ROLES) {
            return ValidationOutcome.Invalid("SKIN_FORBIDDEN_FONT_ROLE", "仅允许系统字体角色，拒绝: $fontRole")
        }
        if (!typography.optBoolean("supportsTextScale", false)) {
            return ValidationOutcome.Invalid("SKIN_TEXT_SCALE_REQUIRED", "皮肤必须支持系统字号缩放")
        }

        val touch = entryObj.optJSONObject("touchTargets")
            ?: return ValidationOutcome.Invalid("SKIN_MISSING_TOUCH_TARGETS", "缺少 touchTargets")
        val desktopMin = touch.optDouble("desktopMinPx", 0.0)
        val ipadosMin = touch.optDouble("ipadosMinPt", 0.0)
        val androidMin = touch.optDouble("androidMinDp", 0.0)
        val pauseEndSpacing = touch.optDouble("pauseEndSpacingDp", 0.0)
        if (desktopMin < 36.0 || ipadosMin < 44.0 || androidMin < 48.0 || pauseEndSpacing < 12.0) {
            return ValidationOutcome.Invalid(
                "SKIN_TOUCH_TARGET_BELOW_SAFETY_FLOOR",
                "触控热区或暂停/结束安全间距低于底线 (36px/44pt/48dp/12dp)"
            )
        }

        val prot = entryObj.optJSONObject("protectedSurfaces")
            ?: return ValidationOutcome.Invalid("SKIN_MISSING_PROTECTED_SURFACES", "缺少 protectedSurfaces")
        if (!prot.optBoolean("respectEmergencyUnloadZone", false) ||
            !prot.optBoolean("respectLegalAndConsentZones", false) ||
            !prot.optBoolean("respectBrandAndSystemAlerts", false) ||
            !prot.optBoolean("respectRidingHudIsolation", false)
        ) {
            return ValidationOutcome.Invalid("SKIN_PROTECTED_SURFACE_VIOLATION", "皮肤不得覆盖受保护安全/法律/品牌/HUD区域")
        }

        val modes = entryObj.optJSONObject("modes")
            ?: return ValidationOutcome.Invalid("SKIN_MISSING_MODES", "缺少 modes")
        val lightObj = modes.optJSONObject("light")
        val darkObj = modes.optJSONObject("dark")
        if (lightObj == null && darkObj == null) {
            return ValidationOutcome.Invalid("SKIN_EMPTY_MODES", "modes 至少须提供 light 或 dark 之一")
        }

        val lightMap = if (lightObj != null) {
            when (val r = validateSkinTokenMap(lightObj, "light")) {
                is ValidationOutcome.Invalid -> return r
                is ValidationOutcome.Valid -> r.value
            }
        } else null

        val darkMap = if (darkObj != null) {
            when (val r = validateSkinTokenMap(darkObj, "dark")) {
                is ValidationOutcome.Invalid -> return r
                is ValidationOutcome.Valid -> r.value
            }
        } else null

        val metrics = entryObj.optJSONObject("metrics")
            ?: return ValidationOutcome.Invalid("SKIN_MISSING_METRICS", "缺少 metrics")

        return ValidationOutcome.Valid(
            SkinPackEntry(
                schemaVersion = schemaVersion,
                lightTokens = lightMap,
                darkTokens = darkMap,
                typography = SkinTypographySpec(
                    systemFontRole = fontRole,
                    bodyFontSizePx = typography.optDouble("bodyFontSizePx", 15.0),
                    headingFontSizePx = typography.optDouble("headingFontSizePx", 22.0),
                    captionFontSizePx = typography.optDouble("captionFontSizePx", 12.0),
                    supportsTextScale = true,
                ),
                metrics = SkinMetricsSpec(
                    radiusSmPx = metrics.optDouble("radiusSmPx", 6.0).coerceIn(0.0, 24.0),
                    radiusMdPx = metrics.optDouble("radiusMdPx", 12.0).coerceIn(0.0, 32.0),
                    radiusLgPx = metrics.optDouble("radiusLgPx", 16.0).coerceIn(0.0, 40.0),
                    spacingUnitPx = metrics.optDouble("spacingUnitPx", 8.0).coerceIn(4.0, 16.0),
                ),
                touchTargets = SkinTouchTargetsSpec(
                    desktopMinPx = desktopMin,
                    ipadosMinPt = ipadosMin,
                    androidMinDp = androidMin,
                    pauseEndSpacingDp = pauseEndSpacing,
                ),
                heroArtworkRef = heroRef,
                scrimStops = scrimStopsSpec,
            )
        )
    }

    private fun validateSkinTokenMap(obj: JSONObject, modeName: String): ValidationOutcome<Map<String, String>> {
        val map = LinkedHashMap<String, String>()
        val it = obj.keys()
        while (it.hasNext()) {
            val key = it.next()
            if (!TOKEN_KEY_RE.matches(key)) {
                return ValidationOutcome.Invalid("SKIN_INVALID_TOKEN_KEY", "$modeName 包含非法 token 键: $key")
            }
            val value = obj.optString(key, "").trim()
            if (!COLOR_VALUE_RE.matches(value)) {
                return ValidationOutcome.Invalid("SKIN_INVALID_COLOR_VALUE", "$modeName.$key 颜色值非法: $value")
            }
            map[key] = value
        }
        if (map.size > 128) {
            return ValidationOutcome.Invalid("SKIN_TOO_MANY_TOKENS", "$modeName 语义键数量超过 128 上限")
        }
        val requiredKeys = listOf(
            "window.background", "surface.primary", "text.primary",
            "text.secondary", "accent.primary", "border.subtle"
        )
        for (req in requiredKeys) {
            if (req !in map) {
                return ValidationOutcome.Invalid("SKIN_MISSING_REQUIRED_TOKEN", "$modeName 缺少必填键: $req")
            }
        }
        // WCAG 2.1 contrast check: text >= 4.5:1, non-text accent >= 3.0:1
        val bg = parseColorRgba(map.getValue("window.background"))
            ?: return ValidationOutcome.Invalid("SKIN_COLOR_PARSE_FAILED", "无法解析 $modeName.window.background")
        val surface = compositeOver(parseColorRgba(map.getValue("surface.primary"))!!, bg)
        val textPrimary = compositeOver(parseColorRgba(map.getValue("text.primary"))!!, surface)
        val textSecondary = compositeOver(parseColorRgba(map.getValue("text.secondary"))!!, surface)
        val accent = compositeOver(parseColorRgba(map.getValue("accent.primary"))!!, surface)

        val ratioPrimaryOnBg = contrastRatio(compositeOver(parseColorRgba(map.getValue("text.primary"))!!, bg), bg)
        val ratioPrimaryOnSurf = contrastRatio(textPrimary, surface)
        val ratioSecondaryOnSurf = contrastRatio(textSecondary, surface)
        val ratioAccentOnSurf = contrastRatio(accent, surface)

        if (ratioPrimaryOnBg < 4.5 || ratioPrimaryOnSurf < 4.5 || ratioSecondaryOnSurf < 4.5) {
            return ValidationOutcome.Invalid(
                "SKIN_WCAG_TEXT_CONTRAST_FAILED",
                "$modeName 文本对比度低于 WCAG 4.5:1 底线 (primary=${"%.2f".format(Locale.US, min(ratioPrimaryOnBg, ratioPrimaryOnSurf))}, secondary=${"%.2f".format(Locale.US, ratioSecondaryOnSurf)})"
            )
        }
        if (ratioAccentOnSurf < 3.0) {
            return ValidationOutcome.Invalid(
                "SKIN_WCAG_ACCENT_CONTRAST_FAILED",
                "$modeName 强调色对比度低于 WCAG 3.0:1 底线 (${"%.2f".format(Locale.US, ratioAccentOnSurf)})"
            )
        }
        return ValidationOutcome.Valid(map)
    }

    fun validateHudEntry(entryObj: JSONObject, manifestSchemaVersion: String? = null): ValidationOutcome<HudPackEntry> {
        val raw = entryObj.toString()
        if (containsForbiddenPayload(raw)) {
            return ValidationOutcome.Invalid("HUD_FORBIDDEN_PAYLOAD", "hud.json 包含禁止的脚本或 Data URI")
        }
        val schemaVersion = entryObj.optString("schemaVersion", "").trim()
        val hudSpecMinor = parseSchemaMinor(schemaVersion)
            ?: return ValidationOutcome.Invalid("HUD_SCHEMA_UNSUPPORTED", "不支持的 hud schemaVersion: $schemaVersion")
        if (manifestSchemaVersion != null) {
            val manifestMinor = parseSchemaMinor(manifestSchemaVersion)
            if (manifestMinor != null && manifestMinor != hudSpecMinor) {
                return ValidationOutcome.Invalid("HUD_SCHEMA_VERSION_MISMATCH", "hud.json 规范系列与 manifest 不一致")
            }
        }

        val layout = entryObj.optJSONObject("layout")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_LAYOUT", "缺少 layout")
        val cols = layout.optInt("columns", 0)
        val rows = layout.optInt("rows", 0)
        val layoutName = layout.optString("name", "").trim()
        if (layoutName.isEmpty() || cols !in 1..12 || rows !in 1..8) {
            return ValidationOutcome.Invalid("HUD_INVALID_LAYOUT", "HUD 网格尺寸非法 ($cols x $rows)")
        }

        val tc = entryObj.optJSONObject("telemetryContract")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_TELEMETRY_CONTRACT", "缺少 telemetryContract")
        if (!tc.optBoolean("readOnly", false)) {
            return ValidationOutcome.Invalid("HUD_MUST_BE_READ_ONLY", "HUD 必须声明只读遥测契约")
        }
        if (tc.optString("staleValuePolicy") != "show-missing-placeholder" ||
            tc.optString("zeroValueDisplay") != "show-zero"
        ) {
            return ValidationOutcome.Invalid("HUD_INVALID_VALUE_POLICY", "HUD 必须区分过期占位与零值正常显示")
        }
        val reqFields = readStringArray(tc.optJSONArray("requiredFields"))
        val optFields = readStringArray(tc.optJSONArray("optionalFields"))
        if ("elapsedSec" !in reqFields) {
            return ValidationOutcome.Invalid("HUD_MISSING_ELAPSED_SEC", "telemetryContract.requiredFields 必须包含 elapsedSec")
        }
        val forbiddenField = (reqFields + optFields).firstOrNull { it !in ALLOWED_HUD_TELEMETRY_FIELDS }
        if (forbiddenField != null) {
            return ValidationOutcome.Invalid("HUD_FORBIDDEN_TELEMETRY_FIELD", "禁止绑定非白名单遥测字段: $forbiddenField")
        }

        val typo = entryObj.optJSONObject("typography")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_TYPOGRAPHY", "缺少 typography")
        if (!typo.optBoolean("tabularNums", false)) {
            return ValidationOutcome.Invalid("HUD_TABULAR_NUMS_REQUIRED", "HUD 必须启用 tabularNums 等宽数字")
        }
        val textColorStr = typo.optString("textColor", "").trim()
        val accentColorStr = typo.optString("accentColor", "").trim()
        val trackColorStr = typo.optString("trackColor", "").trim()
        if (!COLOR_VALUE_RE.matches(textColorStr) || !COLOR_VALUE_RE.matches(accentColorStr) || !COLOR_VALUE_RE.matches(trackColorStr)) {
            return ValidationOutcome.Invalid("HUD_INVALID_COLORS", "HUD 色彩值非法")
        }

        val scrim = entryObj.optJSONObject("scrim")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_SCRIM", "缺少 scrim 底托声明")
        val scrimColorStr = scrim.optString("color", "").trim()
        val scrimOpacity = scrim.optDouble("opacity", -1.0)
        val scrimBlur = scrim.optDouble("blurPx", -1.0)
        if (!scrim.optBoolean("enabled", false) ||
            !HEX_RGB_RE.matches(scrimColorStr) ||
            !scrimOpacity.isFinite() || scrimOpacity !in 0.35..0.95 ||
            scrimBlur != 0.0
        ) {
            return ValidationOutcome.Invalid("HUD_INVALID_SCRIM", "HUD 必须使用零模糊半透深色底托 (opacity 0.35..0.95, blurPx=0)")
        }

        val effects = entryObj.optJSONObject("effects")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_EFFECTS", "缺少 effects 声明")
        if (effects.optDouble("blurPx", -1.0) != 0.0 ||
            effects.optString("backdropFilter") != "none" ||
            effects.optDouble("shadowBlurPx", -1.0) != 0.0 ||
            effects.optString("offscreenFilter") != "none"
        ) {
            return ValidationOutcome.Invalid("HUD_BLUR_FORBIDDEN", "HUD 严格禁止任何 blur / backdropFilter / shadowBlur / offscreenFilter")
        }

        // Verify HUD contrast over composited scrim (against neutral mid/bright sky backdrop & dark base)
        val scrimRgb = parseColorRgba(scrimColorStr)!!
        val textRgba = parseColorRgba(textColorStr)!!
        val accentRgba = parseColorRgba(accentColorStr)!!
        val trackRgba = parseColorRgba(trackColorStr)!!
        val scrimOnLight = compositeOver(scrimRgb.copy(a = scrimOpacity), RgbaColor(0.5, 0.5, 0.5, 1.0))
        val scrimOnDark = compositeOver(scrimRgb.copy(a = scrimOpacity), RgbaColor(0.04, 0.05, 0.08, 1.0))
        val minTextRatio = min(
            contrastRatio(compositeOver(textRgba, scrimOnLight), scrimOnLight),
            contrastRatio(compositeOver(textRgba, scrimOnDark), scrimOnDark)
        )
        val minAccentRatio = min(
            contrastRatio(compositeOver(accentRgba, scrimOnLight), scrimOnLight),
            contrastRatio(compositeOver(accentRgba, scrimOnDark), scrimOnDark)
        )
        val minTrackRatio = min(
            contrastRatio(compositeOver(trackRgba, scrimOnLight), scrimOnLight),
            contrastRatio(compositeOver(trackRgba, scrimOnDark), scrimOnDark)
        )
        if (minTextRatio < 4.5 || minAccentRatio < 3.0 || minTrackRatio < 3.0) {
            return ValidationOutcome.Invalid(
                "HUD_WCAG_CONTRAST_FAILED",
                "HUD 对比度低于底线 4.5/3.0 (text=${"%.2f".format(Locale.US, minTextRatio)}, accent=${"%.2f".format(Locale.US, minAccentRatio)}, track=${"%.2f".format(Locale.US, minTrackRatio)})"
            )
        }

        val perf = entryObj.optJSONObject("performance")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_PERFORMANCE", "缺少 performance 预算")
        val refreshHz = perf.optDouble("refreshHz", -1.0)
        val p95Ms = perf.optDouble("estimatedMainThreadP95Ms", -1.0)
        if (!refreshHz.isFinite() || refreshHz <= 0.0 || refreshHz > 10.0 ||
            !p95Ms.isFinite() || p95Ms < 0.0 || p95Ms > 1.0
        ) {
            return ValidationOutcome.Invalid("HUD_PERFORMANCE_EXCEEDED", "HUD 刷新率必须 <=10Hz 且主线程预算 <=1ms")
        }

        val vc = entryObj.optJSONObject("viewportCoordination")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_VIEWPORT_COORDINATION", "缺少 viewportCoordination")
        val safety = vc.optJSONObject("safetyTopLayer")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_SAFETY_TOP_LAYER", "缺少 safetyTopLayer")
        if (!vc.optBoolean("inputPassthrough", false) ||
            !vc.optBoolean("respectsTopRightToolbar", false) ||
            vc.optString("settingsDrawerMode") != "A2+A1" ||
            !vc.optBoolean("respectsFpsCapsule", false) ||
            vc.optDouble("fpsCapsuleBlurPx", -1.0) != 0.0 ||
            !safety.optBoolean("reserved", false) ||
            safety.optBoolean("allowHide", true) ||
            safety.optBoolean("allowRebind", true) ||
            safety.optBoolean("allowOverlap", true)
        ) {
            return ValidationOutcome.Invalid("HUD_SAFETY_COORDINATION_FAILED", "HUD 违反视口协同或安全顶层锁定约束")
        }

        val widgetsArr = entryObj.optJSONArray("widgets")
            ?: return ValidationOutcome.Invalid("HUD_MISSING_WIDGETS", "缺少 widgets")
        if (widgetsArr.length() !in 1..16) {
            return ValidationOutcome.Invalid("HUD_WIDGET_COUNT_OUT_OF_RANGE", "HUD 图元数必须在 1..16 之间")
        }
        val widgets = mutableListOf<HudWidgetDescriptor>()
        val seenIds = HashSet<String>()
        var hasElapsedSecWidget = false
        for (i in 0 until widgetsArr.length()) {
            val w = widgetsArr.optJSONObject(i) ?: return ValidationOutcome.Invalid("HUD_INVALID_WIDGET", "widgets[$i] 非对象")
            val wId = w.optString("id", "").trim()
            val kind = w.optString("kind", "").trim()
            val isV1Kind = kind in ALLOWED_HUD_WIDGET_KINDS
            val isV2Kind = kind in HUD_V2_FALLBACK_ALLOWLIST
            if (wId.isEmpty() || !seenIds.add(wId) || (!isV1Kind && !isV2Kind)) {
                return ValidationOutcome.Invalid("HUD_INVALID_WIDGET_KIND", "非法或重复的 HUD 图元: $wId ($kind)")
            }
            val bind = w.optString("bind", "").trim().takeIf { it.isNotEmpty() }
            val text = w.optString("text", "").trim().takeIf { it.isNotEmpty() }
            val hostTruncate = w.optBoolean("hostTruncate", false)
            val emptyFallback = w.optString("emptyFallback", "").trim().takeIf { it.isNotEmpty() }
            val fallbackKind = w.optString("fallbackKind", "").trim().takeIf { it.isNotEmpty() }

            if (isV2Kind) {
                if (hudSpecMinor != 2) {
                    return ValidationOutcome.Invalid("HUD_V2_WIDGET_IN_V1", "v0.1 HUD 不允许使用 v0.2 图元: $kind")
                }
                val allowedFb = HUD_V2_FALLBACK_ALLOWLIST.getValue(kind)
                if (fallbackKind == null || fallbackKind !in allowedFb) {
                    return ValidationOutcome.Invalid("HUD_V2_FALLBACK_INVALID", "v0.2 图元 $wId 缺少合法 fallbackKind")
                }
                val allowedBinds = HUD_V2_BIND_ALLOWLIST.getValue(kind)
                if (bind == null || bind !in allowedBinds) {
                    return ValidationOutcome.Invalid("HUD_INVALID_WIDGET_BIND", "v0.2 图元 $wId 绑定了不允许的字段: $bind")
                }
                if (bind == "elapsedSec") hasElapsedSecWidget = true
                when (kind) {
                    "arc-gauge" -> {
                        if (w.has("sweepDeg") && w.optInt("sweepDeg", -1) !in HUD_V2_SWEEP_ALLOWLIST) {
                            return ValidationOutcome.Invalid("HUD_V2_ARC_SWEEP_INVALID", "arc-gauge $wId sweepDeg 仅允许 180/224/243/270")
                        }
                        if (w.has("tickCount") && w.optInt("tickCount", -1) !in 0..91) {
                            return ValidationOutcome.Invalid("HUD_V2_ARC_TICK_COUNT", "arc-gauge $wId tickCount 须在 0..91")
                        }
                    }
                    "diagonal-bar" -> {
                        if (w.has("skewDeg") && w.optDouble("skewDeg", 99.0) !in -24.0..0.0) {
                            return ValidationOutcome.Invalid("HUD_V2_DIAGONAL_SKEW_INVALID", "diagonal-bar $wId skewDeg 须在 -24..0")
                        }
                        if (w.has("segments") && w.optInt("segments", -1) !in 8..32) {
                            return ValidationOutcome.Invalid("HUD_V2_DIAGONAL_SEGMENTS_INVALID", "diagonal-bar $wId segments 须在 8..32")
                        }
                    }
                    "inclinometer" -> {
                        if (w.has("colorScale") && w.optString("colorScale", "") != "climbpro6") {
                            return ValidationOutcome.Invalid("HUD_V2_INCLINOMETER_COLOR_SCALE", "inclinometer colorScale 仅支持 climbpro6")
                        }
                        if (w.has("minGrade") && w.has("maxGrade") && w.optDouble("minGrade", 0.0) >= w.optDouble("maxGrade", 0.0)) {
                            return ValidationOutcome.Invalid("HUD_V2_INCLINOMETER_RANGE", "inclinometer minGrade 必须小于 maxGrade")
                        }
                    }
                    "sparkline" -> {
                        if (w.has("samples") && w.optInt("samples", -1) !in 8..32) {
                            return ValidationOutcome.Invalid("HUD_V2_SPARKLINE_SAMPLES", "sparkline samples 须在 8..32")
                        }
                        if (w.has("windowSec") && w.optDouble("windowSec", -1.0) !in 30.0..120.0) {
                            return ValidationOutcome.Invalid("HUD_V2_SPARKLINE_WINDOW", "sparkline windowSec 须在 30..120")
                        }
                        if (w.has("strokeWidthPx") && w.optDouble("strokeWidthPx", -1.0) !in 1.5..3.0) {
                            return ValidationOutcome.Invalid("HUD_V2_SPARKLINE_STROKE", "sparkline strokeWidthPx 须在 1.5..3")
                        }
                        if (w.has("fillAlpha") && w.optDouble("fillAlpha", -1.0) !in 0.0..0.35) {
                            return ValidationOutcome.Invalid("HUD_V2_SPARKLINE_FILL_ALPHA", "sparkline fillAlpha 须在 0..0.35")
                        }
                    }
                    "display-number" -> {
                        if (w.has("keylinePx") && w.optDouble("keylinePx", -1.0) !in 0.0..3.0) {
                            return ValidationOutcome.Invalid("HUD_V2_DISPLAY_KEYLINE", "display-number keylinePx 须在 0..3")
                        }
                    }
                }
            } else if (kind == "label") {
                if (text.isNullOrBlank() || !hostTruncate || emptyFallback.isNullOrBlank()) {
                    return ValidationOutcome.Invalid("HUD_INVALID_LABEL_WIDGET", "label 图元 $wId 必须声明 text、hostTruncate=true 和非空 emptyFallback")
                }
                if (containsForbiddenLegacyTerm(text)) {
                    return ValidationOutcome.Invalid("HUD_FORBIDDEN_TERMINOLOGY", "label 图元 $wId 包含禁用旧缩写或内部代号")
                }
            } else {
                if (bind == null || bind !in ALLOWED_HUD_TELEMETRY_FIELDS) {
                    return ValidationOutcome.Invalid("HUD_INVALID_WIDGET_BIND", "图元 $wId 绑定了非法字段: $bind")
                }
                if (bind == "elapsedSec") hasElapsedSecWidget = true
            }
            val gridObj = w.optJSONObject("grid")
                ?: return ValidationOutcome.Invalid("HUD_MISSING_WIDGET_GRID", "图元 $wId 缺少 grid")
            val col = gridObj.optInt("col", -1)
            val row = gridObj.optInt("row", -1)
            val colSpan = gridObj.optInt("colSpan", 0)
            val rowSpan = gridObj.optInt("rowSpan", 0)
            if (col < 0 || row < 0 || colSpan < 1 || rowSpan < 1 || col + colSpan > cols || row + rowSpan > rows) {
                return ValidationOutcome.Invalid("HUD_WIDGET_OUT_OF_GRID", "图元 $wId 超出网格边界 ($cols x $rows)")
            }
            val fg = w.optString("foregroundColor", "").trim().takeIf { it.isNotEmpty() }
            if (fg != null && !COLOR_VALUE_RE.matches(fg)) {
                return ValidationOutcome.Invalid("HUD_INVALID_WIDGET_COLOR", "图元 $wId 前景色非法: $fg")
            }
            widgets.add(
                HudWidgetDescriptor(
                    id = wId,
                    kind = kind,
                    bind = bind,
                    text = text,
                    hostTruncate = hostTruncate,
                    emptyFallback = emptyFallback,
                    slot = w.optString("slot", "aux"),
                    grid = HudWidgetGrid(col = col, row = row, colSpan = colSpan, rowSpan = rowSpan),
                    foregroundColor = fg,
                    fallbackKind = fallbackKind,
                    face = w.optString("face", "").trim().takeIf { it.isNotEmpty() },
                    fontRole = w.optString("fontRole", "").trim().takeIf { it.isNotEmpty() },
                    size = w.optString("size", "").trim().takeIf { it.isNotEmpty() },
                    zoneEdge = w.optString("zoneEdge", "").trim().takeIf { it.isNotEmpty() },
                    headerFillMode = w.optString("headerFillMode", "").trim().takeIf { it.isNotEmpty() },
                    powerCardStyle = w.optString("powerCardStyle", "").trim().takeIf { it.isNotEmpty() },
                    keylinePx = if (w.has("keylinePx")) w.optDouble("keylinePx") else null,
                    startAngleDeg = if (w.has("startAngleDeg")) w.optDouble("startAngleDeg") else null,
                    sweepDeg = if (w.has("sweepDeg")) w.optInt("sweepDeg") else null,
                    ticksStep = if (w.has("ticksStep")) w.optDouble("ticksStep") else null,
                    tickCount = if (w.has("tickCount")) w.optInt("tickCount") else null,
                    tickStyle = w.optString("tickStyle", "").trim().takeIf { it.isNotEmpty() },
                    zoneSegmented = if (w.has("zoneSegmented")) w.optBoolean("zoneSegmented") else null,
                    targetBracket = if (w.has("targetBracket")) w.optBoolean("targetBracket") else null,
                    needleStyle = w.optString("needleStyle", "").trim().takeIf { it.isNotEmpty() },
                    skewDeg = if (w.has("skewDeg")) w.optDouble("skewDeg") else null,
                    segments = if (w.has("segments")) w.optInt("segments") else null,
                    scaleMax = if (w.has("scaleMax")) w.optDouble("scaleMax") else null,
                    colorRamp = w.optString("colorRamp", "").trim().takeIf { it.isNotEmpty() },
                    minGrade = if (w.has("minGrade")) w.optDouble("minGrade") else null,
                    maxGrade = if (w.has("maxGrade")) w.optDouble("maxGrade") else null,
                    colorScale = w.optString("colorScale", "").trim().takeIf { it.isNotEmpty() },
                    inclinometerStyle = w.optString("inclinometerStyle", "").trim().takeIf { it.isNotEmpty() },
                    showHorizonBike = if (w.has("showHorizonBike")) w.optBoolean("showHorizonBike") else null,
                    scrimMode = w.optString("scrimMode", "").trim().takeIf { it.isNotEmpty() },
                    samples = if (w.has("samples")) w.optInt("samples") else null,
                    windowSec = if (w.has("windowSec")) w.optDouble("windowSec") else null,
                    strokeWidthPx = if (w.has("strokeWidthPx")) w.optDouble("strokeWidthPx") else null,
                    fillAlpha = if (w.has("fillAlpha")) w.optDouble("fillAlpha") else null,
                    zoneColored = if (w.has("zoneColored")) w.optBoolean("zoneColored") else null,
                )
            )
        }
        if (hudSpecMinor == 2 && !hasElapsedSecWidget) {
            return ValidationOutcome.Invalid("HUD_ELAPSED_SEC_WIDGET_REQUIRED", "v0.2 HUD 至少须有一个图元绑定 elapsedSec")
        }

        return ValidationOutcome.Valid(
            HudPackEntry(
                schemaVersion = schemaVersion,
                layoutName = layoutName,
                columns = cols,
                rows = rows,
                requiredFields = reqFields,
                optionalFields = optFields,
                staleValuePolicy = "show-missing-placeholder",
                zeroValueDisplay = "show-zero",
                typography = HudTypographySpec(
                    tabularNums = true,
                    textColor = textColorStr,
                    accentColor = accentColorStr,
                    trackColor = trackColorStr,
                ),
                scrim = HudScrimSpec(
                    enabled = true,
                    color = scrimColorStr,
                    opacity = scrimOpacity,
                    blurPx = 0.0,
                ),
                refreshHz = refreshHz,
                estimatedMainThreadP95Ms = p95Ms,
                viewportCoordination = HudViewportCoordinationSpec(
                    inputPassthrough = true,
                    respectsTopRightToolbar = true,
                    settingsDrawerMode = "A2+A1",
                    respectsFpsCapsule = true,
                    fpsCapsuleBlurPx = 0.0,
                    safetyTopLayerReserved = true,
                    safetyAllowHide = false,
                    safetyAllowRebind = false,
                    safetyAllowOverlap = false,
                ),
                widgets = widgets,
            )
        )
    }

    // --- Color & WCAG 2.1 Contrast Utilities ---

    data class RgbaColor(val r: Double, val g: Double, val b: Double, val a: Double)

    fun parseColorRgba(raw: String): RgbaColor? {
        val trimmed = raw.trim()
        if (trimmed.startsWith("#")) {
            val hex = trimmed.substring(1)
            return when (hex.length) {
                6 -> {
                    val r = hex.substring(0, 2).toIntOrNull(16) ?: return null
                    val g = hex.substring(2, 4).toIntOrNull(16) ?: return null
                    val b = hex.substring(4, 6).toIntOrNull(16) ?: return null
                    RgbaColor(r / 255.0, g / 255.0, b / 255.0, 1.0)
                }
                8 -> {
                    val r = hex.substring(0, 2).toIntOrNull(16) ?: return null
                    val g = hex.substring(2, 4).toIntOrNull(16) ?: return null
                    val b = hex.substring(4, 6).toIntOrNull(16) ?: return null
                    val a = hex.substring(6, 8).toIntOrNull(16) ?: return null
                    RgbaColor(r / 255.0, g / 255.0, b / 255.0, a / 255.0)
                }
                else -> null
            }
        }
        if (trimmed.startsWith("rgba(", ignoreCase = true) && trimmed.endsWith(")")) {
            val parts = trimmed.substring(5, trimmed.length - 1).split(',').map { it.trim() }
            if (parts.size != 4) return null
            val r = parts[0].toIntOrNull()?.takeIf { it in 0..255 } ?: return null
            val g = parts[1].toIntOrNull()?.takeIf { it in 0..255 } ?: return null
            val b = parts[2].toIntOrNull()?.takeIf { it in 0..255 } ?: return null
            val a = parts[3].toDoubleOrNull()?.takeIf { it.isFinite() && it in 0.0..1.0 } ?: return null
            return RgbaColor(r / 255.0, g / 255.0, b / 255.0, a)
        }
        return null
    }

    fun compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
        val alpha = fg.a.coerceIn(0.0, 1.0)
        return RgbaColor(
            r = fg.r * alpha + bg.r * (1.0 - alpha),
            g = fg.g * alpha + bg.g * (1.0 - alpha),
            b = fg.b * alpha + bg.b * (1.0 - alpha),
            a = 1.0,
        )
    }

    fun relativeLuminance(c: RgbaColor): Double {
        fun lin(channel: Double): Double =
            if (channel <= 0.03928) channel / 12.92 else ((channel + 0.055) / 1.055).pow(2.4)
        return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
    }

    fun contrastRatio(c1: RgbaColor, c2: RgbaColor): Double {
        val l1 = relativeLuminance(c1)
        val l2 = relativeLuminance(c2)
        val lighter = max(l1, l2)
        val darker = min(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }

    private fun parseLocalizedText(obj: JSONObject?): LocalizedPackText? {
        if (obj == null) return null
        val zh = obj.optString("zh-CN", "").trim().takeIf { it.isNotEmpty() }
        val en = obj.optString("en", "").trim().takeIf { it.isNotEmpty() }
        if (zh == null && en == null) return null
        return LocalizedPackText(zhCn = zh, en = en)
    }

    /**
     * Returns `""` when key is absent, the validated HTTPS URL when present and valid,
     * or `null` when present but invalid.
     */
    private fun parseOptionalHttpsUrl(obj: JSONObject, key: String): String? {
        if (!obj.has(key) || obj.isNull(key)) return ""
        val value = obj.optString(key, "").trim()
        return if (HTTPS_URL_RE.matches(value)) value else null
    }

    private fun readStringArray(arr: JSONArray?): List<String> {
        if (arr == null) return emptyList()
        return buildList {
            for (i in 0 until arr.length()) {
                arr.optString(i, "").trim().takeIf { it.isNotEmpty() }?.let { add(it) }
            }
        }
    }

    private fun containsForbiddenPayload(raw: String): Boolean =
        FORBIDDEN_EMBEDDED_PAYLOAD_PATTERNS.any { it.containsMatchIn(raw) }

    fun containsForbiddenLegacyTerm(text: String): Boolean {
        val tokens = Regex("[A-Za-z0-9]+").findAll(text).map { it.value.lowercase(Locale.ROOT) }.toSet()
        return FORBIDDEN_LEGACY_TERMS.any { it in tokens }
    }
}
