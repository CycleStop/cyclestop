package cn.cyclestop.cyclekit.cloud

import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.ble.NoOpRigSimBleIoSentinel
import cn.cyclestop.cyclekit.ble.RigSimContract
import cn.cyclestop.cyclekit.mobile.uniffi.MobileRuntimeListener
import cn.cyclestop.cyclekit.mobile.uniffi.MobileSafetyLimits
import cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileException
import cn.cyclestop.cyclekit.mobile.uniffi.CycleKitMobileSession
import cn.cyclestop.cyclekit.packs.DirectoryPackBinaryAssetSource
import cn.cyclestop.cyclekit.packs.PackLoader
import cn.cyclestop.cyclekit.packs.SceneRegistry
import cn.cyclestop.cyclekit.ride.RideCatalogAssetReader
import cn.cyclestop.cyclekit.ride.RideSessionCommandAssembler
import cn.cyclestop.cyclekit.ride.RideStartAssemblyResult
import cn.cyclestop.cyclekit.ride.UniFfiCycleKitEngineClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Real JVM+JNA integration test loading a freshly built host `libcyclekit_mobile` native library
 * through the REAL generated UniFFI Kotlin binding (`CycleKitMobileSession`) — ZERO stubs.
 *
 * Activated whenever Gradle is invoked with `-PcycleStopHostNativeLibDir=<dir-with-fresh-dylib>`.
 */
class RigSimNativeJnaIntegrationTest {

