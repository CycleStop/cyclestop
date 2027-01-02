package cn.cyclestop.cyclekit.packs

import android.content.res.AssetManager
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.Locale

/**
 * Binary/text asset source abstraction for `open-packs/` so [PackLoader] can be tested
 * purely on the JVM without Robolectric or an Android emulator.
 */
interface PackBinaryAssetSource {
    fun readBytes(relativePath: String): ByteArray?
    fun readText(relativePath: String): String? =
        readBytes(relativePath)?.toString(StandardCharsets.UTF_8)
}

class AndroidPackBinaryAssetSource(
    private val assetManager: AssetManager,
    private val rootPath: String = DEFAULT_OPEN_PACKS_ROOT,
) : PackBinaryAssetSource {
    override fun readBytes(relativePath: String): ByteArray? {
        val clean = normalizeSafeSubPath(relativePath) ?: return null
        val full = if (rootPath.isBlank()) clean else "$rootPath/$clean"
        return runCatching {
            assetManager.open(full).use { it.readBytes() }
        }.getOrNull()
    }

    companion object {
        const val DEFAULT_OPEN_PACKS_ROOT = "open-packs"
    }
}

class DirectoryPackBinaryAssetSource(
    private val rootDir: File,
) : PackBinaryAssetSource {
    override fun readBytes(relativePath: String): ByteArray? {
        val clean = normalizeSafeSubPath(relativePath) ?: return null
        val canonicalRoot = runCatching { rootDir.canonicalFile.toPath() }.getOrNull() ?: return null
        val target = File(rootDir, clean)
        if (Files.isSymbolicLink(target.toPath())) return null
        val canonicalTarget = runCatching { target.canonicalFile.toPath() }.getOrNull() ?: return null
        if (!canonicalTarget.startsWith(canonicalRoot) || canonicalTarget == canonicalRoot) return null
        val file = canonicalTarget.toFile()
        if (!file.exists() || !file.isFile) return null
        return runCatching { file.readBytes() }.getOrNull()
    }
}

internal fun normalizeSafeSubPath(relativePath: String): String? {
    if (relativePath.isBlank()) return null
    if (relativePath.startsWith("/") || relativePath.contains('\\') || relativePath.contains('\u0000')) return null
    if (relativePath.length >= 2 && relativePath[1] == ':') return null
    if (relativePath.any { it.code < 0x20 || it.code == 0x7F }) return null
    val segments = relativePath.split('/')
    if (segments.any { it.isEmpty() || it == "." || it == ".." || it.contains("..") }) return null
    return relativePath
}

/**
 * Trusted cross-source Open Asset Pack loader:
 * 1. Built-in `demo` packs from bundled `open-packs/index.json` + `open-packs/packs/<path>/`
 *    (immutable; local packs can NEVER override built-in demo pack IDs or paths).
 * 2. Local community packs from `<cyclekitDataDir>/packs/local/<type>/<id>/<version>/`
 *    (strictly sandbox-verified on-device; NEVER trusts any user-supplied `index.json`,
 *    rejects symlinks, undeclared files, SHA-256 tampering, and official self-certification).
 * 3. Optional host-trusted `official` packs ONLY when matched against the compiled
 *    [officialTrustWhitelist] (manifest can NEVER self-certify official status).
 */
