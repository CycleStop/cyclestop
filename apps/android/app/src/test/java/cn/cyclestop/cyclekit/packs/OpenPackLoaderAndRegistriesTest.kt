package cn.cyclestop.cyclekit.packs

import androidx.compose.ui.text.font.FontFamily
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.catalog.DirectoryCatalogAssetSource
import cn.cyclestop.cyclekit.catalog.OfflineCatalogRepository
import cn.cyclestop.cyclekit.ride.RideCatalogAssetReader
import cn.cyclestop.cyclekit.ride.RideSessionCommandAssembler
import cn.cyclestop.cyclekit.ride.RideStartAssemblyResult
import cn.cyclestop.cyclekit.ui.ActiveRideConfig
import cn.cyclestop.cyclekit.ui.RideLaunchKind
import cn.cyclestop.cyclekit.ui.buildLightweightRideLaunchConfigJson
import cn.cyclestop.cyclekit.ui.components.SceneVisualRegistry
import cn.cyclestop.cyclekit.ui.theme.CycleStopFontFamilies
import cn.cyclestop.cyclekit.ui.theme.CycleStopFontProvider
import cn.cyclestop.cyclekit.ui.theme.DarkCycleStopColors
import cn.cyclestop.cyclekit.ui.theme.HomeHeroArt
import cn.cyclestop.cyclekit.ui.theme.InMemoryPreferencesBackend
import cn.cyclestop.cyclekit.ui.theme.LightCycleStopColors
import cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore
import cn.cyclestop.cyclekit.ui.theme.ThemeSkinCompiler
import cn.cyclestop.cyclekit.viewport.CycleKit3dConfigMessage
import cn.cyclestop.cyclekit.viewport.CycleKit3dQualityTier
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files

class OpenPackLoaderAndRegistriesTest {

