package cn.cyclestop.cyclekit.ui.plaza

import cn.cyclestop.cyclekit.catalog.CatalogPlazaProjection
import cn.cyclestop.cyclekit.catalog.CatalogWorkout
import cn.cyclestop.cyclekit.catalog.CatalogWorkoutStep
import cn.cyclestop.cyclekit.catalog.DirectoryCatalogAssetSource
import cn.cyclestop.cyclekit.catalog.LocalRideRecord
import cn.cyclestop.cyclekit.catalog.OfflineCatalogRepository
import cn.cyclestop.cyclekit.catalog.PlazaSectionMembership
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class CoursePlazaModelTest {

    private fun locateDesktopResourcesDir(): File {
        val root = Files.createTempDirectory("cyclekit-public-plaza-fixture").toFile().apply { deleteOnExit() }
        val workoutsDir = File(root, "workouts").apply { mkdirs() }
        val segsDir = File(root, "segments").apply { mkdirs() }
        File(root, "worlds").mkdirs()

        fun writeWorkout(
            id: String,
            name: String,
            focus: String,
            kind: String,
            keyStructure: String,
            durationSec: Int,
            loadPts: Int,
            ifVal: Double,
            targetFrac: Double,
            modePreset: String = "ERG",
        ) {
            val w = JSONObject().apply {
                put("id", id)
                put("name", name)
                put("keyStructure", keyStructure)
                put("description", "Synthetic public fixture workout $id")
                put(
                    "classification",
                    JSONObject().apply {
                        put("workoutFocus", JSONArray().put(focus))
                        put("kind", kind)
                        put("catalogRank", 10)
                    },
                )
                put(
                    "metrics",
                    JSONObject().apply {
                        put("durationSeconds", durationSec)
                        put("estimatedLoadPoints", loadPts)
                        put("intensityFactor", ifVal)
                    },
                )
                put(
                    "steps",
                    JSONArray().put(
                        JSONObject().apply {
                            put("id", "main")
                            put("name", "Main")
                            put("phase", "WORK")
                            put("durationSeconds", durationSec)
                            put("targetPowerFraction", targetFrac)
                            put("modePreset", modePreset)
                        },
                    ),
                )
            }
            File(workoutsDir, "$id.json").writeText(w.toString(2), Charsets.UTF_8)
        }

        writeWorkout("sweet-spot-3x12", "Sweet Spot 3x12", "SWEET_SPOT", "TRAINING", "3 × 12min 甜区", 3000, 72, 0.88, 0.88)
        writeWorkout("csp-workout-threshold-2x20", "Threshold 2x20", "THRESHOLD", "TRAINING", "2 × 20min 阈值", 3600, 88, 0.96, 0.98)
        writeWorkout("vo2-5x4", "VO2 5x4", "VO2_MAX", "TRAINING", "5 × 4min 最大摄氧", 2700, 78, 1.04, 1.12)
        writeWorkout("endurance-90", "Endurance 90", "AEROBIC_BASE", "TRAINING", "90min 有氧耐力", 5400, 70, 0.70, 0.70)
        writeWorkout("recovery-45", "Recovery 45", "RECOVERY", "TRAINING", "45min 积极恢复", 2700, 26, 0.55, 0.55)
        writeWorkout("ftp-test-20", "SP 20min Assessment", "BASELINE", "ASSESSMENT", "20min 自由全力测试", 2700, 65, 0.95, 1.0, modePreset = "FREE_RIDE")
        writeWorkout("csp-test-ride-5", "Quick 5min Check", "BASELINE", "ASSESSMENT", "5min 快速检查", 300, 10, 0.80, 0.80)

        val cwd = File(System.getProperty("user.dir") ?: ".").canonicalFile
        val appDir = when {
            File(cwd, "build.gradle.kts").exists() && File(cwd, "src/main").isDirectory -> cwd
            File(cwd, "app/build.gradle.kts").exists() -> File(cwd, "app")
            else -> File(cwd, "apps/android/app")
        }
        val stagedSeg = File(appDir, "build/generated/openPacks/demo/staged/segments/csp-synth-short-climb.json")
        val segObj = if (stagedSeg.isFile) {
            JSONObject(stagedSeg.readText(Charsets.UTF_8))
        } else {
            // Clean official-mode build stages official skin/HUD packs only; synthesize a valid minimal
            // segment fixture so CoursePlazaModelTest remains 100% mode-independent in clean builds.
            JSONObject(
                """
                {
                  "schemaVersion": "2.0.0",
                  "id": "csp-synth-short-climb",
                  "name": "Synthetic Short Climb",
                  "revision": 1,
                  "contentHash": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                  "distanceMeters": 1500,
                  "elevationGainMeters": 82,
                  "averageGradePercent": 5.5,
                  "maxGradePercent": 8.0,
                  "points": [
                    { "s": 0, "ele": 100, "grade": 4.0 },
                    { "s": 750, "ele": 140, "grade": 6.0 },
                    { "s": 1500, "ele": 182, "grade": 5.5 }
                  ]
                }
                """.trimIndent(),
            )
        }
        segObj.put("worldBinding", JSONObject().put("worldId", "synthetic-short-climb").put("direction", 1))
        File(segsDir, "csp-synth-short-climb.json").writeText(segObj.toString(2), Charsets.UTF_8)
        return root
    }

    private fun createTempCycleKitDataDir(): File =
        Files.createTempDirectory("cyclekit-plaza-test").toFile()

    @Test
    fun verifiesDeckTaxonomyCountsNumbersAndFallbackSteps() {
        assertEquals(
            listOf("aerobic_base", "tempo", "sweet_spot", "threshold", "vo2max", "anaerobic_sprint"),
            CoursePlazaModel.CORE_THEME_IDS,
        )
        assertEquals(
            listOf("climbing", "technique", "recovery_prerace", "baseline"),
            CoursePlazaModel.LEFT_BOUNCE_THEME_IDS,
        )
        assertEquals(
            listOf(
                "express_under_35m",
                "pure_z2_aerobic",
                "climbing_focus",
                "race_and_group_ride",
                "pro_and_grand_tour",
            ),
            CoursePlazaModel.RIGHT_BOUNCE_COLLECTION_IDS,
        )

        assertEquals(10, CoursePlazaModel.PLAZA_THEMES.size)
        assertEquals((1..10).map { it.toString().padStart(2, '0') }, CoursePlazaModel.PLAZA_THEMES.map { it.num })
        assertTrue(CoursePlazaModel.PLAZA_THEMES.all { it.fallbackSteps.isNotEmpty() })

        assertEquals(5, CoursePlazaModel.PLAZA_COLLECTIONS.size)
        assertEquals(listOf("S1", "S2", "S3", "S4", "S5"), CoursePlazaModel.PLAZA_COLLECTIONS.map { it.num })
        assertTrue(CoursePlazaModel.PLAZA_COLLECTIONS.all { it.fallbackSteps.isNotEmpty() })
    }

    @Test
    fun enrichesSevenBuiltInOfflineWorkoutsIntoThemesAndCollections() {
        val dataDir = createTempCycleKitDataDir()
        try {
            val repo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(locateDesktopResourcesDir()),
                cyclekitDataDir = dataDir,
            )
            val builtIns = repo.loadWorkouts()
            assertEquals(7, builtIns.size)

            val enriched = builtIns.map { CoursePlazaModel.enrichWorkoutForPlaza(it) }
            val byId = enriched.associateBy { it.id }

            // Sweet Spot 3x12
            val sst = byId.getValue("sweet-spot-3x12")
            assertEquals("sweet_spot", sst.primarySectionId)
            assertEquals("3×12m", sst.coreStructure)
            assertEquals("erg", sst.recommendedTrainerMode)

            // Threshold 2x20
            val thr = byId.getValue("csp-workout-threshold-2x20")
            assertEquals("threshold", thr.primarySectionId)

            // VO2 5x4
            val vo2 = byId.getValue("vo2-5x4")
            assertEquals("vo2max", vo2.primarySectionId)

            // Endurance 90 -> aerobic_base + pure_z2_aerobic
            val end90 = byId.getValue("endurance-90")
            assertEquals("aerobic_base", end90.primarySectionId)
            assertTrue(end90.collections.contains("pure_z2_aerobic"))
            assertEquals("either", end90.recommendedTrainerMode)

            // Recovery 45
            val rec45 = byId.getValue("recovery-45")
            assertEquals("recovery_prerace", rec45.primarySectionId)

            // Baseline assessments: ftp-test-20 (free ride step -> resistance) & csp-test-ride-5 (<=35m)
            val ftp20 = byId.getValue("ftp-test-20")
            assertEquals("baseline", ftp20.primarySectionId)
            assertEquals("resistance", ftp20.recommendedTrainerMode)
            assertEquals("FREE_RIDE_MIXED", ftp20.structureProfile)

            val test5 = byId.getValue("csp-test-ride-5")
            assertEquals("baseline", test5.primarySectionId)
            assertTrue(test5.collections.contains("express_under_35m"))

            val themeItems = CoursePlazaModel.buildThemeItems(enriched)
            val collectionItems = CoursePlazaModel.buildCollectionItems(enriched)
            assertEquals(10, themeItems.size)
            assertEquals(5, collectionItems.size)
            assertEquals(1, themeItems.first { it.id == "sweet_spot" }.count)
            assertEquals(2, themeItems.first { it.id == "baseline" }.count)
            // Even empty themes (like climbing offline) still carry rich fallback profile steps
            val climbingTheme = themeItems.first { it.id == "climbing" }
            assertEquals(0, climbingTheme.count)
            assertTrue(climbingTheme.repSteps.isNotEmpty())
        } finally {
            dataDir.deleteRecursively()
        }
    }

    @Test
    fun parsesCloudPlazaProjectionMergingEntryItemAndCanonicalPayloadAndOrdersV1ToV5Ladder() {
        val dataDir = createTempCycleKitDataDir()
        try {
            val repo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(locateDesktopResourcesDir()),
                cyclekitDataDir = dataDir,
            )

            val entries = JSONArray()
            // Write V5..V1 in reverse order to verify strict V1->V5 sorting
            for (tierNum in listOf(5, 3, 1, 4, 2)) {
                val id = "cs-sst-v$tierNum"
                val canonical = JSONObject().apply {
                    put("id", id)
                    put("name", "甜区进阶 V$tierNum")
                    put("keyStructure", "${tierNum + 1} × 10min 甜区")
                    put("description", "云端甜区阶梯课程 V$tierNum")
                    put(
                        "classification",
                        JSONObject().apply {
                            put("workoutFocus", JSONArray().put("SWEET_SPOT"))
                            put("kind", "TRAINING")
                            put("catalogRank", 50 + tierNum)
                        },
                    )
                    put(
                        "metrics",
                        JSONObject().apply {
                            put("durationSeconds", 2400 + tierNum * 300)
                            put("estimatedLoadPoints", 55 + tierNum * 8)
                            put("intensityFactor", 0.86 + tierNum * 0.01)
                        },
                    )
                    put(
                        "steps",
                        JSONArray().put(
                            JSONObject().apply {
                                put("id", "main")
                                put("name", "甜区主段")
                                put("phase", "WORK")
                                put("durationSeconds", 1800)
                                put("targetPowerFraction", 0.90)
                            },
                        ),
                    )
                }

                val itemProjection = JSONObject().apply {
                    put("primarySectionId", "sweet_spot")
                    put(
                        "sections",
                        JSONArray().put(
                            JSONObject().apply {
                                put("sectionId", "sweet_spot")
                                put("isPrimary", true)
                                put("sortOrder", 10 + tierNum)
                            },
                        ),
                    )
                    put("goldenTier", "V$tierNum")
                    put("groupLabel", "1 · 甜区持续")
                    put("recommendedTrainerMode", "erg")
                    put("difficultyLevel", tierNum)
                    put("structureProfile", "INTERVALS")
                    put("collections", JSONArray().put("climbing_focus"))
                    put("coreStructure", "${tierNum + 1}×10m")
                }

                // Mix entry.item.plazaProjection and top-level entry.plazaProjection formats
                val entryObj = JSONObject().apply {
                    put("canonicalPayload", canonical.toString())
                put("item", JSONObject().put("workoutId", canonical.getString("id"))
                    .put("contentHash", cn.cyclestop.cyclekit.catalog.OfficialCatalogSyncClient.computeContentHash(canonical.toString())))
                    if (tierNum % 2 == 0) {
                        put("plazaProjection", itemProjection)
                    } else {
                        getJSONObject("item").put("plazaProjection", itemProjection)
                    }
                }
                entries.put(entryObj)
            }

            repo.saveOfficialWorkoutsCache(JSONObject().put("entries", entries).toString())
            val loaded = repo.loadWorkouts(forceReload = true)
            val enriched = loaded.map { CoursePlazaModel.enrichWorkoutForPlaza(it) }
            val sweetSpotTheme = CoursePlazaModel.buildThemeItems(enriched).first { it.id == "sweet_spot" }
            val deckWorkouts = CoursePlazaModel.getWorkoutsForDeck(enriched, "sweet_spot", PlazaDeckKind.THEMES)
            val ladderResult = CoursePlazaModel.getLadderWorkouts(sweetSpotTheme, PlazaDeckKind.THEMES, deckWorkouts)

            assertTrue(ladderResult.isRealLadder)
            assertEquals(5, ladderResult.ladder.size)
            assertEquals(
                listOf("V1", "V2", "V3", "V4", "V5"),
                ladderResult.ladder.map { it.goldenTier },
            )
            assertEquals(
                listOf("2×10m", "3×10m", "4×10m", "5×10m", "6×10m"),
                ladderResult.ladder.map { it.coreStructure },
            )
            assertEquals("甜区持续", ladderResult.ladder.first().groupLabel)
            assertTrue(ladderResult.ladder.first().collections.contains("climbing_focus"))
        } finally {
            dataDir.deleteRecursively()
        }
    }

    @Test
    fun truncatesOverlongCloudPlazaProjectionCoreStructureAndGroupLabel() {
        val dataDir = createTempCycleKitDataDir()
        try {
            val repo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(locateDesktopResourcesDir()),
                cyclekitDataDir = dataDir,
            )
            val longCore = "A".repeat(120)
            val longGroup = "长章节标题".repeat(40) // 200 chars > 128

            val canonical = JSONObject().apply {
                put("id", "cloud-overlong-proj")
                put("name", "超长元数据课程")
                put("keyStructure", "3 × 10min")
                put("description", "测试截断")
                put(
                    "classification",
                    JSONObject().apply {
                        put("workoutFocus", JSONArray().put("SWEET_SPOT"))
                        put("kind", "TRAINING")
                        put("catalogRank", 99)
                    },
                )
                put(
                    "metrics",
                    JSONObject().apply {
                        put("durationSeconds", 2400)
                        put("estimatedLoadPoints", 60)
                        put("intensityFactor", 0.88)
                    },
                )
                put(
                    "steps",
                    JSONArray().put(
                        JSONObject().apply {
                            put("id", "s1")
                            put("name", "主段")
                            put("phase", "WORK")
                            put("durationSeconds", 2400)
                            put("targetPowerFraction", 0.88)
                        },
                    ),
                )
            }
            val projection = JSONObject().apply {
                put("primarySectionId", "sweet_spot")
                put("coreStructure", longCore)
                put("groupLabel", longGroup)
            }
            val entry = JSONObject().apply {
                put("canonicalPayload", canonical.toString())
                put("item", JSONObject().put("workoutId", canonical.getString("id"))
                    .put("contentHash", cn.cyclestop.cyclekit.catalog.OfficialCatalogSyncClient.computeContentHash(canonical.toString())))
                put("plazaProjection", projection)
            }

            repo.saveOfficialWorkoutsCache(JSONObject().put("entries", JSONArray().put(entry)).toString())
            val parsed = repo.loadWorkouts(forceReload = true).firstOrNull { it.id == "cloud-overlong-proj" }
            assertNotNull(parsed)
            val parsedProj = parsed!!.plazaProjection
            assertNotNull(parsedProj)
            assertEquals(64, parsedProj!!.coreStructure!!.length)
            assertEquals(128, parsedProj.groupLabel!!.length)

            val enriched = CoursePlazaModel.enrichWorkoutForPlaza(parsed)
            assertTrue(enriched.coreStructure.length <= 64)
            assertTrue(enriched.groupLabel.length <= 128)
        } finally {
            dataDir.deleteRecursively()
        }
    }

    @Test
    fun groupsChaptersSanitizesLabelsAndPlacesCrossCategoryTechniqueLast() {
        val wCross = CoursePlazaModel.enrichWorkoutForPlaza(
            CatalogWorkout(
                id = "w-cross",
                title = "SST 坡道高踏频",
                category = "SWEET_SPOT",
                description = "跨类课程",
                durationSeconds = 2700,
                estimatedLoadPoints = 62,
                primaryZone = 3,
                intensityFactor = 0.88,
                steps = listOf(CatalogWorkoutStep("s1", "主段", 1800, 0.88)),
                rawJson = "{}",
                plazaProjection = CatalogPlazaProjection(
                    primarySectionId = "sweet_spot",
                    sections = listOf(
                        PlazaSectionMembership("sweet_spot", isPrimary = true, sortOrder = 1),
                        PlazaSectionMembership("technique", isPrimary = false, sortOrder = 2),
                    ),
                    groupLabel = "T1 · 节奏技巧",
                ),
            ),
        )
        val wTech = CoursePlazaModel.enrichWorkoutForPlaza(
            CatalogWorkout(
                id = "w-tech",
                title = "踏频金字塔",
                category = "TECHNIQUE",
                description = "技巧课程",
                durationSeconds = 2400,
                estimatedLoadPoints = 48,
                primaryZone = 2,
                intensityFactor = 0.76,
                steps = listOf(CatalogWorkoutStep("s1", "主段", 1800, 0.76)),
                rawJson = "{}",
                plazaProjection = CatalogPlazaProjection(
                    primarySectionId = "technique",
                    sections = listOf(PlazaSectionMembership("technique", isPrimary = true, sortOrder = 1)),
                    groupLabel = "2A · 长间歇 · 现有库可用",
                ),
            ),
        )

        assertEquals("甜区 坡道高踏频", wCross.displayName)
        assertEquals("6–8 分钟长间歇", wTech.groupLabel)

        val techTheme = CoursePlazaModel.buildThemeItems(listOf(wCross, wTech)).first { it.id == "technique" }
        val chapters = CoursePlazaModel.getChapterGroups(
            item = techTheme,
            kind = PlazaDeckKind.THEMES,
            workouts = listOf(wCross, wTech),
        )
        assertEquals(listOf("6–8 分钟长间歇", "跨类技巧拓展"), chapters.map { it.name })
    }

    @Test
    fun aggregatesWorkoutHistoryByWorkoutIdAndTitleWithLatestTimestamp() {
        val w1 = CatalogWorkout(
            id = "sweet-spot-3x12",
            title = "甜区训练 3×12′",
            category = "SWEET_SPOT",
            description = "",
            durationSeconds = 3000,
            estimatedLoadPoints = 75,
            primaryZone = 3,
            intensityFactor = 0.89,
            steps = emptyList(),
            rawJson = "{}",
        )
        val w2 = CatalogWorkout(
            id = "vo2-5x4",
            title = "最大摄氧 5×4′",
            category = "VO2_MAX",
            description = "",
            durationSeconds = 2700,
            estimatedLoadPoints = 82,
            primaryZone = 5,
            intensityFactor = 1.04,
            steps = emptyList(),
            rawJson = "{}",
        )

        val records = listOf(
            LocalRideRecord(
                id = "ride-1",
                title = "甜区训练 3×12′",
                startedAtIso = "2026-12-18T10:00:00Z",
                durationSeconds = 3000,
                distanceMeters = 28000.0,
                avgPowerW = 220,
                maxPowerW = 260,
                avgHrBpm = 158,
                loadPoints = 75,
                fitFilePath = "/tmp/1.fit",
                fitSha256 = "aaa",
                hasReadyMarker = true,
            ),
            LocalRideRecord(
                id = "ride-2",
                title = "自定义标题",
                startedAtIso = "2026-12-19T12:30:00Z",
                durationSeconds = 2700,
                distanceMeters = 25000.0,
                avgPowerW = 245,
                maxPowerW = 310,
                avgHrBpm = 172,
                loadPoints = 82,
                fitFilePath = "/tmp/2.fit",
                fitSha256 = "bbb",
                hasReadyMarker = true,
                workoutId = "vo2-5x4",
            ),
            LocalRideRecord(
                id = "ride-3",
                title = "甜区训练 3×12′",
                startedAtIso = "2026-12-17T09:00:00Z",
                durationSeconds = 3000,
                distanceMeters = 27500.0,
                avgPowerW = 218,
                maxPowerW = 255,
                avgHrBpm = 155,
                loadPoints = 74,
                fitFilePath = "/tmp/3.fit",
                fitSha256 = "ccc",
                hasReadyMarker = true,
                workoutId = "sweet-spot-3x12",
            ),
        )

        val stats = CoursePlazaModel.aggregateWorkoutHistory(records, listOf(w1, w2))
        assertEquals(2, stats.completedCounts["sweet-spot-3x12"])
        assertEquals(1, stats.completedCounts["vo2-5x4"])
        assertEquals("vo2-5x4", stats.lastRiddenWorkoutId)
    }

    @Test
    fun parsesSegmentRevisionAndContentHashForSquadFingerprintVerification() {
        val dataDir = createTempCycleKitDataDir()
        try {
            val repo = OfflineCatalogRepository(
                assetSource = DirectoryCatalogAssetSource(locateDesktopResourcesDir()),
                cyclekitDataDir = dataDir,
            )
            val featuredEw = repo.findRouteBySegmentId("csp-synth-short-climb")
            assertNotNull(featuredEw)
            assertEquals(1, featuredEw!!.revision)
            assertTrue(
                "Expected sha256 contentHash on csp-synth-short-climb, got '${featuredEw.contentHash}'",
                featuredEw.contentHash.startsWith("sha256:") && featuredEw.contentHash.length > 20,
            )

            // Verify custom revision & contentHash parsing on synthetic temp catalog
            val customRoot = Files.createTempDirectory("cyclekit-seg-rev-test").toFile()
            try {
                File(customRoot, "segments").mkdirs()
                File(customRoot, "workouts").mkdirs()
                File(customRoot, "worlds").mkdirs()
                File(customRoot, "segments/custom-seg.json").writeText(
                    JSONObject().apply {
                        put("id", "custom-seg")
                        put("name", "自定义验证赛段")
                        put("revision", 4)
                        put("contentHash", "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789")
                        put("worldBinding", JSONObject().put("worldId", "synthetic-short-climb").put("direction", 1))
                        put("metrics", JSONObject().put("distanceMeters", 4200.0).put("totalAscentMeters", 180.0))
                    }.toString(),
                )
                val customRepo = OfflineCatalogRepository(
                    assetSource = DirectoryCatalogAssetSource(customRoot),
                    cyclekitDataDir = dataDir,
                )
                val customRoute = customRepo.findRouteBySegmentId("custom-seg")
                assertNotNull(customRoute)
                assertEquals(4, customRoute!!.revision)
                assertEquals(
                    "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
                    customRoute.contentHash,
                )
                assertFalse(customRoute.contentHash.isBlank())
            } finally {
                customRoot.deleteRecursively()
            }
        } finally {
            dataDir.deleteRecursively()
        }
    }
}