class PackLoader(
    private val bundledOpenPacks: PackBinaryAssetSource,
    private val localPacksRootDir: File? = null,
    private val officialOpenPacks: PackBinaryAssetSource? = null,
    private val officialTrustWhitelist: Set<OfficialTrustWhitelistEntry> = emptySet(),
    private val trustedOfficialDigests: Set<String> = emptySet(),
    private val demoMode: Boolean = false,
) {

    private fun loadBundledTrustedDigests(source: PackBinaryAssetSource): Set<String> {
        val raw = source.readText("trusted-digests.json") ?: return emptySet()
        if (OpenPackValidator.hasDuplicateJsonKeys(raw)) return emptySet()
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return emptySet()
        val arr = obj.optJSONArray("digests") ?: return emptySet()
        val out = LinkedHashSet<String>()
        for (i in 0 until arr.length()) {
            val d = arr.optString(i, "").trim()
            if (d.startsWith("sha256:") && d.length == 71) {
                out.add(d)
            }
        }
        return out
    }

    fun loadAll(): PackCatalogSnapshot {
        val scenes = mutableListOf<LoadedPack<ScenePackEntry>>()
        val riders = mutableListOf<LoadedPack<RiderPackEntry>>()
        val skins = mutableListOf<LoadedPack<SkinPackEntry>>()
        val huds = mutableListOf<LoadedPack<HudPackEntry>>()
        val diagnostics = mutableListOf<PackDiagnostic>()
        val quarantinedSegmentIds = LinkedHashSet<String>()

        val immutableDemoIds = HashSet<Pair<PackType, String>>()
        val immutableDemoPaths = HashSet<String>()

        val effectiveTrustedDigests = if (!demoMode) {
            trustedOfficialDigests +
                loadBundledTrustedDigests(bundledOpenPacks) +
                (officialOpenPacks?.let { loadBundledTrustedDigests(it) }.orEmpty())
        } else {
            emptySet()
        }

        // 1. Load bundled demo (or verified official in official mode) packs from open-packs/index.json
        val noticesText = bundledOpenPacks.readText(THIRD_PARTY_NOTICES_FILENAME).orEmpty()
        val rawIndex = bundledOpenPacks.readText(INDEX_FILENAME)
        var indexLoaded = false
        if (rawIndex != null) {
            val indexObj = if (OpenPackValidator.hasDuplicateJsonKeys(rawIndex)) {
                diagnostics.add(
                    PackDiagnostic(
                        source = PackSource.DEMO,
                        type = null,
                        packId = null,
                        path = INDEX_FILENAME,
                        code = "DEMO_INDEX_DUPLICATE_KEY",
                        message = "内置 open-packs/index.json 包含重复键",
                    )
                )
                null
            } else {
                runCatching { JSONObject(rawIndex) }.getOrNull()
            }
            if (indexObj == null) {
                if (diagnostics.none { it.code == "DEMO_INDEX_DUPLICATE_KEY" }) {
                    diagnostics.add(
                        PackDiagnostic(
                            source = PackSource.DEMO,
                            type = null,
                            packId = null,
                            path = INDEX_FILENAME,
                            code = "DEMO_INDEX_MALFORMED",
                            message = "内置 open-packs/index.json 解析失败",
                        )
                    )
                }
            } else {
                val indexSchema = indexObj.optString("schemaVersion", "").trim()
                if (!OpenPackValidator.isSupportedSchemaVersion(indexSchema)) {
                    diagnostics.add(
                        PackDiagnostic(
                            source = PackSource.DEMO,
                            type = null,
                            packId = null,
                            path = INDEX_FILENAME,
                            code = "DEMO_INDEX_SCHEMA_UNSUPPORTED",
                            message = "不支持的 open-packs/index.json schemaVersion: $indexSchema",
                        )
                    )
                } else {
                    indexLoaded = true
                    val packsArr = indexObj.optJSONArray("packs")
                    if (packsArr != null) {
                        for (i in 0 until packsArr.length()) {
                            val item = packsArr.optJSONObject(i) ?: continue
                            val itemSource = PackSource.fromWireValue(item.optString("source", ""))
                            val relPath = item.optString("path", "").trim()
                            val expectedDigest = item.optString("digest", "").trim()
                            val segmentId = item.optString("segmentId", "").trim().takeIf { it.isNotEmpty() }

                            val allowBundledOfficial = !demoMode &&
                                itemSource == PackSource.OFFICIAL &&
                                (effectiveTrustedDigests.isNotEmpty() || officialTrustWhitelist.isNotEmpty())
                            if (itemSource != PackSource.DEMO && !allowBundledOfficial) {
                                diagnostics.add(
                                    PackDiagnostic(
                                        source = PackSource.DEMO,
                                        type = null,
                                        packId = null,
                                        path = relPath.ifEmpty { "packs[$i]" },
                                        code = "INDEX_SOURCE_NOT_DEMO",
                                        message = "open-packs/index.json 仅允许声明 demo 来源包，已拒绝: ${item.optString("source")}",
                                    )
                                )
                                continue
                            }
                            if (normalizeSafeSubPath(relPath) == null) {
                                diagnostics.add(
                                    PackDiagnostic(
                                        source = itemSource ?: PackSource.DEMO,
                                        type = null,
                                        packId = null,
                                        path = relPath,
                                        code = "UNSAFE_INDEX_PATH",
                                        message = "index.json 包含非法路径: $relPath",
                                    )
                                )
                                continue
                            }
                            val resolvedSource = if (allowBundledOfficial) PackSource.OFFICIAL else PackSource.DEMO
                            loadBundledPack(
                                assetSource = bundledOpenPacks,
                                source = resolvedSource,
                                relativePath = relPath,
                                expectedDigest = expectedDigest,
                                segmentId = segmentId,
                                expectedWhitelist = if (allowBundledOfficial) officialTrustWhitelist else null,
                                trustedDigests = if (allowBundledOfficial) effectiveTrustedDigests else emptySet(),
                                scenes = scenes,
                                riders = riders,
                                skins = skins,
                                huds = huds,
                                diagnostics = diagnostics,
                                quarantinedSegmentIds = quarantinedSegmentIds,
                            )?.let { manifest ->
                                if (resolvedSource == PackSource.DEMO) {
                                    immutableDemoIds.add(manifest.type to manifest.id)
                                    immutableDemoPaths.add(relPath.lowercase(Locale.ROOT))
                                }
                            } ?: run {
                                if (!segmentId.isNullOrBlank() &&
                                    scenes.none { it.segmentId == segmentId && !it.segmentJsonText.isNullOrBlank() }
                                ) {
                                    quarantinedSegmentIds.add(segmentId)
                                }
                            }
                        }
                    }
                }
            }
        }

        // 2. Load optional trusted official packs ONLY when host-compiled whitelist or trusted digests authorize them
        if (!demoMode && officialOpenPacks != null && (officialTrustWhitelist.isNotEmpty() || effectiveTrustedDigests.isNotEmpty())) {
            val rawOfficialIndex = officialOpenPacks.readText(INDEX_FILENAME)
            val officialObj = rawOfficialIndex?.let { runCatching { JSONObject(it) }.getOrNull() }
            val packsArr = officialObj?.optJSONArray("packs")
            if (packsArr != null) {
                for (i in 0 until packsArr.length()) {
                    val item = packsArr.optJSONObject(i) ?: continue
                    val relPath = item.optString("path", "").trim()
                    val expectedDigest = item.optString("digest", "").trim()
                    val segmentId = item.optString("segmentId", "").trim().takeIf { it.isNotEmpty() }
                    if (normalizeSafeSubPath(relPath) == null) continue
                    loadBundledPack(
                        assetSource = officialOpenPacks,
                        source = PackSource.OFFICIAL,
                        relativePath = relPath,
                        expectedDigest = expectedDigest,
                        segmentId = segmentId,
                        expectedWhitelist = officialTrustWhitelist,
                        trustedDigests = effectiveTrustedDigests,
                        scenes = scenes,
                        riders = riders,
                        skins = skins,
                        huds = huds,
                        diagnostics = diagnostics,
                        quarantinedSegmentIds = quarantinedSegmentIds,
                    ) ?: run {
                        if (!segmentId.isNullOrBlank() &&
                            scenes.none { it.segmentId == segmentId && !it.segmentJsonText.isNullOrBlank() }
                        ) {
                            quarantinedSegmentIds.add(segmentId)
                        }
                    }
                }
            }
        }

        // 3. Scan local sandbox directory directly (NEVER trust any user-supplied index.json)
        if (localPacksRootDir != null && localPacksRootDir.exists() && localPacksRootDir.isDirectory) {
            scanLocalSandboxPacks(
                localRoot = localPacksRootDir,
                immutableDemoIds = immutableDemoIds,
                immutableDemoPaths = immutableDemoPaths,
                scenes = scenes,
                riders = riders,
                skins = skins,
                huds = huds,
                diagnostics = diagnostics,
                quarantinedSegmentIds = quarantinedSegmentIds,
            )
        }

        return PackCatalogSnapshot(
            scenes = scenes,
            riders = riders,
            skins = skins,
            huds = huds,
            diagnostics = diagnostics,
            quarantinedSegmentIds = quarantinedSegmentIds.toSet(),
            thirdPartyNoticesText = noticesText,
            indexLoaded = indexLoaded,
            demoMode = demoMode,
        )
    }

    private fun loadBundledPack(
        assetSource: PackBinaryAssetSource,
        source: PackSource,
        relativePath: String,
        expectedDigest: String,
        segmentId: String?,
        expectedWhitelist: Set<OfficialTrustWhitelistEntry>?,
        trustedDigests: Set<String> = emptySet(),
        scenes: MutableList<LoadedPack<ScenePackEntry>>,
        riders: MutableList<LoadedPack<RiderPackEntry>>,
        skins: MutableList<LoadedPack<SkinPackEntry>>,
        huds: MutableList<LoadedPack<HudPackEntry>>,
        diagnostics: MutableList<PackDiagnostic>,
        quarantinedSegmentIds: MutableSet<String>,
    ): PackManifest? {
        val packDirPrefix = "packs/$relativePath"
        val manifestBytes = assetSource.readBytes("$packDirPrefix/manifest.json")
        if (manifestBytes == null) {
            diagnostics.add(
                PackDiagnostic(
                    source = source,
                    type = null,
                    packId = null,
                    path = relativePath,
                    code = "MANIFEST_MISSING",
                    message = "缺少 $packDirPrefix/manifest.json",
                )
            )
            return null
        }
        val manifestText = manifestBytes.toString(StandardCharsets.UTF_8)
        if (OpenPackValidator.hasDuplicateJsonKeys(manifestText)) {
            diagnostics.add(
                PackDiagnostic(
                    source = source,
                    type = null,
                    packId = null,
                    path = relativePath,
                    code = "MANIFEST_DUPLICATE_KEY",
                    message = "manifest.json 包含禁止的重复键",
                )
            )
            return null
        }
        val manifestObj = runCatching { JSONObject(manifestText) }.getOrNull()
        if (manifestObj == null) {
            diagnostics.add(
                PackDiagnostic(
                    source = source,
                    type = null,
                    packId = null,
                    path = relativePath,
                    code = "MANIFEST_PARSE_ERROR",
                    message = "manifest.json 解析失败",
                )
            )
            return null
        }

        val manifestOutcome = OpenPackValidator.validateManifestJson(manifestObj)
        val manifest = when (manifestOutcome) {
            is OpenPackValidator.ValidationOutcome.Invalid -> {
                diagnostics.add(
                    PackDiagnostic(
                        source = source,
                        type = null,
                        packId = manifestObj.optString("id", "").takeIf { it.isNotBlank() },
                        path = relativePath,
                        code = manifestOutcome.code,
                        message = manifestOutcome.message,
                    )
                )
                return null
            }
            is OpenPackValidator.ValidationOutcome.Valid -> manifestOutcome.value
        }

        // Verify every declared file exists, matches declared byte size & SHA-256, and has no forbidden archive magic
        val actualFileDigests = LinkedHashMap<String, String>()
        var entryBytes: ByteArray? = null
        for (fileEntry in manifest.files) {
            val data = assetSource.readBytes("$packDirPrefix/${fileEntry.path}")
            if (data == null) {
                diagnostics.add(
                    PackDiagnostic(
                        source = source,
                        type = manifest.type,
                        packId = manifest.id,
                        path = "$relativePath/${fileEntry.path}",
                        code = "PACK_FILE_MISSING",
                        message = "声明的文件缺失: ${fileEntry.path}",
                    )
                )
                return null
            }
            if (data.size.toLong() != fileEntry.bytes) {
                diagnostics.add(
                    PackDiagnostic(
                        source = source,
                        type = manifest.type,
                        packId = manifest.id,
                        path = "$relativePath/${fileEntry.path}",
                        code = "PACK_FILE_SIZE_MISMATCH",
                        message = "文件大小与清单不符: ${fileEntry.path} (actual=${data.size}, declared=${fileEntry.bytes})",
                    )
                )
                return null
            }
            if (OpenPackValidator.hasForbiddenArchiveMagic(data)) {
                diagnostics.add(
                    PackDiagnostic(
                        source = source,
                        type = manifest.type,
                        packId = manifest.id,
                        path = "$relativePath/${fileEntry.path}",
                        code = "NESTED_ARCHIVE_MAGIC_FORBIDDEN",
                        message = "检测到伪装扩展名的压缩载荷: ${fileEntry.path}",
                    )
                )
                return null
            }
            val actualSha = OpenPackValidator.sha256Hex(data)
            if (actualSha != fileEntry.sha256) {
                diagnostics.add(
                    PackDiagnostic(
                        source = source,
                        type = manifest.type,
                        packId = manifest.id,
                        path = "$relativePath/${fileEntry.path}",
                        code = "PACK_FILE_HASH_MISMATCH",
                        message = "文件 SHA-256 校验失败: ${fileEntry.path}",
                    )
                )
                return null
            }
            actualFileDigests[fileEntry.path] = actualSha
            if (fileEntry.path == manifest.entry) {
                entryBytes = data
            }
        }

        val computedDigest = OpenPackValidator.computePackDigest(manifestObj, actualFileDigests)
        if (expectedDigest.isNotEmpty() && computedDigest != expectedDigest) {
            diagnostics.add(
                PackDiagnostic(
                    source = source,
                    type = manifest.type,
                    packId = manifest.id,
                    path = relativePath,
                    code = "PACK_DIGEST_MISMATCH",
                    message = "规范化 packDigest 不匹配 (computed=$computedDigest, index=$expectedDigest)",
                )
            )
            return null
        }

        // Official whitelist check: official source MUST be authorized by compiled whitelist or verified trusted-digests.json
        if (source == PackSource.OFFICIAL) {
            val whitelisted = expectedWhitelist?.any {
                it.type == manifest.type &&
                    it.id == manifest.id &&
                    it.version == manifest.version &&
                    it.digest == computedDigest
            } == true || computedDigest in trustedDigests
            if (!whitelisted) {
                diagnostics.add(
                    PackDiagnostic(
                        source = PackSource.OFFICIAL,
                        type = manifest.type,
                        packId = manifest.id,
                        path = relativePath,
                        code = "OFFICIAL_WHITELIST_MISMATCH",
                        message = "官方包未命中受信白名单，已拒绝加载",
                    )
                )
                return null
            }
        }

        val entryText = entryBytes?.toString(StandardCharsets.UTF_8)
        if (entryText == null || OpenPackValidator.hasDuplicateJsonKeys(entryText)) {
            diagnostics.add(
                PackDiagnostic(
                    source = source,
                    type = manifest.type,
                    packId = manifest.id,
                    path = relativePath,
                    code = "ENTRY_DUPLICATE_KEY_OR_MISSING",
                    message = "入口文件 ${manifest.entry} 缺失或包含重复键",
                )
            )
            return null
        }
        val entryObj = runCatching { JSONObject(entryText) }.getOrNull()
        if (entryObj == null) {
            diagnostics.add(
                PackDiagnostic(
                    source = source,
                    type = manifest.type,
                    packId = manifest.id,
                    path = relativePath,
                    code = "ENTRY_PARSE_ERROR",
                    message = "入口文件 ${manifest.entry} 解析失败",
                )
            )
            return null
        }

        val assetBasePath = "${AndroidPackBinaryAssetSource.DEFAULT_OPEN_PACKS_ROOT}/$packDirPrefix"
        val resolvedSegmentId = if (manifest.type == PackType.SCENE) segmentId else null
        val segmentJsonText = if (manifest.type == PackType.SCENE && !resolvedSegmentId.isNullOrBlank()) {
            val rawSeg = assetSource.readText("segments/$resolvedSegmentId.json")
            if (rawSeg == null) {
                diagnostics.add(
                    PackDiagnostic(
                        source = source,
                        type = PackType.SCENE,
                        packId = manifest.id,
                        path = "segments/$resolvedSegmentId.json",
                        code = "SEGMENT_PAYLOAD_MISSING",
                        message = "场景包声明的赛段文件缺失: segments/$resolvedSegmentId.json",
                    )
                )
                quarantinedSegmentIds.add(resolvedSegmentId)
                return null
            }
            when (val segOutcome = OpenPackValidator.validateOpenPackSegmentPayload(rawSeg, resolvedSegmentId)) {
                is OpenPackValidator.ValidationOutcome.Invalid -> {
                    diagnostics.add(
                        PackDiagnostic(
                            source = source,
                            type = PackType.SCENE,
                            packId = manifest.id,
                            path = "segments/$resolvedSegmentId.json",
                            code = segOutcome.code,
                            message = segOutcome.message,
                        )
                    )
                    quarantinedSegmentIds.add(resolvedSegmentId)
                    return null
                }
                is OpenPackValidator.ValidationOutcome.Valid -> rawSeg
            }
        } else null

        return registerValidatedDomainPack(
            source = source,
            relativePath = relativePath,
            digest = computedDigest,
            manifest = manifest,
            entryObj = entryObj,
            segmentId = resolvedSegmentId,
            segmentJsonText = segmentJsonText,
            assetBasePath = assetBasePath,
            isLocalFilesystem = false,
            scenes = scenes,
            riders = riders,
            skins = skins,
            huds = huds,
            diagnostics = diagnostics,
        )
    }

    private fun scanLocalSandboxPacks(
        localRoot: File,
        immutableDemoIds: Set<Pair<PackType, String>>,
        immutableDemoPaths: Set<String>,
        scenes: MutableList<LoadedPack<ScenePackEntry>>,
        riders: MutableList<LoadedPack<RiderPackEntry>>,
        skins: MutableList<LoadedPack<SkinPackEntry>>,
        huds: MutableList<LoadedPack<HudPackEntry>>,
        diagnostics: MutableList<PackDiagnostic>,
        quarantinedSegmentIds: MutableSet<String>,
    ) {
        val canonicalLocalRoot = runCatching { localRoot.canonicalFile.toPath() }.getOrNull() ?: return
        for (expectedType in PackType.entries) {
            val baseDomainBytes = OpenPackValidator.maxUnpackedBytesForType(expectedType)
            val typeDir = File(localRoot, expectedType.wireValue)
            if (!typeDir.exists() || !typeDir.isDirectory || Files.isSymbolicLink(typeDir.toPath())) continue

            val idDirs = typeDir.listFiles()?.sortedBy { it.name } ?: continue
            for (idDir in idDirs) {
                if (!idDir.isDirectory || Files.isSymbolicLink(idDir.toPath())) continue
                val versionDirs = idDir.listFiles()?.sortedBy { it.name } ?: continue
                for (versionDir in versionDirs) {
                    if (!versionDir.isDirectory || Files.isSymbolicLink(versionDir.toPath())) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = "${expectedType.wireValue}/${idDir.name}/${versionDir.name}",
                                code = "LOCAL_SYMLINK_FORBIDDEN",
                                message = "本地资产包目录禁止使用符号链接",
                            )
                        )
                        continue
                    }
                    val relDirPath = "${expectedType.wireValue}/${idDir.name}/${versionDir.name}"
                    val canonicalPackPath = runCatching { versionDir.canonicalFile.toPath() }.getOrNull()
                    if (canonicalPackPath == null || !canonicalPackPath.startsWith(canonicalLocalRoot)) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = relDirPath,
                                code = "LOCAL_SANDBOX_ESCAPE",
                                message = "本地资产包路径越出沙盒目录",
                            )
                        )
                        continue
                    }

                    // For v0.2 skin packs declaring local WebP/JPEG hero artwork, allow up to 3 MiB unpacked
                    // while preserving the strict 1 MiB cap for v0.1 skins and non-artwork packs.
                    val maxDomainBytes = if (expectedType == PackType.SKIN) {
                        val preManifest = File(versionDir, "manifest.json")
                        val isV2SkinWithHero = preManifest.isFile &&
                            !Files.isSymbolicLink(preManifest.toPath()) &&
                            preManifest.length() in 1L..OpenPackValidator.allowedManifestFileMaxBytes &&
                            runCatching {
                                val text = preManifest.readText(StandardCharsets.UTF_8)
                                text.contains("\"0.2.") &&
                                    (text.contains("\"image/webp\"") || text.contains("\"image/jpeg\""))
                            }.getOrDefault(false)
                        OpenPackValidator.maxUnpackedBytesForType(expectedType, allowSkinV2Artwork = isV2SkinWithHero)
                    } else {
                        baseDomainBytes
                    }

                    // Walk every file inside versionDir strictly BEFORE reading bytes:
                    // enforce file count <= 1024, single-file & total unpacked byte ceilings, no symlinks, no traversal.
                    val actualFiles = LinkedHashMap<String, File>()
                    var containerViolation: Pair<String, String>? = null
                    var totalUnpackedBytes = 0L
                    var seenFileCount = 0
                    versionDir.walkTopDown().forEach { f ->
                        if (containerViolation != null) return@forEach
                        if (f == versionDir) return@forEach
                        if (Files.isSymbolicLink(f.toPath())) {
                            containerViolation = "LOCAL_SYMLINK_FORBIDDEN" to "检测到非法符号链接: ${f.name}"
                            return@forEach
                        }
                        if (f.isFile) {
                            seenFileCount += 1
                            if (seenFileCount > OpenPackValidator.MAX_PACK_FILE_COUNT + 1) {
                                containerViolation = "LOCAL_FILE_COUNT_EXCEEDED" to "本地包文件数量超过上限 (${OpenPackValidator.MAX_PACK_FILE_COUNT})"
                                return@forEach
                            }
                            val fileLen = f.length()
                            if (fileLen < 0L || fileLen > maxDomainBytes) {
                                containerViolation = "LOCAL_FILE_SIZE_BUDGET_EXCEEDED" to "本地文件体积超过域上限 ($maxDomainBytes B): ${f.name}"
                                return@forEach
                            }
                            totalUnpackedBytes += fileLen
                            if (totalUnpackedBytes > maxDomainBytes) {
                                containerViolation = "LOCAL_TOTAL_SIZE_BUDGET_EXCEEDED" to "本地包总解压体积超过域上限 ($maxDomainBytes B)"
                                return@forEach
                            }
                            val rel = f.relativeTo(versionDir).invariantSeparatorsPath
                            if (rel != "manifest.json" && !OpenPackValidator.isSafePackRelativePath(rel)) {
                                containerViolation = "UNSAFE_LOCAL_FILE" to "本地包包含非法或禁用文件: $rel"
                                return@forEach
                            }
                            val canonicalFile = runCatching { f.canonicalFile.toPath() }.getOrNull()
                            if (canonicalFile == null || !canonicalFile.startsWith(canonicalPackPath)) {
                                containerViolation = "LOCAL_SANDBOX_ESCAPE" to "文件越出包沙盒: $rel"
                                return@forEach
                            }
                            actualFiles[rel] = f
                        }
                    }
                    if (containerViolation != null) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = relDirPath,
                                code = containerViolation!!.first,
                                message = containerViolation!!.second,
                            )
                        )
                        continue
                    }

                    val manifestFile = actualFiles["manifest.json"]
                    if (manifestFile == null) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = relDirPath,
                                code = "LOCAL_MANIFEST_MISSING",
                                message = "本地包缺少 manifest.json",
                            )
                        )
                        continue
                    }
                    if (manifestFile.length() > OpenPackValidator.allowedManifestFileMaxBytes) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = relDirPath,
                                code = "LOCAL_MANIFEST_TOO_LARGE",
                                message = "manifest.json 超过 1 MiB 读取上限",
                            )
                        )
                        continue
                    }

                    val manifestText = runCatching { manifestFile.readText(StandardCharsets.UTF_8) }.getOrNull()
                    if (manifestText == null || OpenPackValidator.hasDuplicateJsonKeys(manifestText)) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = relDirPath,
                                code = "LOCAL_MANIFEST_DUPLICATE_KEY",
                                message = "本地包 manifest.json 无法读取或包含禁止的重复键",
                            )
                        )
                        continue
                    }
                    val manifestObj = runCatching { JSONObject(manifestText) }.getOrNull()
                    if (manifestObj == null) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = expectedType,
                                packId = idDir.name,
                                path = relDirPath,
                                code = "LOCAL_MANIFEST_PARSE_ERROR",
                                message = "本地包 manifest.json 解析失败",
                            )
                        )
                        continue
                    }

                    val manifestOutcome = OpenPackValidator.validateManifestJson(manifestObj, expectedType = expectedType)
                    val manifest = when (manifestOutcome) {
                        is OpenPackValidator.ValidationOutcome.Invalid -> {
                            diagnostics.add(
                                PackDiagnostic(
                                    source = PackSource.LOCAL,
                                    type = expectedType,
                                    packId = manifestObj.optString("id", idDir.name),
                                    path = relDirPath,
                                    code = manifestOutcome.code,
                                    message = manifestOutcome.message,
                                )
                            )
                            continue
                        }
                        is OpenPackValidator.ValidationOutcome.Valid -> manifestOutcome.value
                    }

                    // Directory coordinates must match manifest id/version (prevents shadowing / in-place spoofing)
                    if (manifest.id != idDir.name || manifest.version != versionDir.name) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = manifest.type,
                                packId = manifest.id,
                                path = relDirPath,
                                code = "LOCAL_DIR_COORDINATE_MISMATCH",
                                message = "本地包目录必须严格匹配 <type>/<id>/<version>",
                            )
                        )
                        continue
                    }

                    // Built-in demo packs are immutable and cannot be overridden by local packs
                    if ((manifest.type to manifest.id) in immutableDemoIds ||
                        relDirPath.lowercase(Locale.ROOT) in immutableDemoPaths
                    ) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = manifest.type,
                                packId = manifest.id,
                                path = relDirPath,
                                code = "DEMO_PACK_OVERRIDE_FORBIDDEN",
                                message = "内置示范包不可被本地包覆盖: ${manifest.id}",
                            )
                        )
                        continue
                    }

                    // Strict 1:1 coverage between declared files[] and on-disk files (excluding manifest.json)
                    val declaredByPath = manifest.files.associateBy { it.path }
                    val actualNonManifestPaths = actualFiles.keys.filter { it != "manifest.json" }.toSet()
                    if (actualNonManifestPaths != declaredByPath.keys) {
                        val undeclared = actualNonManifestPaths - declaredByPath.keys
                        val missing = declaredByPath.keys - actualNonManifestPaths
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = manifest.type,
                                packId = manifest.id,
                                path = relDirPath,
                                code = "LOCAL_FILE_INVENTORY_MISMATCH",
                                message = "本地包文件与清单不符 (undeclared=$undeclared, missing=$missing)",
                            )
                        )
                        continue
                    }

                    val computedFileDigests = LinkedHashMap<String, String>()
                    var entryBytes: ByteArray? = null
                    var hashFailed = false
                    for ((rel, fileEntry) in declaredByPath) {
                        val f = actualFiles.getValue(rel)
                        val bytes = runCatching { f.readBytes() }.getOrNull()
                        if (bytes == null || bytes.size.toLong() != fileEntry.bytes) {
                            diagnostics.add(
                                PackDiagnostic(
                                    source = PackSource.LOCAL,
                                    type = manifest.type,
                                    packId = manifest.id,
                                    path = "$relDirPath/$rel",
                                    code = "LOCAL_FILE_SIZE_MISMATCH",
                                    message = "本地文件大小校验失败: $rel",
                                )
                            )
                            hashFailed = true
                            break
                        }
                        if (OpenPackValidator.hasForbiddenArchiveMagic(bytes)) {
                            diagnostics.add(
                                PackDiagnostic(
                                    source = PackSource.LOCAL,
                                    type = manifest.type,
                                    packId = manifest.id,
                                    path = "$relDirPath/$rel",
                                    code = "NESTED_ARCHIVE_MAGIC_FORBIDDEN",
                                    message = "本地文件包含禁止的压缩包魔数: $rel",
                                )
                            )
                            hashFailed = true
                            break
                        }
                        val sha = OpenPackValidator.sha256Hex(bytes)
                        if (sha != fileEntry.sha256) {
                            diagnostics.add(
                                PackDiagnostic(
                                    source = PackSource.LOCAL,
                                    type = manifest.type,
                                    packId = manifest.id,
                                    path = "$relDirPath/$rel",
                                    code = "LOCAL_FILE_HASH_MISMATCH",
                                    message = "本地文件 SHA-256 校验失败: $rel",
                                )
                            )
                            hashFailed = true
                            break
                        }
                        computedFileDigests[rel] = sha
                        if (rel == manifest.entry) entryBytes = bytes
                    }
                    if (hashFailed) continue

                    val computedDigest = OpenPackValidator.computePackDigest(manifestObj, computedFileDigests)
                    val entryText = entryBytes?.toString(StandardCharsets.UTF_8)
                    if (entryText == null || OpenPackValidator.hasDuplicateJsonKeys(entryText)) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = manifest.type,
                                packId = manifest.id,
                                path = relDirPath,
                                code = "LOCAL_ENTRY_DUPLICATE_KEY",
                                message = "本地入口文件 ${manifest.entry} 缺失或包含禁止的重复键",
                            )
                        )
                        continue
                    }
                    val entryObj = runCatching { JSONObject(entryText) }.getOrNull()
                    if (entryObj == null) {
                        diagnostics.add(
                            PackDiagnostic(
                                source = PackSource.LOCAL,
                                type = manifest.type,
                                packId = manifest.id,
                                path = relDirPath,
                                code = "LOCAL_ENTRY_PARSE_ERROR",
                                message = "本地入口文件 ${manifest.entry} 解析失败",
                            )
                        )
                        continue
                    }

                    registerValidatedDomainPack(
                        source = PackSource.LOCAL,
                        relativePath = relDirPath,
                        digest = computedDigest,
                        manifest = manifest,
                        entryObj = entryObj,
                        segmentId = null,
                        segmentJsonText = null,
                        assetBasePath = versionDir.canonicalPath,
                        isLocalFilesystem = true,
                        scenes = scenes,
                        riders = riders,
                        skins = skins,
                        huds = huds,
                        diagnostics = diagnostics,
                    )
                    // Intentionally NEVER add a failing LOCAL pack's segmentId into quarantinedSegmentIds:
                    // an untrusted/broken local pack sharing a segmentId with a built-in demo or official
                    // route must be rejected cleanly with diagnostics without falsely quarantining built-ins.
                }
            }
        }
    }

    private fun registerValidatedDomainPack(
        source: PackSource,
        relativePath: String,
        digest: String,
        manifest: PackManifest,
        entryObj: JSONObject,
        segmentId: String?,
        segmentJsonText: String?,
        assetBasePath: String,
        isLocalFilesystem: Boolean,
        scenes: MutableList<LoadedPack<ScenePackEntry>>,
        riders: MutableList<LoadedPack<RiderPackEntry>>,
        skins: MutableList<LoadedPack<SkinPackEntry>>,
        huds: MutableList<LoadedPack<HudPackEntry>>,
        diagnostics: MutableList<PackDiagnostic>,
    ): PackManifest? {
        when (manifest.type) {
            PackType.SCENE -> {
                when (val outcome = OpenPackValidator.validateSceneEntry(entryObj)) {
                    is OpenPackValidator.ValidationOutcome.Invalid -> {
                        diagnostics.add(
                            PackDiagnostic(source, PackType.SCENE, manifest.id, relativePath, outcome.code, outcome.message)
                        )
                        return null
                    }
                    is OpenPackValidator.ValidationOutcome.Valid -> {
                        val effectiveSegmentId = segmentId ?: outcome.value.segments.firstOrNull()?.id
                        scenes.add(
                            LoadedPack(
                                source = source,
                                relativePath = relativePath,
                                digest = digest,
                                manifest = manifest,
                                entry = outcome.value,
                                segmentId = effectiveSegmentId,
                                segmentJsonText = segmentJsonText,
                                assetBasePath = assetBasePath,
                                isLocalFilesystem = isLocalFilesystem,
                            )
                        )
                    }
                }
            }
            PackType.RIDER -> {
                when (val outcome = OpenPackValidator.validateRiderEntry(entryObj)) {
                    is OpenPackValidator.ValidationOutcome.Invalid -> {
                        diagnostics.add(
                            PackDiagnostic(source, PackType.RIDER, manifest.id, relativePath, outcome.code, outcome.message)
                        )
                        return null
                    }
                    is OpenPackValidator.ValidationOutcome.Valid -> {
                        riders.add(
                            LoadedPack(
                                source = source,
                                relativePath = relativePath,
                                digest = digest,
                                manifest = manifest,
                                entry = outcome.value,
                                assetBasePath = assetBasePath,
                                isLocalFilesystem = isLocalFilesystem,
                            )
                        )
                    }
                }
            }
            PackType.SKIN -> {
                val heroRef = entryObj.optString("heroArtworkRef", "").trim().takeIf { it.isNotEmpty() }
                val heroBytes = if (heroRef != null && isLocalFilesystem) {
                    val f = File(assetBasePath, heroRef)
                    if (f.isFile && f.length() <= OpenPackValidator.SKIN_V2_HERO_MAX_BYTES) runCatching { f.readBytes() }.getOrNull() else null
                } else null
                when (val outcome = OpenPackValidator.validateSkinEntry(entryObj, manifest = manifest, heroArtworkBytes = heroBytes)) {
                    is OpenPackValidator.ValidationOutcome.Invalid -> {
                        diagnostics.add(
                            PackDiagnostic(source, PackType.SKIN, manifest.id, relativePath, outcome.code, outcome.message)
                        )
                        return null
                    }
                    is OpenPackValidator.ValidationOutcome.Valid -> {
                        skins.add(
                            LoadedPack(
                                source = source,
                                relativePath = relativePath,
                                digest = digest,
                                manifest = manifest,
                                entry = outcome.value,
                                assetBasePath = assetBasePath,
                                isLocalFilesystem = isLocalFilesystem,
                            )
                        )
                    }
                }
            }
            PackType.HUD -> {
                when (val outcome = OpenPackValidator.validateHudEntry(entryObj, manifestSchemaVersion = manifest.schemaVersion)) {
                    is OpenPackValidator.ValidationOutcome.Invalid -> {
                        diagnostics.add(
                            PackDiagnostic(source, PackType.HUD, manifest.id, relativePath, outcome.code, outcome.message)
                        )
                        return null
                    }
                    is OpenPackValidator.ValidationOutcome.Valid -> {
                        huds.add(
                            LoadedPack(
                                source = source,
                                relativePath = relativePath,
                                digest = digest,
                                manifest = manifest,
                                entry = outcome.value,
                                assetBasePath = assetBasePath,
                                isLocalFilesystem = isLocalFilesystem,
                            )
                        )
                    }
                }
            }
        }
        return manifest
    }

    companion object {
        const val INDEX_FILENAME = "index.json"
        const val THIRD_PARTY_NOTICES_FILENAME = "THIRD_PARTY_NOTICES.generated.txt"
        const val LOCAL_PACKS_SUBDIR = "packs/local"
    }
}