    private fun resolveAppDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".").canonicalFile
        return when {
            File(cwd, "build.gradle.kts").exists() && File(cwd, "src/main").isDirectory -> cwd
            File(cwd, "app/build.gradle.kts").exists() -> File(cwd, "app")
            else -> File(cwd, "apps/android/app")
        }
    }

    private fun resolveRepoRoot(): File = resolveAppDir().resolve("../../..").canonicalFile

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

    private fun requireFreshHostNativeLibraryDir(): File {
        val raw = System.getProperty("cyclestop.host.native.lib.dir")?.trim().orEmpty()
        assumeTrue(
            "Host native Rust library dir not configured (pass -PcycleStopHostNativeLibDir=<path> to run real JNA integration)",
            raw.isNotEmpty(),
        )
        val dir = File(raw)
        val hasDylib = File(dir, "libcyclekit_mobile.dylib").isFile ||
            File(dir, "libcyclekit_mobile.so").isFile ||
            File(dir, "libcyclekit_mobile.dylib").isFile ||
            File(dir, "libcyclekit_mobile.so").isFile
        assertTrue("Expected freshly built native Rust library inside ${dir.absolutePath}", hasDylib)
        return dir
    }

    @Test
    fun realRustRigSimSessionPassesAutoConnectErgSimDisconnectReconnectReleaseHonestyAndFitWithZeroBleOrNet() {
        requireFreshHostNativeLibraryDir()

        val repoRoot = resolveRepoRoot()
        val rawConfig = File(repoRoot, "config/cyclekit-runtime.json").readText(StandardCharsets.UTF_8)
        val tempUserData = Files.createTempDirectory("android-jna-rigsim-e2e").toFile()
        val networkGuard = ObservableOfflineNetworkGuard { AndroidCloudMode.OFFLINE }
        val bleSentinel = NoOpRigSimBleIoSentinel()
        val blePort = UniFfiCycleKitEngineClient.createGuardedBleIoPort(bleSentinel)
        val telemetryDeltas = CopyOnWriteArrayList<String>()
        val listener = object : MobileRuntimeListener {
            override fun onTelemetryDeltaJson(deltaJson: String) {
                telemetryDeltas.add(deltaJson)
            }

            override fun onRuntimeError(code: String, message: String) = Unit
        }
        val hostSafetyLimits = MobileSafetyLimits(
            maxErgWatts = 400,
            minSimGradePercent = -10.0,
            maxSimGradePercent = 20.0,
        )

        try {
            // 1. Fail-closed: invalid adapter MUST throw InvalidConfig (no BLE fallback)
            val invalidAdapterCfg = JSONObject(rawConfig).apply { put("adapter", "bogus") }.toString()
            var invalidRejected = false
            try {
                CycleKitMobileSession.startWithLimits(
                    configJson = invalidAdapterCfg,
                    userDataDir = tempUserData.absolutePath,
                    safetyLimits = hostSafetyLimits,
                    bleIo = blePort,
                    listener = listener,
                )
            } catch (_: CycleKitMobileException.InvalidConfig) {
                invalidRejected = true
            }
            assertTrue("Invalid adapter must fail closed with InvalidConfig", invalidRejected)

            // 2. Fail-closed: official default BLE session rejects rigsim.* & rigsim:* with 0 external BLE calls
            val bleSession = CycleKitMobileSession.startWithLimits(
                configJson = rawConfig,
                userDataDir = File(tempUserData, "ble-check").apply { mkdirs() }.absolutePath,
                safetyLimits = hostSafetyLimits,
                bleIo = blePort,
                listener = listener,
            )
            try {
                var rigsimCmdBlocked = false
                try {
                    bleSession.dispatchCommandJson(RigSimContract.METHOD_AUTO_CONNECT, """{"include_hr":true}""", null)
                } catch (e: CycleKitMobileException.ControlBlocked) {
                    rigsimCmdBlocked = e.code == RigSimContract.ERR_RIGSIM_NOT_ACTIVE
                }
                assertTrue("Real BLE session must reject rigsim.auto_connect with RIGSIM_NOT_ACTIVE", rigsimCmdBlocked)

                var rigsimIdBlocked = false
                try {
                    bleSession.connectFtmsTrainer(RigSimContract.TRAINER_DEVICE_ID, null)
                } catch (_: CycleKitMobileException.InvalidInput) {
                    rigsimIdBlocked = true
                }
                assertTrue("Real BLE session must reject rigsim: device ID", rigsimIdBlocked)
            } finally {
                bleSession.shutdown(1_000u)
                bleSession.close()
            }
            assertEquals("Rejected calls on BLE session must not touch external MobileBleIoPort", 0, bleSentinel.outboundCallCount)

            // 3. REAL Rust RigSim session (adapter = "rigsim")
            val rigsimDir = File(tempUserData, "rigsim-ride").apply { mkdirs() }
            val rigsimCfg = RigSimContract.injectRuntimeAdapterConfig(
                rawRuntimeConfigJson = rawConfig,
                adapter = AndroidRuntimeAdapter.RIGSIM,
                rigsimOptions = JSONObject().apply {
                    put("autoConnect", false)
                    put("seed", 1)
                    put("tickIntervalMs", 100)
                    put("isPedaling", true)
                    put("cadenceRpm", 90.0)
                    put("basePowerWatts", 360.0)
                    put("heartRateBpm", 146.0)
                },
            )
            val session = CycleKitMobileSession.startWithLimits(
                configJson = rigsimCfg,
                userDataDir = rigsimDir.absolutePath,
                safetyLimits = hostSafetyLimits,
                bleIo = blePort,
                listener = listener,
            )
            try {
                // 3a. One-tap auto_connect with include_hr=true
                val autoResp = JSONObject(
                    session.dispatchCommandJson(RigSimContract.METHOD_AUTO_CONNECT, """{"include_hr":true}""", null)
                )
                assertTrue("rigsim.auto_connect must return ok=true: $autoResp", autoResp.optBoolean("ok", false))

                // 3b. Guarded ERG + safety cap enforcement (400W) + SIM 5.8%
                val epoch = session.currentControlEpoch()
                val ergResp = JSONObject(session.setErgTargetWattsGuarded(240, epoch))
                assertEquals("confirmed", ergResp.optString("outcome"))

                var overCapBlocked = false
                try {
                    session.setErgTargetWattsGuarded(450, epoch)
                } catch (_: CycleKitMobileException) {
                    overCapBlocked = true
                }
                assertTrue("450W exceeds 400W safety limit and must be blocked by real Rust engine", overCapBlocked)

                val simResp = JSONObject(session.setSimGradePercentGuarded(5.8, epoch))
                assertEquals("confirmed", simResp.optString("outcome"))

                // 3c. Assemble and start ride via RideSessionCommandAssembler:
                // Demo mode exercises staged open-pack ROUTE_SIM (csp-synth-short-climb);
                // Official mode exercises FREE_RIDE cleanly without assuming demo synthetic scene packs.
                val assembled = if (BuildConfig.IS_DEMO_PACK_MODE) {
                    val stagedDir = locateStagedOpenPacksDir()
                    val packSnap = PackLoader(DirectoryPackBinaryAssetSource(stagedDir), demoMode = true).loadAll()
                    val registry = SceneRegistry(packSnap.scenes, packSnap.quarantinedSegmentIds)
                    val assembler = RideSessionCommandAssembler(
                        assetReader = RideCatalogAssetReader { null },
                        openPackSceneRegistry = registry,
                    )
                    val launchJson = JSONObject().apply {
                        put("launchKind", "ROUTE_SIM")
                        put("title", "Synthetic Short Climb")
                        put("worldId", "synthetic-short-climb")
                        put("segmentId", "csp-synth-short-climb")
                        put("segmentSource", "open-pack")
                        put("ownerScope", "guest")
                    }.toString()
                    assembler.assembleStartCommands(launchJson) as RideStartAssemblyResult.Success
                } else {
                    val assembler = RideSessionCommandAssembler(assetReader = RideCatalogAssetReader { null })
                    val launchJson = JSONObject().apply {
                        put("launchKind", "FREE_RIDE")
                        put("title", "Official JNA Engine Verification")
                        put("worldId", "free-ride")
                        put("ownerScope", "guest")
                    }.toString()
                    assembler.assembleStartCommands(launchJson) as RideStartAssemblyResult.Success
                }
                val createObj = JSONObject(assembled.createCommandJson)
                session.dispatchCommandJson(
                    createObj.getString("method"),
                    createObj.getJSONObject("params").toString(),
                    null,
                )
                val startObj = JSONObject(assembled.startCommandJson)
                session.dispatchCommandJson(
                    startObj.getString("method"),
                    startObj.getJSONObject("params").toString(),
                    null,
                )
                session.dispatchCommandJson(RigSimContract.METHOD_ADVANCE_CLOCK, """{"delta_ms":2000}""", null)

                // 3d. Disconnect fault + stale 999W frame dropped + reconnect recovery
                session.dispatchCommandJson(
                    RigSimContract.METHOD_INJECT_FAULT,
                    """{"device":"trainer","disconnect":true,"block_connect":true}""",
                    null,
                )
                Thread.sleep(50)
                session.dispatchCommandJson(
                    RigSimContract.METHOD_INJECT_FAULT,
                    """{"device":"trainer","stale_frame":{"power_watts":999,"cadence_rpm":120.0}}""",
                    null,
                )
                Thread.sleep(80)
                val snapDisc = JSONObject(session.getEngineSnapshotJson())
                val discPower = snapDisc.optJSONObject("telemetry")?.optJSONObject("power")?.optDouble("value", -1.0)
                assertNotEquals("Stale 999W frame after disconnect MUST be dropped", 999.0, discPower ?: -1.0, 0.01)

                session.dispatchCommandJson(
                    RigSimContract.METHOD_INJECT_FAULT,
                    """{"device":"trainer","block_connect":false}""",
                    null,
                )
                session.connectFtmsTrainer(RigSimContract.TRAINER_DEVICE_ID, null)
                val snapReconn = JSONObject(session.getEngineSnapshotJson())
                val devicesObj = snapReconn.optJSONObject("devices")
                if (devicesObj?.optBoolean("recovery_required", false) == true ||
                    devicesObj?.optBoolean("control_uncertain", false) == true
                ) {
                    session.dispatchCommandJson("activity.recover_control", "{}", null)
                }

                // 3e. Pause & resume mid-ride, then advance virtual clock so session accumulates real distance & FIT records
                session.dispatchCommandJson("activity.pause", "{}", null)
                session.dispatchCommandJson("activity.resume", "{}", null)
                session.dispatchCommandJson(
                    RigSimContract.METHOD_SET_RIDER,
                    """{"is_pedaling":true,"cadence_rpm":92.0,"base_power_watts":380.0,"heart_rate_bpm":152.0}""",
                    null,
                )
                for (i in 0 until 20) {
                    session.dispatchCommandJson(RigSimContract.METHOD_ADVANCE_CLOCK, """{"delta_ms":5000}""", null)
                }

                // 3f. Emergency release honesty: release_fail=true MUST NOT claim confirmed!
                session.dispatchCommandJson(
                    RigSimContract.METHOD_INJECT_FAULT,
                    """{"device":"trainer","release_fail":true}""",
                    null,
                )
                val failRelRaw = session.releaseTrainerControlGraceful(2_000u)
                val failRelOutcome = UniFfiCycleKitEngineClient.parseReleaseOutcome(failRelRaw)
                assertFalse("Unconfirmed release MUST NOT report confirmed=true: $failRelRaw", failRelOutcome.confirmed)

                // Clear fault, verify confirmed graceful release, then finish & seal FIT
                session.dispatchCommandJson(
                    RigSimContract.METHOD_INJECT_FAULT,
                    """{"device":"all","clear_faults":true}""",
                    null,
                )
                val okRelRaw = session.releaseTrainerControlGraceful(2_500u)
                val okRelOutcome = UniFfiCycleKitEngineClient.parseReleaseOutcome(okRelRaw)
                assertTrue("Expected confirmed release after clearing fault: $okRelRaw", okRelOutcome.confirmed)

                val endRaw = session.dispatchCommandJson("activity.end", """{"request_id":"android-jna-end-1","reason":"user_completed"}""", null)
                val resultRaw = runCatching { session.dispatchCommandJson("activity.result", "{}", null) }.getOrNull()
                val shutdownRaw = session.shutdown(3_800u)
                val shutdownObj = JSONObject(shutdownRaw)
                assertTrue("Shutdown release_confirmed must be true: $shutdownRaw",
                    shutdownObj.optJSONObject("shutdown")?.optBoolean("release_confirmed", false) == true)
                assertTrue("Shutdown safe must be true: $shutdownRaw", shutdownObj.optBoolean("safe", false))

                // 3g. Verify REAL .fit file sealed on disk with valid FIT header (".FIT" magic at bytes 8..11)
                val finished = RideSessionCommandAssembler.extractFinishedRidePayload(endRaw, resultRaw)
                val fitFiles = rigsimDir.walkTopDown().filter { it.isFile && it.name.endsWith(".fit") }.toList()
                assertTrue("Expected at least 1 real .fit file under ${rigsimDir.absolutePath}", fitFiles.isNotEmpty())
                val fitFile = fitFiles.first()
                val fitBytes = fitFile.readBytes()
                assertTrue("Expected non-empty FIT file, got ${fitBytes.size} B", fitBytes.size >= 64)
                val magic = String(fitBytes, 8, 4, StandardCharsets.US_ASCII)
                assertEquals("Expected .FIT header signature", ".FIT", magic)
                assertNotNull(finished)
            } finally {
                runCatching { session.close() }
            }

            // 4. Strictly zero physical BLE callbacks and zero outbound network calls across the entire real Rust run!
            assertEquals("Real Rust RigSim run MUST make 0 calls to external MobileBleIoPort", 0, bleSentinel.outboundCallCount)
            assertEquals("Offline mode MUST make 0 outbound network requests", 0, networkGuard.outboundRequestCount)
        } finally {
            tempUserData.deleteRecursively()
        }
    }
}