    private fun resolveAppDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".").canonicalFile
        return when {
            File(cwd, "build.gradle.kts").exists() && File(cwd, "src/main").isDirectory -> cwd
            File(cwd, "app/build.gradle.kts").exists() -> File(cwd, "app")
            else -> File(cwd, "apps/android/app")
        }
    }

    private fun locateStagedOpenPacksDir(): File {
        val explicitProp = System.getProperty("cyclestop.openPacks.stagedDir")?.trim().orEmpty()
        if (explicitProp.isNotEmpty()) {
            val fromProp = File(explicitProp)
            check(File(fromProp, "index.json").isFile) {
                "Missing staged open-packs index.json at systemProperty cyclestop.openPacks.stagedDir=${fromProp.absolutePath}"
            }
            return fromProp
        }
        val appDir = resolveAppDir()
        val mode = BuildConfig.PACK_MODE
        // Strictly resolve ONLY the current build mode's staged output — never fall back to another mode's cache!
        val relBase = if (mode == "official") "build/official/generated/openPacks/$mode/staged" else "build/generated/openPacks/$mode/staged"
        val stagedDir = File(appDir, relBase)
        check(File(stagedDir, "index.json").isFile) {
            "Missing current-mode staged open-packs dir for mode=$mode at ${stagedDir.absolutePath}"
        }
        return stagedDir
    }

    private fun locateDesktopResourcesDir(): File {
        val stagedDir = locateStagedOpenPacksDir()
        val root = Files.createTempDirectory("cyclekit-public-synth-catalog").toFile().apply { deleteOnExit() }
        val worldsDir = File(root, "worlds").apply { mkdirs() }
        val segsDir = File(root, "segments").apply { mkdirs() }
        File(root, "workouts").mkdirs()
        val fixtureWorldId = cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first()
        File(worldsDir, "$fixtureWorldId.json").writeText(
            JSONObject().apply {
                put("id", fixtureWorldId)
                put("name", "Synthetic Catalog World 1")
            }.toString(2),
            StandardCharsets.UTF_8,
        )
        val baseSeg = JSONObject(File(stagedDir, "segments/csp-synth-short-climb.json").readText(StandardCharsets.UTF_8))
        for ((segId, dirVal) in listOf("synth-catalog-seg-1" to 1, "synth-catalog-seg-2" to -1)) {
            val copyObj = JSONObject(baseSeg.toString()).apply {
                put("id", segId)
                put("name", "Synthetic Catalog Route $segId")
                put("worldBinding", JSONObject().put("worldId", fixtureWorldId).put("direction", dirVal))
            }
            File(segsDir, "$segId.json").writeText(copyObj.toString(2), StandardCharsets.UTF_8)
        }
        return root
    }

    private fun locateSpecValidVectorsDir(): File {
        val appDir = resolveAppDir()
        return File(appDir, "../../../spec/asset-packs/v0.1/vectors/valid").canonicalFile
    }

    @Test
    fun loadsAllStagedDemoPacksWithExactCanonicalDigestsNoticesAndLaunch() {
        assumeTrue("Demo-staged 5-pack contract test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val hasHairpins = File(stagedDir, "packs/scene/hairpins/manifest.json").isFile
        val loader = PackLoader(
            bundledOpenPacks = DirectoryPackBinaryAssetSource(stagedDir),
            demoMode = true,
        )
        val snap = loader.loadAll()

        assertTrue("Expected index.json to load cleanly", snap.indexLoaded)
        assertTrue("Expected 0 diagnostics, got: ${snap.diagnostics}", snap.diagnostics.isEmpty())
        val expectedSceneCount = if (hasHairpins) 2 else 1
        val expectedPackCount = if (hasHairpins) 5 else 4
        assertEquals(expectedSceneCount, snap.scenes.size)
        assertEquals(1, snap.riders.size)
        assertEquals(1, snap.skins.size)
        assertEquals(1, snap.huds.size)
        assertEquals(expectedPackCount, snap.allLoadedPacks().size)

        val scenePaths = snap.scenes.map { it.relativePath }.toSet()
        val expectedScenePaths = if (hasHairpins) setOf("scene/short-climb", "scene/hairpins") else setOf("scene/short-climb")
        assertEquals(expectedScenePaths, scenePaths)
        assertEquals("rider/basic", snap.riders.single().relativePath)
        assertEquals("skin/slate", snap.skins.single().relativePath)
        assertEquals("hud/minimal", snap.huds.single().relativePath)

        // Only scene packs carry segmentId + v2 segment payload
        val segIds = snap.scenes.mapNotNull { it.segmentId }.toSet()
        val expectedSegIds = if (hasHairpins) {
            setOf("csp-synth-short-climb", "csp-synth-alpine-hairpins")
        } else {
            setOf("csp-synth-short-climb")
        }
        assertEquals(expectedSegIds, segIds)
        assertTrue(snap.scenes.all { !it.segmentJsonText.isNullOrBlank() })
        assertTrue(snap.riders.all { it.segmentId == null })
        assertTrue(snap.skins.all { it.segmentId == null })
        assertTrue(snap.huds.all { it.segmentId == null })

        // THIRD_PARTY_NOTICES readable text present and includes full root third-party notices
        val repoRootNotices = File(resolveAppDir(), "../../../THIRD_PARTY_NOTICES.generated.txt").canonicalFile
        assertTrue(
            "Expected THIRD_PARTY_NOTICES.generated.txt to contain full root notices (>= ${repoRootNotices.length()}B, actual=${snap.thirdPartyNoticesText.length})",
            snap.thirdPartyNoticesText.toByteArray(StandardCharsets.UTF_8).size >= repoRootNotices.length().toInt()
        )
        val firstNonBlankRootLine = repoRootNotices.readText(StandardCharsets.UTF_8)
            .lineSequence()
            .first { it.isNotBlank() }
            .trim()
        assertTrue(
            "Expected root THIRD_PARTY_NOTICES header '$firstNonBlankRootLine' inside staged notices",
            snap.thirdPartyNoticesText.contains(firstNonBlankRootLine)
        )

        // Real prepared scene segments assemble cleanly for RideSessionCommandAssembler ROUTE_SIM launch
        val openPackReader = RideCatalogAssetReader { rel ->
            val f = File(stagedDir, rel.trimStart('/'))
            if (f.isFile) f.readText(StandardCharsets.UTF_8) else null
        }
        val assembler = RideSessionCommandAssembler(openPackReader)
        for (segId in expectedSegIds) {
            val launchCfg = JSONObject().apply {
                put("launchKind", "ROUTE_SIM")
                put("title", segId)
                put("worldId", segId)
                put("segmentId", segId)
                put("ownerScope", "guest")
            }.toString()
            val res = assembler.assembleStartCommands(launchCfg)
            assertTrue("Expected ROUTE_SIM launch assembly to succeed for $segId, got $res", res is RideStartAssemblyResult.Success)
        }

        // Verbatim attribution preserved on all 4 domains
        for (pack in snap.allLoadedPacks()) {
            assertTrue(pack.manifest.author.name.isNotBlank())
            assertTrue(pack.manifest.license.isNotBlank())
            assertTrue(pack.manifest.rights.isNotEmpty())
            assertTrue(pack.digest.startsWith("sha256:"))
            assertEquals(7 + 64, pack.digest.length)
            assertTrue(pack.manifest.formatCardAuthorLine().startsWith(pack.manifest.author.name))
        }
    }

    @Test
    fun removingSecondSceneHairpinsKeepsShortClimbAndOtherThreeDomainsHealthy() {
        assumeTrue("Demo-staged scene pack test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val tempRoot = Files.createTempDirectory("open-packs-no-hairpins").toFile()
        try {
            stagedDir.copyRecursively(tempRoot, overwrite = true)

            // Remove hairpins pack + segment + index entry
            File(tempRoot, "packs/scene/hairpins").deleteRecursively()
            File(tempRoot, "segments/csp-synth-alpine-hairpins.json").delete()
            val indexFile = File(tempRoot, "index.json")
            val indexObj = JSONObject(indexFile.readText(StandardCharsets.UTF_8))
            val origPacks = indexObj.getJSONArray("packs")
            val filteredPacks = JSONArray()
            for (i in 0 until origPacks.length()) {
                val p = origPacks.getJSONObject(i)
                if (p.optString("path") != "scene/hairpins") {
                    filteredPacks.put(p)
                }
            }
            indexObj.put("packs", filteredPacks)
            indexFile.writeText(indexObj.toString(2), StandardCharsets.UTF_8)

            val loader = PackLoader(
                bundledOpenPacks = DirectoryPackBinaryAssetSource(tempRoot),
                demoMode = true,
            )
            val manager = OpenPackHostManager(loader, InMemoryPackSelectionStore(), isDemoMode = true)
            val state = manager.reload()

            assertTrue("Expected 0 diagnostics after removing hairpins: ${state.snapshot.diagnostics}", state.snapshot.diagnostics.isEmpty())
            assertEquals(1, state.snapshot.scenes.size)
            assertEquals("scene/short-climb", state.snapshot.scenes.single().relativePath)
            assertEquals("csp-synth-short-climb", state.snapshot.scenes.single().segmentId)
            assertEquals(1, state.snapshot.riders.size)
            assertEquals(1, state.snapshot.skins.size)
            assertEquals(1, state.snapshot.huds.size)
            assertEquals("scene/short-climb", state.activeScene?.relativePath)

            val routes = manager.sceneRegistry.buildCatalogRoutes()
            assertEquals(listOf("csp-synth-short-climb"), routes.map { it.segmentId })
            val gate = manager.evaluateLaunchSafetyGate(
                launchKindName = "ROUTE_SIM",
                route = routes.single(),
                segmentJsonPresent = manager.sceneRegistry.loadSegmentJson("csp-synth-short-climb") != null,
            )
            assertTrue("Expected short-climb launch allowed when hairpins removed", gate.allowed)
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun trustModelBlocksDemoOverrideSelfCertificationUnwhitelistedOfficialAndTamperedLocal() {
        assumeTrue("Demo-staged trust override test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val vectorsDir = locateSpecValidVectorsDir()
        val tempLocal = Files.createTempDirectory("open-packs-local-sandbox").toFile()
        try {
            // 1. Valid local community creative skin (arbitrary warm/purple palette, non-official aesthetic)
            val validSkinSrc = File(vectorsDir, "skin-community-creative")
            val validSkinManifest = JSONObject(File(validSkinSrc, "manifest.json").readText(StandardCharsets.UTF_8))
            val validSkinId = validSkinManifest.getString("id")
            val validSkinVer = validSkinManifest.getString("version")
            val validSkinDst = File(tempLocal, "skin/$validSkinId/$validSkinVer").apply { mkdirs() }
            validSkinSrc.copyRecursively(validSkinDst, overwrite = true)

            // 2. Local pack attempting to override built-in demo skin id -> MUST be blocked
            val demoSkinDir = File(stagedDir, "packs/skin/slate")
            val demoSkinManifest = JSONObject(File(demoSkinDir, "manifest.json").readText(StandardCharsets.UTF_8))
            val demoOverrideDst = File(
                tempLocal,
                "skin/${demoSkinManifest.getString("id")}/${demoSkinManifest.getString("version")}"
            ).apply { mkdirs() }
            demoSkinDir.copyRecursively(demoOverrideDst, overwrite = true)

            // 3. Local pack attempting manifest self-certification ("official": true) -> MUST be rejected
            val selfCertDst = File(tempLocal, "skin/org.attacker.fake-official/1.0.0").apply { mkdirs() }
            validSkinSrc.copyRecursively(selfCertDst, overwrite = true)
            val selfCertManifest = JSONObject(File(selfCertDst, "manifest.json").readText(StandardCharsets.UTF_8)).apply {
                put("id", "org.attacker.fake-official")
                put("official", true)
            }
            File(selfCertDst, "manifest.json").writeText(selfCertManifest.toString(2), StandardCharsets.UTF_8)

            // 4. Local pack with tampered file SHA-256 -> MUST be rejected
            val tamperedDst = File(tempLocal, "skin/org.community.tampered/1.0.0").apply { mkdirs() }
            validSkinSrc.copyRecursively(tamperedDst, overwrite = true)
            val tamperedManifest = JSONObject(File(tamperedDst, "manifest.json").readText(StandardCharsets.UTF_8)).apply {
                put("id", "org.community.tampered")
            }
            File(tamperedDst, "manifest.json").writeText(tamperedManifest.toString(2), StandardCharsets.UTF_8)
            File(tamperedDst, "skin.json").appendText("\n") // tampers bytes & SHA-256

            // 5. Local pack with undeclared extra file -> MUST be rejected
            val extraFileDst = File(tempLocal, "skin/org.community.undeclared/1.0.0").apply { mkdirs() }
            validSkinSrc.copyRecursively(extraFileDst, overwrite = true)
            val extraManifest = JSONObject(File(extraFileDst, "manifest.json").readText(StandardCharsets.UTF_8)).apply {
                put("id", "org.community.undeclared")
            }
            File(extraFileDst, "manifest.json").writeText(extraManifest.toString(2), StandardCharsets.UTF_8)
            File(extraFileDst, "sneaky.txt").writeText("undeclared", StandardCharsets.UTF_8)

            // 6. Fake user index.json at local root -> MUST be completely ignored
            File(tempLocal, "index.json").writeText("""{"schemaVersion":"0.1.0","packs":[{"source":"official"}]}""", StandardCharsets.UTF_8)

            val loader = PackLoader(
                bundledOpenPacks = DirectoryPackBinaryAssetSource(stagedDir),
                localPacksRootDir = tempLocal,
                officialOpenPacks = DirectoryPackBinaryAssetSource(stagedDir),
                officialTrustWhitelist = setOf(
                    OfficialTrustWhitelistEntry(
                        type = PackType.SKIN,
                        id = "cn.cyclestop.fake.unmatched",
                        version = "1.0.0",
                        digest = "sha256:" + "0".repeat(64),
                    )
                ),
                demoMode = false,
            )
            val snap = loader.loadAll()

            // Community creative skin loaded cleanly with LOCAL source and compiles into valid theme
            val loadedCreative = snap.skins.firstOrNull { it.manifest.id == validSkinId }
            assertNotNull("Expected valid community creative skin to load from local sandbox", loadedCreative)
            assertEquals(PackSource.LOCAL, loadedCreative!!.source)
            val compiledLight = ThemeSkinCompiler.compile(loadedCreative.entry, darkTheme = false, LightCycleStopColors)
            val compiledDark = ThemeSkinCompiler.compile(loadedCreative.entry, darkTheme = true, DarkCycleStopColors)
            assertNotEquals(LightCycleStopColors.bg, compiledLight.bg)
            assertNotEquals(DarkCycleStopColors.bg, compiledDark.bg)

            // All 4 attacks rejected & quarantined
            val diagCodes = snap.diagnostics.map { it.code }.toSet()
            assertTrue("Expected DEMO_PACK_OVERRIDE_FORBIDDEN in $diagCodes", "DEMO_PACK_OVERRIDE_FORBIDDEN" in diagCodes)
            assertTrue("Expected SELF_CERTIFICATION_FORBIDDEN in $diagCodes", "SELF_CERTIFICATION_FORBIDDEN" in diagCodes)
            assertTrue("Expected LOCAL_FILE_SIZE_MISMATCH or LOCAL_FILE_HASH_MISMATCH in $diagCodes",
                "LOCAL_FILE_SIZE_MISMATCH" in diagCodes || "LOCAL_FILE_HASH_MISMATCH" in diagCodes)
            assertTrue("Expected LOCAL_FILE_INVENTORY_MISMATCH in $diagCodes", "LOCAL_FILE_INVENTORY_MISMATCH" in diagCodes)
            assertTrue("Expected OFFICIAL_WHITELIST_MISMATCH in $diagCodes", "OFFICIAL_WHITELIST_MISMATCH" in diagCodes)

            // Zero unauthorized official packs loaded
            assertTrue(snap.allLoadedPacks().none { it.source == PackSource.OFFICIAL })
        } finally {
            tempLocal.deleteRecursively()
        }
    }

    @Test
    fun selectionPersistenceDomainIsolatedFallbackRideFreezeAndLaunchSafetyGate() {
        assumeTrue("Demo-staged 4-domain persistence test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val prefsBackend = InMemoryPreferencesBackend()
        val prefsStore = CycleKitPreferencesStore(prefsBackend)
        val loader = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = true)
        val manager = OpenPackHostManager(loader, prefsStore, isDemoMode = true)

        val initial = manager.reload()
        val shortClimb = initial.snapshot.scenes.first { it.relativePath == "scene/short-climb" }
        val chosenScene = initial.snapshot.scenes.firstOrNull { it.relativePath == "scene/hairpins" } ?: shortClimb
        val basicRider = initial.snapshot.riders.single()
        val slateSkin = initial.snapshot.skins.single()
        val minimalHud = initial.snapshot.huds.single()

        // Persist selections across all 4 domains by (source, type, id, version, digest)
        assertTrue(manager.selectPack(PackType.SCENE, chosenScene.selectionKey))
        assertTrue(manager.selectPack(PackType.RIDER, basicRider.selectionKey))
        assertTrue(manager.selectPack(PackType.SKIN, slateSkin.selectionKey))
        assertTrue(manager.selectPack(PackType.HUD, minimalHud.selectionKey))
        assertEquals(chosenScene.selectionKey, prefsStore.getSelection(PackType.SCENE))

        // Ride freeze blocks mid-ride switching without mutating active state
        manager.setRideFrozen(true)
        assertFalse(manager.selectPack(PackType.SCENE, shortClimb.selectionKey))
        assertFalse(manager.selectPack(PackType.SKIN, null))
        assertEquals(chosenScene.selectionKey, manager.state.value.activeScene?.selectionKey)
        assertEquals(slateSkin.selectionKey, manager.state.value.activeSkin?.selectionKey)
        manager.setRideFrozen(false)

        // Corrupt ONLY the persisted SKIN digest -> ONLY SKIN falls back; SCENE/RIDER/HUD remain intact!
        prefsStore.setSelection(
            PackType.SKIN,
            slateSkin.selectionKey.copy(digest = "sha256:" + "f".repeat(64))
        )
        val reloaded = OpenPackHostManager(loader, prefsStore, isDemoMode = true).reload()
        assertEquals(chosenScene.selectionKey, reloaded.activeScene?.selectionKey)
        assertEquals(basicRider.selectionKey, reloaded.activeRider?.selectionKey)
        assertEquals(minimalHud.selectionKey, reloaded.activeHud?.selectionKey)
        assertEquals(slateSkin.selectionKey, reloaded.activeSkin?.selectionKey) // fell back to demo/skin/slate
        assertTrue(reloaded.fallbackNotices.containsKey(PackType.SKIN))
        assertFalse(reloaded.fallbackNotices.containsKey(PackType.SCENE))
        assertFalse(reloaded.fallbackNotices.containsKey(PackType.RIDER))
        assertFalse(reloaded.fallbackNotices.containsKey(PackType.HUD))

        // Launch safety gate blocks missing / corrupted route safety data
        val missingRoute = manager.evaluateLaunchSafetyGate("ROUTE_SIM", route = null, segmentJsonPresent = false)
        assertFalse(missingRoute.allowed)
        assertEquals("MISSING_SAFETY_ROUTE_DATA", missingRoute.code)

        val validRoute = manager.sceneRegistry.buildCatalogRoutes().first()
        val missingPayload = manager.evaluateLaunchSafetyGate("ROUTE_SIM", route = validRoute, segmentJsonPresent = false)
        assertFalse(missingPayload.allowed)
        assertEquals("MISSING_ENGINE_SEGMENT_PAYLOAD", missingPayload.code)

        val badGradeRoute = validRoute.copy(profileGrade = floatArrayOf(0f, 80f))
        val badGradeGate = manager.evaluateLaunchSafetyGate("ROUTE_SIM", route = badGradeRoute, segmentJsonPresent = true)
        assertFalse(badGradeGate.allowed)
        assertEquals("INVALID_SAFETY_GRADE_PROFILE", badGradeGate.code)

        // NaN and Infinity distanceMeters MUST block cleanly without crashing on roundToInt()
        val nanDistGate = manager.evaluateLaunchSafetyGate(
            "ROUTE_SIM",
            route = validRoute.copy(distanceMeters = Double.NaN),
            segmentJsonPresent = true,
        )
        assertFalse(nanDistGate.allowed)
        assertEquals("INVALID_SAFETY_ROUTE_DISTANCE", nanDistGate.code)

        val infDistGate = manager.evaluateLaunchSafetyGate(
            "ROUTE_SIM",
            route = validRoute.copy(distanceMeters = Double.POSITIVE_INFINITY),
            segmentJsonPresent = true,
        )
        assertFalse(infDistGate.allowed)
        assertEquals("INVALID_SAFETY_ROUTE_DISTANCE", infDistGate.code)

        val okGate = manager.evaluateLaunchSafetyGate("ROUTE_SIM", route = validRoute, segmentJsonPresent = true)
        assertTrue(okGate.allowed)
    }

    @Test
    fun rideFrozenReloadDoesNotReselectActivePacks() {
        assumeTrue("Demo-staged scene freeze test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val prefsStore = CycleKitPreferencesStore(InMemoryPreferencesBackend())
        val loader = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = true)
        val manager = OpenPackHostManager(loader, prefsStore, isDemoMode = true)

        val initial = manager.reload()
        val shortClimb = initial.snapshot.scenes.first { it.relativePath == "scene/short-climb" }
        val hairpins = initial.snapshot.scenes.firstOrNull { it.relativePath == "scene/hairpins" }
        val lockedScene = hairpins ?: shortClimb
        val mutatedPersistedKey = if (hairpins != null) {
            shortClimb.selectionKey
        } else {
            shortClimb.selectionKey.copy(digest = "sha256:" + "e".repeat(64))
        }
        assertTrue(manager.selectPack(PackType.SCENE, lockedScene.selectionKey))

        // Freeze during active ride, mutate persisted store underneath, and call reload()
        manager.setRideFrozen(true)
        prefsStore.setSelection(PackType.SCENE, mutatedPersistedKey)
        val duringRide = manager.reload()
        assertEquals(lockedScene.selectionKey, duringRide.activeScene?.selectionKey)
        assertTrue(duringRide.rideFrozen)
        assertFalse(duringRide.fallbackNotices.containsKey(PackType.SCENE))

        // After unfreezing, reload applies persisted selection (or falls back cleanly if corrupted)
        manager.setRideFrozen(false)
        val afterRide = manager.reload()
        assertEquals(shortClimb.selectionKey, afterRide.activeScene?.selectionKey)
        if (hairpins == null) {
            assertTrue(afterRide.fallbackNotices.containsKey(PackType.SCENE))
        }
    }

    @Test
    fun packLoaderRejectsDuplicateJsonKeysAbsolutePathsOversizedLocalFilesAndBadSegmentPayloads() {
        assumeTrue("Demo-staged segment hardening test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val vectorsDir = locateSpecValidVectorsDir()
        val tempLocal = Files.createTempDirectory("open-packs-hardening").toFile()
        try {
            val validSkinSrc = File(vectorsDir, "skin-community-creative")

            // 1. Duplicate JSON keys in local manifest.json
            val dupDir = File(tempLocal, "skin/org.bad.dupkeys/1.0.0").apply { mkdirs() }
            validSkinSrc.copyRecursively(dupDir, overwrite = true)
            File(dupDir, "manifest.json").writeText(
                """{"schemaVersion":"0.1.0","schemaVersion":"0.1.0","type":"skin","id":"org.bad.dupkeys","version":"1.0.0"}""",
                StandardCharsets.UTF_8,
            )

            // 2. Oversized local file (> 1 MiB skin ceiling) rejected BEFORE readBytes()
            val bigDir = File(tempLocal, "skin/org.bad.oversized/1.0.0").apply { mkdirs() }
            validSkinSrc.copyRecursively(bigDir, overwrite = true)
            File(bigDir, "huge.json").writeBytes(ByteArray(1_200_000) { ' '.code.toByte() })

            val loader = PackLoader(
                bundledOpenPacks = DirectoryPackBinaryAssetSource(stagedDir),
                localPacksRootDir = tempLocal,
                demoMode = false,
            )
            val snap = loader.loadAll()
            val codes = snap.diagnostics.map { it.code }.toSet()
            assertTrue("Expected LOCAL_MANIFEST_DUPLICATE_KEY in $codes", "LOCAL_MANIFEST_DUPLICATE_KEY" in codes)
            assertTrue(
                "Expected LOCAL_FILE_SIZE_BUDGET_EXCEEDED or LOCAL_TOTAL_SIZE_BUDGET_EXCEEDED in $codes",
                "LOCAL_FILE_SIZE_BUDGET_EXCEEDED" in codes || "LOCAL_TOTAL_SIZE_BUDGET_EXCEEDED" in codes
            )

            // 3. Absolute paths rejected by path validator & sub-path normalizer
            assertFalse(OpenPackValidator.isSafePackRelativePath("/etc/passwd"))
            assertFalse(OpenPackValidator.isSafePackRelativePath("C:/Windows/win.ini"))
            assertNull(normalizeSafeSubPath("/open-packs/index.json"))
            assertNull(normalizeSafeSubPath("C:/evil.json"))
            assertTrue(OpenPackValidator.hasDuplicateJsonKeys("""{"a":1,"b":{"k":1,"k":2}}"""))
            assertFalse(OpenPackValidator.hasDuplicateJsonKeys("""{"a":1,"b":{"k":1,"m":2}}"""))

            // 4. Segment v2 payload validation rejects forged worldBinding, real geo path, and bad contentHash
            val validSegJson = File(stagedDir, "segments/csp-synth-short-climb.json").readText(StandardCharsets.UTF_8)
            assertTrue(
                OpenPackValidator.validateOpenPackSegmentPayload(validSegJson, "csp-synth-short-climb")
                    is OpenPackValidator.ValidationOutcome.Valid
            )
            val forgedWb = JSONObject(validSegJson).apply {
                put("worldBinding", JSONObject().put("worldId", cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first()))
            }.toString()
            assertEquals(
                "SEGMENT_FORGED_WORLD_BINDING",
                (OpenPackValidator.validateOpenPackSegmentPayload(forgedWb, "csp-synth-short-climb") as OpenPackValidator.ValidationOutcome.Invalid).code
            )
            val geoTrue = JSONObject(validSegJson).apply { put("hasRealGeoPath", true) }.toString()
            assertEquals(
                "SEGMENT_GEO_PATH_FORBIDDEN",
                (OpenPackValidator.validateOpenPackSegmentPayload(geoTrue, "csp-synth-short-climb") as OpenPackValidator.ValidationOutcome.Invalid).code
            )
            val badHash = JSONObject(validSegJson).apply { put("contentHash", "not-a-sha256") }.toString()
            assertEquals(
                "SEGMENT_INVALID_CONTENT_HASH",
                (OpenPackValidator.validateOpenPackSegmentPayload(badHash, "csp-synth-short-climb") as OpenPackValidator.ValidationOutcome.Invalid).code
            )
        } finally {
            tempLocal.deleteRecursively()
        }
    }

    @Test
    fun quarantinedSegmentIdDoesNotFallThroughToLegacyOfficialCatalog() {
        assumeTrue("Synthetic demo segment fixture test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val officialResources = locateDesktopResourcesDir()
        val tempData = Files.createTempDirectory("quarantine-non-fallthrough").toFile()
        try {
            val registryWithQuarantine = SceneRegistry(
                packs = emptyList(),
                quarantinedSegmentIds = setOf("synth-catalog-seg-1"),
            )
            val repo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(officialResources),
                cyclekitDataDir = tempData,
                openPackSceneRegistryProvider = { registryWithQuarantine },
            )
            assertNull(
                "Quarantined segmentId must NOT fall through to legacy cyclekit-catalog",
                repo.loadSegmentJson("synth-catalog-seg-1")
            )
            assertFalse(repo.loadRoutes(forceReload = true).any { it.segmentId == "synth-catalog-seg-1" })
            assertNotNull(repo.loadSegmentJson("synth-catalog-seg-2"))
        } finally {
            tempData.deleteRecursively()
        }
    }

    @Test
    fun activeRiderWiresInto3dConfigAndHonestRejectsUnsupportedLocalModelWithoutMasquerading() {
        assumeTrue("Demo-staged rider pack test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val vectorsDir = locateSpecValidVectorsDir()
        val tempLocal = Files.createTempDirectory("rider-local-test").toFile()
        try {
            // Copy valid local rider vector into local sandbox
            val localRiderSrc = File(vectorsDir, "rider-minimal")
            val localRiderManifest = JSONObject(File(localRiderSrc, "manifest.json").readText(StandardCharsets.UTF_8))
            val localRiderDst = File(
                tempLocal,
                "rider/${localRiderManifest.getString("id")}/${localRiderManifest.getString("version")}"
            ).apply { mkdirs() }
            localRiderSrc.copyRecursively(localRiderDst, overwrite = true)

            val prefsStore = CycleKitPreferencesStore(InMemoryPreferencesBackend())
            val loader = PackLoader(
                bundledOpenPacks = DirectoryPackBinaryAssetSource(stagedDir),
                localPacksRootDir = tempLocal,
                demoMode = true,
            )
            val manager = OpenPackHostManager(loader, prefsStore, isDemoMode = true)
            val state = manager.reload()

            // Built-in demo rider is supported for 3D WebView assembly and serialized into CycleKit3dConfigMessage
            val binding = state.activeRiderBinding
            assertNotNull(binding)
            assertTrue(binding!!.isViewportAssemblySupported)
            assertTrue(binding.assetBaseUrl!!.startsWith("https://appassets.androidplatform.net/assets/open-packs/packs/rider/basic/"))

            val cfgJson = JSONObject(
                CycleKit3dConfigMessage(
                    worldId = "short-climb",
                    tier = CycleKit3dQualityTier.TIER_2_STANDARD,
                    activeRiderPack = binding,
                ).toJsonString()
            )
            assertTrue(cfgJson.has("riderPack"))
            assertEquals(binding.id, cfgJson.getJSONObject("riderPack").getString("id"))

            // Local filesystem rider is loaded for inspection, but selecting it MUST NOT masquerade as active in 3D
            val localRider = state.snapshot.riders.firstOrNull { it.isLocalFilesystem }
            assertNotNull("Expected valid local rider pack to load in sandbox", localRider)
            val localBinding = manager.riderRegistry.resolveRuntimeBinding(localRider)
            assertNotNull(localBinding)
            assertFalse(localBinding!!.isViewportAssemblySupported)
            assertFalse("Unsupported local rider must not be falsely activated", manager.selectPack(PackType.RIDER, localRider!!.selectionKey))
            assertTrue(manager.state.value.fallbackNotices.containsKey(PackType.RIDER))
            assertEquals(binding.id, manager.state.value.activeRider?.manifest?.id)

            // Unsupported binding is never emitted in CycleKit3dConfigMessage
            val unsupportedCfgJson = JSONObject(
                CycleKit3dConfigMessage(
                    worldId = "short-climb",
                    tier = CycleKit3dQualityTier.TIER_2_STANDARD,
                    activeRiderPack = localBinding,
                ).toJsonString()
            )
            assertFalse(unsupportedCfgJson.has("riderPack"))
        } finally {
            tempLocal.deleteRecursively()
        }
    }

    @Test
    fun mainActivityPersistsSceneSelectionAndAvoidsMainThreadPackReload() {
        val mainAct = File(
            resolveAppDir(),
            "src/main/java/cn/cyclestop/cyclekit/MainActivity.kt"
        ).readText(StandardCharsets.UTF_8)
        assertTrue(mainAct.contains("openPackHostManager.selectPack(PackType.SCENE"))
        assertTrue(mainAct.contains("activeRiderPack = openPackHostState.activeRiderBinding"))
        // Ensure onCreate does not synchronously call openPackHostManager.reload() on main thread
        val onCreateSection = mainAct.substringAfter("override fun onCreate(").substringBefore("setContent {")
        assertFalse(
            "MainActivity.onCreate must not run PackLoader reload synchronously on main thread",
            onCreateSection.contains("openPackHostManager.reload()")
        )
    }

    @Test
    fun packAwareArtDecouplesHairpinsAndOfficialModePreserves11Worlds21Bindings() {
        assumeTrue("Demo-staged scene art decoupling test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val loader = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = false)
        val manager = OpenPackHostManager(loader, InMemoryPackSelectionStore(), isDemoMode = false)
        manager.reload()

        // Every open-pack scene uses its own pack thumbnail, NEVER official design-v2 or art-alpine-hero.jpg
        val packGroups = manager.sceneRegistry.buildSceneGroups()
        assertTrue("Expected at least short-climb open-pack scene group", packGroups.isNotEmpty())
        for (packGroup in packGroups) {
            val packArt = SceneVisualRegistry.resolvePackAwareSceneArtPath(packGroup, isDemoMode = false)
            assertNotNull(packArt)
            assertTrue("Expected open-packs thumbnail for ${packGroup.sceneId}, got $packArt", packArt!!.startsWith("open-packs/packs/scene/"))
            assertFalse(packArt.contains("design-v2"))
            assertFalse(packArt.contains("art-alpine-hero"))
            assertNull(SceneVisualRegistry.resolvePackAwareSceneBadge(packGroup, isDemoMode = false))
        }

        // Demo mode never returns any design-v2 hero/scene/badge path
        assertNull(SceneVisualRegistry.resolvePackAwareHomeHeroPath(HomeHeroArt.STUDIO, isDemoMode = true))
        assertNull(SceneVisualRegistry.resolvePackAwareSceneArtPath(cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first(), isDemoMode = true))
        assertNull(SceneVisualRegistry.resolvePackAwareSceneBadge(cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first(), isDemoMode = true))

        // Official 11 worlds & 21 world-bound segments regression intact alongside open-pack scenes
        val officialResources = locateDesktopResourcesDir()
        val tempData = Files.createTempDirectory("official-regression").toFile()
        try {
            val officialOnlyRepo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(officialResources),
                cyclekitDataDir = tempData,
            )
            val officialRoutes = officialOnlyRepo.loadRoutes()
            val officialGroups = officialOnlyRepo.loadSceneGroups()
            assertEquals("Expected 2 synthetic catalog world-bound segments", 2, officialRoutes.size)
            assertEquals("Expected 1 synthetic catalog world", 1, officialGroups.size)

            // With SceneRegistry attached, official 11 worlds + staged demo scene packs coexist without prefix filtering
            val combinedRepo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(officialResources),
                cyclekitDataDir = tempData,
                openPackSceneRegistryProvider = { manager.sceneRegistry },
            )
            val combinedGroups = combinedRepo.loadSceneGroups()
            assertEquals(1 + packGroups.size, combinedGroups.size)
            assertNotNull(combinedRepo.loadSegmentJson("csp-synth-short-climb"))
            if (packGroups.any { it.defaultSegment.segmentId == "csp-synth-alpine-hairpins" }) {
                assertNotNull(combinedRepo.loadSegmentJson("csp-synth-alpine-hairpins"))
            }
            assertNotNull(combinedRepo.loadSegmentJson("synth-catalog-seg-1"))
        } finally {
            tempData.deleteRecursively()
        }
    }

    @Test
    fun fontProviderFollowsBuildPackModeSystemFontsInDemoAndBundledInOfficial() {
        if (BuildConfig.IS_DEMO_PACK_MODE) {
            assertEquals("demo", BuildConfig.PACK_MODE)
            assertTrue(CycleStopFontProvider.usesSystemFontsOnly)
            assertEquals(FontFamily.Serif, CycleStopFontFamilies.EditorialSerif)
            assertEquals(FontFamily.SansSerif, CycleStopFontFamilies.SansUi)
            assertEquals(FontFamily.SansSerif, CycleStopFontFamilies.NumericTabular)
            assertNull(CycleStopFontProvider.oflLicenseRawResId)
        } else {
            assertEquals("official", BuildConfig.PACK_MODE)
            assertFalse(CycleStopFontProvider.usesSystemFontsOnly)
            assertNotNull(CycleStopFontProvider.oflLicenseRawResId)
        }
    }

    /**
     * Helper that clones the staged `scene/short-climb` pack into `<localRoot>/scene/<packId>/1.0.0/`,
     * rewrites `manifest.id`, `world.id`, `segments[0].id`, and `endDistanceMm` (e.g. 2200m),
     * and recomputes exact `bytes` + `sha256` for `scene.json` in `manifest.json`.
     */
    private fun writeCollidingLocalScenePack(
        stagedDir: File,
        localRoot: File,
        packId: String,
        worldId: String,
        segmentId: String,
        distanceMeters: Long,
        authorName: String,
        corruptSceneEntry: Boolean = false,
    ): File {
        val src = File(stagedDir, "packs/scene/short-climb")
        val dst = File(localRoot, "scene/$packId/1.0.0").apply { mkdirs() }
        src.copyRecursively(dst, overwrite = true)

        val sceneFile = File(dst, "scene.json")
        val sceneObj = JSONObject(sceneFile.readText(StandardCharsets.UTF_8))
        sceneObj.getJSONObject("world").put("id", worldId)
        val seg = sceneObj.getJSONArray("segments").getJSONObject(0)
        seg.put("id", segmentId)
        seg.put("endDistanceMm", distanceMeters * 1000L)
        val samples = seg.getJSONArray("samples")
        if (samples.length() > 0) {
            samples.getJSONObject(samples.length() - 1).put("distanceMm", distanceMeters * 1000L)
        }
        if (corruptSceneEntry) {
            // Invalid empty samples array -> fails OpenPackValidator.validateSceneEntry
            seg.put("samples", JSONArray())
        }
        val sceneBytes = sceneObj.toString(2).toByteArray(StandardCharsets.UTF_8)
        sceneFile.writeBytes(sceneBytes)
        val sceneSha = OpenPackValidator.sha256Hex(sceneBytes)

        val manifestFile = File(dst, "manifest.json")
        val manifestObj = JSONObject(manifestFile.readText(StandardCharsets.UTF_8))
        manifestObj.put("id", packId)
        manifestObj.put("version", "1.0.0")
        manifestObj.getJSONObject("author").put("name", authorName)
        val filesArr = manifestObj.getJSONArray("files")
        for (i in 0 until filesArr.length()) {
            val fObj = filesArr.getJSONObject(i)
            if (fObj.optString("path") == "scene.json") {
                fObj.put("bytes", sceneBytes.size)
                fObj.put("sha256", sceneSha)
            }
        }
        manifestFile.writeText(manifestObj.toString(2), StandardCharsets.UTF_8)
        return dst
    }

    @Test
    fun localSceneWithSameSegmentIdAsDemoAndOfficialOnlyPreviewsBlocksLaunchAndNeverShadowsOrQuarantines() {
        assumeTrue("Demo-staged local scene collision test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val officialResources = locateDesktopResourcesDir()
        val tempLocal = Files.createTempDirectory("local-collision-sandbox").toFile()
        val tempData = Files.createTempDirectory("local-collision-data").toFile()
        try {
            // 1. Valid 2200m local scene pack with DIFFERENT packId but SAME segmentId & worldId as built-in 1500m demo short-climb
            writeCollidingLocalScenePack(
                stagedDir = stagedDir,
                localRoot = tempLocal,
                packId = "org.community.local-short-climb-2200m",
                worldId = "synthetic-short-climb",
                segmentId = "csp-synth-short-climb",
                distanceMeters = 2200L,
                authorName = "Community Rider A",
            )
            // 2. Valid 2200m local scene pack with DIFFERENT packId but SAME segmentId & worldId as official Featured
            writeCollidingLocalScenePack(
                stagedDir = stagedDir,
                localRoot = tempLocal,
                packId = "org.community.local-featured-2200m",
                worldId = cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first(),
                segmentId = "synth-catalog-seg-1",
                distanceMeters = 2200L,
                authorName = "Community Rider B",
            )
            // 3. Invalid/broken local scene pack declaring built-in demo & official segmentIds -> MUST NOT quarantine built-ins
            writeCollidingLocalScenePack(
                stagedDir = stagedDir,
                localRoot = tempLocal,
                packId = "org.community.broken-demo-collider",
                worldId = "broken-demo-world",
                segmentId = "csp-synth-short-climb",
                distanceMeters = 2200L,
                authorName = "Broken Author A",
                corruptSceneEntry = true,
            )
            writeCollidingLocalScenePack(
                stagedDir = stagedDir,
                localRoot = tempLocal,
                packId = "org.community.broken-official-collider",
                worldId = "broken-official-world",
                segmentId = "synth-catalog-seg-1",
                distanceMeters = 2200L,
                authorName = "Broken Author B",
                corruptSceneEntry = true,
            )

            val loader = PackLoader(
                bundledOpenPacks = DirectoryPackBinaryAssetSource(stagedDir),
                localPacksRootDir = tempLocal,
                demoMode = false,
            )
            val manager = OpenPackHostManager(loader, InMemoryPackSelectionStore(), isDemoMode = false)
            val state = manager.reload()

            // Broken local packs produced diagnostics, NEVER falsely quarantined built-in demo or official segmentIds
            assertTrue(state.snapshot.diagnostics.isNotEmpty())
            assertFalse("Built-in demo short-climb must NOT be quarantined by broken local pack",
                manager.sceneRegistry.isSegmentQuarantined("csp-synth-short-climb"))
            assertFalse("Official Featured must NOT be quarantined by broken local pack",
                manager.sceneRegistry.isSegmentQuarantined("synth-catalog-seg-1"))

            // SceneRegistry.buildCatalogRoutes() excludes local packs without independently validated v2
            val registryCatalogRoutes = manager.sceneRegistry.buildCatalogRoutes()
            assertTrue(registryCatalogRoutes.all { it.packSource != PackSource.LOCAL && it.hasVerifiedEngineSegment })
            val demoShortClimbRoute = registryCatalogRoutes.firstOrNull { it.segmentId == "csp-synth-short-climb" }
            assertNotNull(demoShortClimbRoute)
            assertEquals(PackSource.DEMO, demoShortClimbRoute!!.packSource)
            assertEquals(1500.0, demoShortClimbRoute.distanceMeters, 1.0)

            // OfflineCatalogRepository preserves built-in 1500m demo AND all 21 official routes unshadowed
            val repo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(officialResources),
                cyclekitDataDir = tempData,
                openPackSceneRegistryProvider = { manager.sceneRegistry },
            )
            val mergedRoutes = repo.loadRoutes(forceReload = true)
            val mergedDemoShortClimb = mergedRoutes.firstOrNull { it.segmentId == "csp-synth-short-climb" }
            assertNotNull(mergedDemoShortClimb)
            assertEquals(PackSource.DEMO, mergedDemoShortClimb!!.packSource)
            assertEquals(1500.0, mergedDemoShortClimb.distanceMeters, 1.0)
            assertTrue(mergedDemoShortClimb.hasVerifiedEngineSegment)

            val mergedOfficialFeatured = mergedRoutes.firstOrNull { it.segmentId == "synth-catalog-seg-1" }
            assertNotNull(mergedOfficialFeatured)
            assertNull("Official Featured must NOT be overwritten by colliding local pack", mergedOfficialFeatured!!.packSource)
            assertTrue(mergedOfficialFeatured.hasVerifiedEngineSegment)
            assertEquals(2, mergedRoutes.count { it.packSource == null })

            // Local packs remain visible in SceneGroups strictly for preview & verbatim attribution
            val allGroups = repo.loadSceneGroups(forceReload = true)
            assertEquals(1, allGroups.count { it.packSource == null }) // synthetic catalog world intact
            val localShortClimbGroup = allGroups.firstOrNull { it.packId == "org.community.local-short-climb-2200m" }
            val localFeaturedGroup = allGroups.firstOrNull { it.packId == "org.community.local-featured-2200m" }
            assertNotNull("Expected valid local demo-collider group for preview/attribution", localShortClimbGroup)
            assertNotNull("Expected valid local official-collider group for preview/attribution", localFeaturedGroup)
            assertEquals("Community Rider A", localShortClimbGroup!!.packManifest!!.author.name)
            assertEquals("Community Rider B", localFeaturedGroup!!.packManifest!!.author.name)
            assertNotEquals("synthetic-short-climb", localShortClimbGroup.sceneId)
            assertNotEquals(cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first(), localFeaturedGroup.sceneId)

            val localShortClimbRoute = localShortClimbGroup.defaultSegment
            val localFeaturedRoute = localFeaturedGroup.defaultSegment
            assertEquals(2200.0, localShortClimbRoute.distanceMeters, 1.0)
            assertEquals(2200.0, localFeaturedRoute.distanceMeters, 1.0)
            assertFalse(localShortClimbRoute.hasVerifiedEngineSegment)
            assertFalse(localFeaturedRoute.hasVerifiedEngineSegment)

            // Route-aware payload check refuses to borrow built-in 1500m demo or official v2 JSON
            assertNull(repo.loadSegmentJsonForRoute(localShortClimbRoute))
            assertNull(repo.loadSegmentJsonForRoute(localFeaturedRoute))
            assertNotNull(repo.loadSegmentJsonForRoute(mergedDemoShortClimb))
            assertNotNull(repo.loadSegmentJsonForRoute(mergedOfficialFeatured))

            // Safety gate explicitly blocks BOTH local routes even if a caller passes segmentJsonPresent = true
            for (localRoute in listOf(localShortClimbRoute, localFeaturedRoute)) {
                val gateFalse = manager.evaluateLaunchSafetyGate("ROUTE_SIM", route = localRoute, segmentJsonPresent = false)
                assertFalse("Local unverified route ${localRoute.packId} must be blocked", gateFalse.allowed)
                assertEquals("UNVERIFIED_LOCAL_SCENE_PAYLOAD", gateFalse.code)

                val gateTrue = manager.evaluateLaunchSafetyGate("ROUTE_SIM", route = localRoute, segmentJsonPresent = true)
                assertFalse("Local unverified route ${localRoute.packId} must NEVER borrow same-ID payload", gateTrue.allowed)
                assertEquals("UNVERIFIED_LOCAL_SCENE_PAYLOAD", gateTrue.code)
            }

            // Defense-in-depth in RideSessionCommandAssembler ALSO blocks local unverified launch JSON
            val officialReader = RideCatalogAssetReader { rel ->
                val f = File(officialResources, rel.trimStart('/'))
                if (f.isFile) f.readText(StandardCharsets.UTF_8) else null
            }
            val assembler = RideSessionCommandAssembler(
                assetReader = officialReader,
                openPackSceneRegistry = manager.sceneRegistry,
            )
            for (localRoute in listOf(localShortClimbRoute, localFeaturedRoute)) {
                val cfgJson = buildLightweightRideLaunchConfigJson(
                    config = ActiveRideConfig(
                        title = localRoute.title,
                        kind = RideLaunchKind.ROUTE_SIM,
                        worldId = localRoute.worldId,
                        segmentId = localRoute.segmentId,
                        route = localRoute,
                    ),
                    ownerScope = "guest",
                )
                val res = assembler.assembleStartCommands(cfgJson)
                assertTrue("Expected RideSessionCommandAssembler Failure for ${localRoute.packId}, got $res", res is RideStartAssemblyResult.Failure)
                assertEquals("UNVERIFIED_LOCAL_SCENE_PAYLOAD", (res as RideStartAssemblyResult.Failure).code)
            }

            // Real built-in demo 1500m & official Featured still pass safety gate & launch assembly cleanly
            assertTrue(manager.evaluateLaunchSafetyGate("ROUTE_SIM", mergedDemoShortClimb, segmentJsonPresent = true).allowed)
            assertTrue(manager.evaluateLaunchSafetyGate("ROUTE_SIM", mergedOfficialFeatured, segmentJsonPresent = true).allowed)
            val demoLaunchJson = buildLightweightRideLaunchConfigJson(
                config = ActiveRideConfig(
                    title = mergedDemoShortClimb.title,
                    kind = RideLaunchKind.ROUTE_SIM,
                    worldId = mergedDemoShortClimb.worldId,
                    segmentId = mergedDemoShortClimb.segmentId,
                    route = mergedDemoShortClimb,
                ),
                ownerScope = "guest",
            )
            assertTrue(assembler.assembleStartCommands(demoLaunchJson) is RideStartAssemblyResult.Success)
            val officialLaunchJson = buildLightweightRideLaunchConfigJson(
                config = ActiveRideConfig(
                    title = mergedOfficialFeatured.title,
                    kind = RideLaunchKind.ROUTE_SIM,
                    worldId = mergedOfficialFeatured.worldId,
                    segmentId = mergedOfficialFeatured.segmentId,
                    route = mergedOfficialFeatured,
                ),
                ownerScope = "guest",
            )
            assertTrue(assembler.assembleStartCommands(officialLaunchJson) is RideStartAssemblyResult.Success)
        } finally {
            tempLocal.deleteRecursively()
            tempData.deleteRecursively()
        }
    }

    @Test
    fun officialRideServiceReadsValidatedOpenPackFirstAndNeverFallsBackToLegacyCatalog() {
        assumeTrue("Demo-staged segment precedence test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val officialResources = locateDesktopResourcesDir()
        val tempLegacyCatalog = Files.createTempDirectory("legacy-cyclekit-catalog").toFile()
        try {
            // Seed a legacy cyclekit-catalog containing a stale modified copy of csp-synth-short-climb.json
            // plus real official synth-catalog-seg-1.json
            val segDir = File(tempLegacyCatalog, "segments").apply { mkdirs() }
            val realDemoShortClimbObj = JSONObject(
                File(stagedDir, "segments/csp-synth-short-climb.json").readText(StandardCharsets.UTF_8)
            )
            val staleLegacyShortClimb = JSONObject(realDemoShortClimbObj.toString()).apply {
                put("name", "STALE_LEGACY_SHORT_CLIMB")
            }
            File(segDir, "csp-synth-short-climb.json").writeText(staleLegacyShortClimb.toString(2), StandardCharsets.UTF_8)
            File(officialResources, "segments/synth-catalog-seg-1.json").copyTo(File(segDir, "synth-catalog-seg-1.json"), overwrite = true)

            val legacyReader = RideCatalogAssetReader { rel ->
                val f = File(tempLegacyCatalog, rel.trimStart('/'))
                if (f.isFile) f.readText(StandardCharsets.UTF_8) else null
            }

            // 1. Valid open-packs registry: MUST read validated open-pack segment FIRST (never stale legacy copy)
            val snap = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = false).loadAll()
            val validRegistry = SceneRegistry(snap.scenes, snap.quarantinedSegmentIds)
            val assembler = RideSessionCommandAssembler(
                assetReader = legacyReader,
                openPackSceneRegistry = validRegistry,
            )

            // Both unspecified segmentSource and explicit open-pack segmentSource read the validated open-pack JSON
            for (sourceTag in listOf(null, "open-pack")) {
                val cfg = JSONObject().apply {
                    put("launchKind", "ROUTE_SIM")
                    put("title", "Short Climb")
                    put("worldId", "synthetic-short-climb")
                    put("segmentId", "csp-synth-short-climb")
                    put("ownerScope", "guest")
                    if (sourceTag != null) put("segmentSource", sourceTag)
                }.toString()
                val res = assembler.assembleStartCommands(cfg)
                assertTrue("Expected success for sourceTag=$sourceTag, got $res", res is RideStartAssemblyResult.Success)
                val segInCmd = JSONObject((res as RideStartAssemblyResult.Success).createCommandJson)
                    .getJSONObject("params")
                    .getJSONObject("segment")
                assertEquals(realDemoShortClimbObj.getString("name"), segInCmd.getString("name"))
                assertNotEquals("STALE_LEGACY_SHORT_CLIMB", segInCmd.getString("name"))
            }

            // Official catalog segment still resolves cleanly from cyclekit-catalog
            val officialCfg = JSONObject().apply {
                put("launchKind", "ROUTE_SIM")
                put("title", "Featured")
                put("worldId", cn.cyclestop.cyclekit.catalog.SceneCatalogMetadata.SCENE_ORDER.first())
                put("segmentId", "synth-catalog-seg-1")
                put("segmentSource", "official-catalog")
                put("ownerScope", "guest")
            }.toString()
            assertTrue(assembler.assembleStartCommands(officialCfg) is RideStartAssemblyResult.Success)

            // 2. Quarantined bundled open-pack segment: MUST block and NEVER fall back to stale legacy cyclekit-catalog
            val quarantinedRegistry = SceneRegistry(
                packs = emptyList(),
                quarantinedSegmentIds = setOf("csp-synth-short-climb"),
            )
            val quarantinedAssembler = RideSessionCommandAssembler(
                assetReader = legacyReader,
                openPackSceneRegistry = quarantinedRegistry,
            )
            for (sourceTag in listOf(null, "open-pack")) {
                val cfg = JSONObject().apply {
                    put("launchKind", "ROUTE_SIM")
                    put("title", "Short Climb")
                    put("worldId", "synthetic-short-climb")
                    put("segmentId", "csp-synth-short-climb")
                    put("ownerScope", "guest")
                    if (sourceTag != null) put("segmentSource", sourceTag)
                }.toString()
                val res = quarantinedAssembler.assembleStartCommands(cfg)
                assertTrue("Quarantined open-pack segment must NOT fall back to legacy catalog (sourceTag=$sourceTag)", res is RideStartAssemblyResult.Failure)
                assertEquals("QUARANTINED_OPEN_PACK_SEGMENT", (res as RideStartAssemblyResult.Failure).code)
            }

            // 3. Static contract check: RideForegroundService wires bundledOpenPackSceneRegistry and no cyclekit-catalog->open-packs fallback
            val serviceSrc = File(
                resolveAppDir(),
                "src/main/java/cn/cyclestop/cyclekit/ride/RideForegroundService.kt"
            ).readText(StandardCharsets.UTF_8)
            assertTrue(serviceSrc.contains("openPackSceneRegistry = bundledOpenPackSceneRegistry"))
            assertFalse(serviceSrc.contains("fallbackRoots = listOf(\"open-packs\")"))
        } finally {
            tempLegacyCatalog.deleteRecursively()
        }
    }

    @Test
    fun loadsAll12StagedOfficialSkinAndHudPacksWithTrustedDigestsAndDefaults() {
        val stagedDir = locateStagedOpenPacksDir()
        val trustedFile = File(stagedDir, "trusted-digests.json")
        if (BuildConfig.IS_DEMO_PACK_MODE) {
            assertEquals("demo", BuildConfig.PACK_MODE)
            assertTrue("Expected staged demo index.json at ${stagedDir.absolutePath}", File(stagedDir, "index.json").isFile)
            assertFalse("Demo mode MUST NOT bundle official trusted-digests.json", trustedFile.exists())
            return
        }
        assertTrue("Expected staged official trusted-digests.json at ${trustedFile.absolutePath}", trustedFile.isFile)
        val trustedObj = JSONObject(trustedFile.readText(StandardCharsets.UTF_8))
        val digests = trustedObj.optJSONArray("digests")
        assertNotNull("Expected digests array in trusted-digests.json", digests)
        assertEquals("Expected 12 trusted official digest entries", 12, digests!!.length())

        val source = DirectoryPackBinaryAssetSource(stagedDir)
        val loader = PackLoader(
            bundledOpenPacks = source,
            officialOpenPacks = null,
            demoMode = false,
        )
        val prefsStore = CycleKitPreferencesStore(InMemoryPreferencesBackend())
        val manager = OpenPackHostManager(loader, prefsStore, isDemoMode = false)
        val state = manager.reload()

        assertTrue("Expected 0 diagnostics in official 12-pack load, got: ${state.snapshot.diagnostics}", state.snapshot.diagnostics.isEmpty())
        assertEquals("Expected 6 official skins", 6, state.snapshot.skins.size)
        assertEquals("Expected 6 official HUDs", 6, state.snapshot.huds.size)
        assertTrue(state.snapshot.skins.all { it.source == PackSource.OFFICIAL })
        assertTrue(state.snapshot.huds.all { it.source == PackSource.OFFICIAL })

        // Verify 4 light + 2 dark skin polarity split and dual-slot default resolution
        val lightCount = state.snapshot.skins.count { cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(it).supportsLight }
        val darkCount = state.snapshot.skins.count { cn.cyclestop.cyclekit.hudv2.SkinPackPolarity.infer(it).supportsDark }
        assertEquals(4, lightCount)
        assertEquals(2, darkCount)
        assertNotNull("Expected default light slot skin resolved", state.lightSkin)
        assertNotNull("Expected default dark slot skin resolved", state.darkSkin)
        assertNotNull("Expected default official HUD resolved", state.activeHud)

        // All 6 official HUDs route to distinct non-generic HudV2CompositionMode variants
        val resolvedModes = state.snapshot.huds.map {
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.resolve(it.entry)
        }.toSet()
        assertFalse(
            "All 6 official HUDs must map to dedicated HudV2 compositions, not GENERIC_GRID",
            cn.cyclestop.cyclekit.hudv2.HudV2CompositionMode.GENERIC_GRID in resolvedModes,
        )
        assertEquals("Expected all 6 distinct HudV2 compositions", 6, resolvedModes.size)
        assertTrue("Expected staged THIRD_PARTY_NOTICES.generated.txt non-empty", state.snapshot.thirdPartyNoticesText.isNotBlank())
    }
}
