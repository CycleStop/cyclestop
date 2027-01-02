package cn.cyclestop.cyclekit.cloud

import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.ble.DiscoveredGattCharacteristic
import cn.cyclestop.cyclekit.ble.NoOpRigSimBleIoSentinel
import cn.cyclestop.cyclekit.ble.RigSimContract
import cn.cyclestop.cyclekit.ble.RigSimNoOpBleTransport
import cn.cyclestop.cyclekit.ble.RigSimRideLoopCoordinator
import cn.cyclestop.cyclekit.packs.DirectoryPackBinaryAssetSource
import cn.cyclestop.cyclekit.packs.PackLoader
import cn.cyclestop.cyclekit.packs.SceneRegistry
import cn.cyclestop.cyclekit.ride.ErgCommandOutcome
import cn.cyclestop.cyclekit.ride.NativeBleIoBridge
import cn.cyclestop.cyclekit.ride.NativeRuntimeCallbacks
import cn.cyclestop.cyclekit.ride.NativeTickMetrics
import cn.cyclestop.cyclekit.ride.CycleKitNativeEngineClient
import cn.cyclestop.cyclekit.ride.ReleaseOutcome
import cn.cyclestop.cyclekit.ride.RideCatalogAssetReader
import cn.cyclestop.cyclekit.ride.RideSessionCommandAssembler
import cn.cyclestop.cyclekit.ride.SafetyLimitsConfig
import cn.cyclestop.cyclekit.ui.components.RiderGarageCatalog
import okhttp3.Request
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.nio.charset.StandardCharsets

class RigSimAndNoCloudContractTest {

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
                "Missing staged open-packs index.json at cyclestop.openPacks.stagedDir=${fromProp.absolutePath}"
            }
            return fromProp
        }
        val appDir = resolveAppDir()
        val mode = BuildConfig.PACK_MODE
        val relBase = if (mode == "official") "build/official/generated/openPacks/$mode/staged" else "build/generated/openPacks/$mode/staged"
        val stagedDir = File(appDir, relBase)
        check(File(stagedDir, "index.json").isFile) {
            "Missing staged open-packs dir for mode=$mode at ${stagedDir.absolutePath}"
        }
        return stagedDir
    }

    @Test
    fun cloudConfigDefaultsOfflineRigSimInDemoAndOfficialBleInOfficial() {
        val demo = AndroidCloudConfigResolver.resolve(packMode = "demo")
        assertEquals(AndroidCloudMode.OFFLINE, demo.cloudMode)
        assertEquals(AndroidRuntimeAdapter.RIGSIM, demo.adapter)
        assertTrue(demo.isOfflineNoCloud)
        assertTrue(demo.isRigSimActive)
        assertEquals("", demo.effectiveApiOrigin())
        assertEquals("", demo.effectiveIssuerOrigin())
        assertFalse(demo.capabilities.oauthLogin)
        assertFalse(demo.capabilities.fitUpload)
        assertFalse(demo.capabilities.plannedWorkoutsSync)
        assertFalse(demo.capabilities.embeddedWeb)
        assertFalse(demo.capabilities.updateCheck)
        assertFalse(demo.capabilities.squad)
        assertFalse(demo.capabilities.voiceAssistant)
        assertTrue(demo.capabilities.rigsimAutoConnect)

        // Private official default NEVER selects rigsim
        val official = AndroidCloudConfigResolver.resolve(packMode = "official")
        assertEquals(AndroidCloudMode.OFFICIAL, official.cloudMode)
        assertEquals(AndroidRuntimeAdapter.BLE, official.adapter)
        assertFalse(official.isOfflineNoCloud)
        assertFalse(official.isRigSimActive)
        assertTrue(official.capabilities.oauthLogin)
        assertTrue(official.capabilities.fitUpload)
        assertTrue(official.capabilities.plannedWorkoutsSync)
        assertFalse(official.capabilities.rigsimAutoConnect)
    }

    @Test
    fun customCloudOptInRetainsStandardOAuthSyncUploadContractAndFailsClosedOnInvalid() {
        val validJson = JSONObject().apply {
            put("issuerOrigin", "https://auth.example.invalid")
            put("apiOrigin", "https://api.example.invalid")
            put("clientId", "community-android-client")
            put("redirectUri", "org.example.cyclekit://oauth/callback")
            put("scopes", org.json.JSONArray(listOf("read:profile", "write:activities", "read:workouts")))
            put("fitUploadEnabled", true)
            put("plannedWorkoutsSyncEnabled", true)
        }.toString()

        val custom = AndroidCloudConfigResolver.resolve(
            packMode = "demo",
            customCloudJson = validJson,
        )
        assertEquals(AndroidCloudMode.CUSTOM, custom.cloudMode)
        assertNotNull(custom.customCloud)
        assertTrue(custom.capabilities.oauthLogin)
        assertTrue(custom.capabilities.fitUpload)
        assertTrue(custom.capabilities.plannedWorkoutsSync)
        assertEquals("https://auth.example.invalid/oauth/authorize", custom.customCloud!!.authorizeEndpoint)
        assertEquals("https://api.example.invalid/oauth/token", custom.customCloud!!.tokenEndpoint)
        assertEquals("https://api.example.invalid/platform/api/v1/main/activity-fit-uploads", custom.customCloud!!.fitUploadEndpoint)
        assertEquals("https://api.example.invalid/platform/api/v1/main/planned-workouts", custom.customCloud!!.plannedWorkoutsEndpoint)

        // Forced offline overrides custom config cleanly
        val forcedOffline = AndroidCloudConfigResolver.resolve(
            packMode = "demo",
            customCloudJson = validJson,
            cloudModeOverride = "offline",
        )
        assertEquals(AndroidCloudMode.OFFLINE, forcedOffline.cloudMode)
        assertNull(forcedOffline.customCloud)

        // Invalid / non-HTTPS custom config fails closed to OFFLINE (never falls back to official domains)
        val badHttp = JSONObject(validJson).apply { put("apiOrigin", "http://insecure.example.invalid") }.toString()
        val failedClosed = AndroidCloudConfigResolver.resolve(packMode = "demo", customCloudJson = badHttp)
        assertEquals(AndroidCloudMode.OFFLINE, failedClosed.cloudMode)
        assertNull(failedClosed.customCloud)
        assertEquals("", failedClosed.effectiveApiOrigin())
    }

    @Test
    fun observableOfflineNetworkGuardBlocksAllOutboundRequestsWithZeroCount() {
        val guard = ObservableOfflineNetworkGuard { AndroidCloudMode.OFFLINE }
        val client = guard.wrapHttpClient()

        val attemptedUrls = listOf(
            "https://example.invalid/oauth/token",
            "https://example.invalid/platform/api/v1/main/me",
            "https://example.invalid/platform/api/v1/main/planned-workouts",
            "https://example.invalid/platform/api/v1/main/activity-fit-uploads",
            "https://example.invalid/updates/latest.json",
            "https://example.invalid/assistant/v1/chat",
        )
        for (url in attemptedUrls) {
            var threw = false
            try {
                client.newCall(Request.Builder().url(url).build()).execute().close()
            } catch (e: IOException) {
                threw = e.message?.contains("CLOUD_OFFLINE_MODE") == true
            }
            assertTrue("Expected CLOUD_OFFLINE_MODE IOException for $url", threw)
        }
        assertEquals("Outbound network count MUST stay strictly 0 in offline mode", 0, guard.outboundRequestCount)
        assertEquals(attemptedUrls.size, guard.blockedOfflineAttemptCount)
    }

    @Test
    fun rigSimAdapterConfigInjectionGuardsAndNoPhysicalBleCalls() {
        val baseRuntimeJson = """
            {
              "schemaVersion": 2,
              "session": {"startTimeoutSeconds": 3600, "endOperationTimeoutSeconds": 5},
              "telemetry": {"powerFreshnessSeconds": 2.5, "cadenceFreshnessSeconds": 2.5, "heartRateFreshnessSeconds": 5},
              "commands": {"responseTimeoutSeconds": 2.5, "rampUpdateIntervalSeconds": 1},
              "devices": {"scanWindowSeconds": 15},
              "diagnostics": {"dashboardEnabled": false},
              "safetyPolicies": {"enabled": ["disable_automatic_control_retry", "block_new_control_when_uncertain"]}
            }
        """.trimIndent()

        // BLE leaves config untouched; RigSim injects top-level "adapter":"rigsim"
        assertEquals(baseRuntimeJson, RigSimContract.injectRuntimeAdapterConfig(baseRuntimeJson, AndroidRuntimeAdapter.BLE))
        val rigsimCfg = JSONObject(RigSimContract.injectRuntimeAdapterConfig(baseRuntimeJson, AndroidRuntimeAdapter.RIGSIM))
        assertEquals("rigsim", rigsimCfg.getString("adapter"))
        assertEquals(2, rigsimCfg.getInt("schemaVersion"))

        // Address normalization preserves lowercase rigsim IDs while uppercasing BLE MACs
        assertEquals("rigsim:ftms-trainer-01", RigSimContract.normalizeDeviceAddress("  RIGSIM:FTMS-TRAINER-01 "))
        assertEquals("rigsim:hr-strap-01", RigSimContract.normalizeDeviceAddress("rigsim:hr-strap-01"))
        assertEquals("AA:BB:CC:DD:EE:FF", RigSimContract.normalizeDeviceAddress("aa:bb:cc:dd:ee:ff"))

        // Real BLE path rejects all rigsim.* commands and rigsim:* device IDs fail-closed
        val cmdBlocked = RigSimContract.validateCommandAndDeviceGuard(
            adapter = AndroidRuntimeAdapter.BLE,
            method = RigSimContract.METHOD_INJECT_FAULT,
        )
        assertNotNull(cmdBlocked)
        assertEquals(RigSimContract.ERR_RIGSIM_NOT_ACTIVE, cmdBlocked!!.first)

        val autoBlocked = RigSimContract.validateCommandAndDeviceGuard(
            adapter = AndroidRuntimeAdapter.BLE,
            method = RigSimContract.METHOD_AUTO_CONNECT,
        )
        assertEquals(RigSimContract.ERR_RIGSIM_NOT_ACTIVE, autoBlocked!!.first)

        val devBlocked = RigSimContract.validateCommandAndDeviceGuard(
            adapter = AndroidRuntimeAdapter.BLE,
            deviceAddress = RigSimContract.TRAINER_DEVICE_ID,
        )
        assertNotNull(devBlocked)
        assertEquals(RigSimContract.ERR_RIGSIM_DEVICE_FORBIDDEN_ON_BLE, devBlocked!!.first)

        // RigSim mode permits rigsim commands and IDs
        assertNull(
            RigSimContract.validateCommandAndDeviceGuard(
                adapter = AndroidRuntimeAdapter.RIGSIM,
                method = RigSimContract.METHOD_AUTO_CONNECT,
                deviceAddress = RigSimContract.TRAINER_DEVICE_ID,
            )
        )

        // Sentinel & no-op transport perform zero physical BLE calls and require zero BLE permissions
        val sentinel = NoOpRigSimBleIoSentinel()
        val transport = RigSimNoOpBleTransport()
        assertEquals(0, sentinel.outboundCallCount)
        assertEquals(0, transport.physicalBleCallCount)
        assertFalse(transport.requiresAndroidBluetoothConnectForForeground(RigSimContract.TRAINER_DEVICE_ID))
    }

    @Test
    fun rigSimEndToEndContractLoopPassesAutoConnectErgSimDisconnectRecoverReleaseHonestyAndFit() {
        assumeTrue("Demo-staged RigSim loop contract test runs only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val snap = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = true).loadAll()
        val registry = SceneRegistry(snap.scenes, snap.quarantinedSegmentIds)
        val assembler = RideSessionCommandAssembler(
            assetReader = RideCatalogAssetReader { null },
            openPackSceneRegistry = registry,
        )

        // Contract-compliant deterministic engine stub exercising host command chain without touching physical BLE
        val commandsSeen = mutableListOf<String>()
        var releaseFailFault = false
        val stubEngine = object : CycleKitNativeEngineClient {
            override val backendName: String = "rigsim-contract-harness"
            override val isNativeRustActive: Boolean = true
            private var epoch = 1L

            override fun start(configJson: String, userDataDir: String, bleIo: NativeBleIoBridge, callbacks: NativeRuntimeCallbacks) = Unit
            override fun onScanResult(address: String, name: String?, rssi: Int, serviceUuids: List<String>) = Unit
            override fun onConnected(address: String) = Unit
            override fun onMtuChanged(address: String, mtu: Int, ok: Boolean) = Unit
            override fun onServicesDiscovered(address: String, characteristics: List<DiscoveredGattCharacteristic>) = Unit
            override fun onCharacteristicRead(address: String, characteristicUuid: String, value: ByteArray, ok: Boolean, error: String?) = Unit
            override fun onCharacteristicWrite(address: String, characteristicUuid: String, ok: Boolean, error: String?) = Unit
            override fun onCharacteristicChanged(address: String, characteristicUuid: String, value: ByteArray) = Unit
            override fun onSubscribeResult(address: String, characteristicUuid: String, ok: Boolean, error: String?) = Unit
            override fun onDisconnected(address: String, statusCode: Int) = Unit
            override fun connectFtmsTrainer(address: String, label: String?) = Unit
            override fun connectHrSensor(address: String, label: String?) = Unit
            override fun advanceControlEpoch(minEpoch: Long): Long { epoch = maxOf(epoch, minEpoch); return epoch }
            override fun currentControlEpoch(): Long = epoch
            override fun setErgTargetWatts(targetWatts: Int, controlEpoch: Long): ErgCommandOutcome =
                ErgCommandOutcome(ok = true, targetWatts = targetWatts, outcome = "confirmed")
            override fun setErgTargetWatts(watts: Int): String = """{"ok":true,"target_watts":$watts}"""
            override fun setSimGradePercentGuarded(gradePercent: Double, controlEpoch: Long): String {
                assertTrue("SIM grade must honor ble_limits -10..20", gradePercent in -10.0..20.0)
                return """{"ok":true,"outcome":"confirmed","grade_percent":$gradePercent}"""
            }
            override fun releaseTrainerControlGraceful(budgetMs: Long): ReleaseOutcome =
                if (releaseFailFault) {
                    ReleaseOutcome(confirmed = false, confirmationLevel = "unconfirmed", detail = "fault_release_fail")
                } else {
                    ReleaseOutcome(confirmed = true, confirmationLevel = "confirmed", detail = "confirmed")
                }
            override fun pollTelemetryDeltaJson(): String? = null
            override fun tickMetricsSnapshot(): NativeTickMetrics = NativeTickMetrics()
            override fun healthSummaryJson(): String = """{"ok":true}"""
            override fun shutdown(budgetMs: Long) = Unit

            override fun dispatchCommandJson(commandJson: String): String {
                val obj = JSONObject(commandJson)
                val method = obj.optString("method")
                val params = obj.optJSONObject("params")
                commandsSeen.add(method)
                return when (method) {
                    RigSimContract.METHOD_INJECT_FAULT -> {
                        if (params?.optBoolean("clear_faults", false) == true) {
                            releaseFailFault = false
                        } else if (params?.has("release_fail") == true) {
                            releaseFailFault = params.optBoolean("release_fail", false)
                        }
                        """{"ok":true}"""
                    }
                    "activity.end" -> """{"ok":true,"activity_id":"rigsim-act-01","fit_path":"/offline/guest/activity-results/rigsim-act-01.fit"}"""
                    "activity.result" -> """{"ok":true,"activity_id":"rigsim-act-01","fit_path":"/offline/guest/activity-results/rigsim-act-01.fit","distance_meters":1500.0}"""
                    else -> """{"ok":true}"""
                }
            }
        }

        val launchJson = JSONObject().apply {
            put("launchKind", "ROUTE_SIM")
            put("title", "Synthetic Short Climb")
            put("worldId", "synthetic-short-climb")
            put("segmentId", "csp-synth-short-climb")
            put("segmentSource", "open-pack")
            put("ownerScope", "guest")
        }.toString()

        val report = RigSimRideLoopCoordinator.runFullContractLoop(
            engineClient = stubEngine,
            commandAssembler = assembler,
            launchConfigJson = launchJson,
            targetErgWatts = 220,
            targetSimGradePct = 5.8,
            safetyLimits = SafetyLimitsConfig(),
        )
        assertTrue("Expected full RigSim contract loop to succeed: $report", report.ok)
        assertEquals(220, report.ergConfirmedWatts)
        assertEquals(5.8, report.simConfirmedGradePct, 0.01)
        assertTrue(report.disconnectInjected)
        assertTrue(report.reconnectConfirmed)
        assertTrue("Unconfirmed release MUST report confirmed=false", report.unconfirmedReleaseHonestyVerified)
        assertTrue(report.confirmedReleaseOutcome.confirmed)
        assertEquals("/offline/guest/activity-results/rigsim-act-01.fit", report.fitFilePath)
        assertEquals(0, report.physicalBleCalls)
        assertTrue(RigSimContract.METHOD_AUTO_CONNECT in commandsSeen)
        assertTrue("activity.create" in commandsSeen)
        assertTrue("activity.start" in commandsSeen)
        assertTrue(RigSimContract.METHOD_INJECT_FAULT in commandsSeen)
        assertTrue("devices.reconnect" in commandsSeen)
        assertTrue("activity.resume" in commandsSeen)
        assertTrue("activity.end" in commandsSeen)
    }

    @Test
    fun dianaP2FixesDemoHudLabelAndNeutralRiderGarageWith20Bones() {
        assumeTrue("Demo HUD/Rider pack assertions run only in community/demo packMode", BuildConfig.IS_DEMO_PACK_MODE)
        val stagedDir = locateStagedOpenPacksDir()
        val snap = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = true).loadAll()

        // Diana P2-2: HUD minimal static label unified to "DEMO", digest prefix 4c32517f
        val hudPack = snap.huds.single()
        val modeLabel = hudPack.entry.widgets.firstOrNull { it.id == "mode-label" }
        assertNotNull(modeLabel)
        assertEquals("DEMO", modeLabel!!.text)
        assertTrue(
            "Expected HUD pack canonical digest prefix sha256:4c32517f, got ${hudPack.digest}",
            hudPack.digest.startsWith("sha256:4c32517f"),
        )

        // Diana P2-3: Rider basic dynamically reports real 20 bones (NOT hardcoded 21)
        val riderPack = snap.riders.single()
        assertEquals(20, riderPack.entry.bones.size)

        // Diana P2-3: Public demo RiderGarageCatalog uses ONLY the full neutral geometric catalog labels
        val expectedDemoKitLabels = listOf(
            "浅岩几何白",
            "深岩青线",
            "深蓝几何",
            "暖红几何",
            "深绿几何",
            "琥珀几何",
        )
        val expectedDemoBikeLabels = listOf(
            "气动几何车架",
            "轻量几何车架",
            "耐力几何车架",
            "领骑几何车架",
        )
        val expectedDemoBikeTags = listOf(
            "标准气动",
            "轻量爬坡",
            "长距耐力",
            "青色涂装",
        )
        assertEquals(expectedDemoKitLabels, RiderGarageCatalog.kits(demoMode = true).map { it.label })
        assertEquals(expectedDemoBikeLabels, RiderGarageCatalog.bikes(demoMode = true).map { it.label })
        assertEquals(expectedDemoBikeTags, RiderGarageCatalog.bikes(demoMode = true).map { it.tag })
    }

    @Test
    fun apkBuildScriptIncludesByteForByteLicenseAssetsAndServiceWiresRigSimGuards() {
        val appDir = resolveAppDir()
        val gradleText = File(appDir, "build.gradle.kts").readText(StandardCharsets.UTF_8)
        assertTrue(gradleText.contains("""include("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.generated.txt")"""))
        assertTrue(gradleText.contains("""into("licenses")"""))
        assertTrue(gradleText.contains("RUNTIME_ADAPTER"))
        assertTrue(gradleText.contains("CLOUD_MODE"))

        val serviceText = File(
            appDir,
            "src/main/java/cn/cyclestop/cyclekit/ride/RideForegroundService.kt"
        ).readText(StandardCharsets.UTF_8)
        assertTrue(serviceText.contains("RigSimNoOpBleTransport"))
        assertTrue(serviceText.contains("NoOpRigSimBleIoSentinel"))
        assertTrue(serviceText.contains("RigSimContract.injectRuntimeAdapterConfig"))
        assertTrue(serviceText.contains("RigSimContract.validateCommandAndDeviceGuard"))
    }

    @Test
    fun publicQuickWorkoutTrainingLoadMatchesCatalogAndSettlementConsistency() {
        // 1. Public quick-workout JSON using `metrics.trainingLoad` (aligned with android.py transform)
        //    parses identically to legacy private `"trainingLoad"` in OfflineCatalogRepository & assembles cleanly.
        val publicQuickWorkoutJson = JSONObject().apply {
            put("id", "planned:quick-tempo-30m")
            put("name", "快速节奏 30 分钟")
            put("category", "TEMPO")
            put("description", "公开示范快速课程")
            put("metrics", JSONObject().apply {
                put("durationSeconds", 1800)
                put("stepCount", 1)
                put("trainingLoad", 42)
                put("intensityFactor", 0.85)
            })
            put("steps", org.json.JSONArray().put(
                JSONObject().apply {
                    put("id", "step-1")
                    put("name", "稳态节奏")
                    put("durationSeconds", 1800)
                    put("targetPowerFraction", 0.85)
                    put("modePreset", "ERG")
                }
            ))
        }.toString()

        val tempDir = java.nio.file.Files.createTempDirectory("quick-workout-training-load").toFile()
        try {
            val workoutsDir = File(tempDir, "workouts").apply { mkdirs() }
            File(workoutsDir, "quick-tempo.json").writeText(publicQuickWorkoutJson, StandardCharsets.UTF_8)
            val repo = cn.cyclestop.cyclekit.catalog.OfflineCatalogRepository(
                assetSource = cn.cyclestop.cyclekit.catalog.DirectoryCatalogAssetSource(tempDir),
                cyclekitDataDir = File(tempDir, "data").apply { mkdirs() },
            )
            val parsedWorkouts = repo.loadWorkouts(forceReload = true)
            assertEquals(1, parsedWorkouts.size)
            assertEquals(42, parsedWorkouts.single().estimatedLoadPoints)

            // Assemble WORKOUT_ERG launch command with inline public quick-workout JSON
            val assembler = RideSessionCommandAssembler(RideCatalogAssetReader { null })
            val launchJson = JSONObject().apply {
                put("launchKind", "WORKOUT_ERG")
                put("title", "快速节奏 30 分钟")
                put("workoutId", "planned:quick-tempo-30m")
                put("inlineWorkoutJson", publicQuickWorkoutJson)
                put("ownerScope", "guest")
            }.toString()
            val assembled = assembler.assembleStartCommands(launchJson)
            assertTrue("Expected WORKOUT_ERG assembly success, got $assembled", assembled is cn.cyclestop.cyclekit.ride.RideStartAssemblyResult.Success)

            // 2. Settlement payload extraction compatibly reads trainingLoad, training_load, loadPoints, load_points
            val fromTrainingLoadCamel = RideSessionCommandAssembler.extractFinishedRidePayload(
                endResponseJson = """{"ok":true,"activityId":"act-tl-1","fitPath":"/offline/act-tl-1.fit","trainingLoad":42}""",
                resultResponseJson = null,
            )
            assertEquals(42, fromTrainingLoadCamel.optInt("loadPoints", -1))

            val fromSummaryTrainingLoad = RideSessionCommandAssembler.extractFinishedRidePayload(
                endResponseJson = null,
                resultResponseJson = """{"ok":true,"activity_id":"act-tl-2","fit_path":"/offline/act-tl-2.fit","summary":{"trainingLoad":42.4}}""",
            )
            assertEquals(42, fromSummaryTrainingLoad.optInt("loadPoints", -1))

            val fromLegacySnake = RideSessionCommandAssembler.extractFinishedRidePayload(
                endResponseJson = """{"ok":true,"activity_id":"act-tl-3","fit_path":"/offline/act-tl-3.fit","training_load":42}""",
                resultResponseJson = null,
            )
            assertEquals(42, fromLegacySnake.optInt("loadPoints", -1))

            val fromLoadPoints = RideSessionCommandAssembler.extractFinishedRidePayload(
                endResponseJson = """{"ok":true,"activity_id":"act-tl-4","fit_path":"/offline/act-tl-4.fit","load_points":42}""",
                resultResponseJson = null,
            )
            assertEquals(42, fromLoadPoints.optInt("loadPoints", -1))
        } finally {
            tempDir.deleteRecursively()
        }
    }
}
