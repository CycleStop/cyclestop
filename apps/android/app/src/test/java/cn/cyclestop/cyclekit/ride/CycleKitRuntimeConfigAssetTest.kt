package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.BuildConfig
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class CycleKitRuntimeConfigAssetTest {

    private fun resolveAppDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".").canonicalFile
        return when {
            File(cwd, "build.gradle.kts").exists() && File(cwd, "src/main").isDirectory -> cwd
            File(cwd, "app/build.gradle.kts").exists() -> File(cwd, "app")
            else -> File(cwd, "apps/android/app")
        }
    }

    private fun resolveStagedRuntimeConfigFile(appDir: File): File {
        val explicitDir = System.getProperty("cyclestop.runtimeConfig.stagedDir")?.trim().orEmpty()
        if (explicitDir.isNotEmpty()) {
            return File(explicitDir, "cyclekit-runtime.json")
        }
        // Strictly resolve ONLY the current build mode's staged output — never cross-mode fallback!
        val relBase = if (BuildConfig.PACK_MODE == "official") {
            "build/official/generated/cyclekitRuntimeConfig/cyclekit-runtime.json"
        } else {
            "build/generated/cyclekitRuntimeConfig/cyclekit-runtime.json"
        }
        return File(appDir, relBase)
    }

    @Test
    fun bundledAssetHasSchemaVersion2AndAllRequiredKeysAndMatchesAuthoritativeConfig() {
        val appDir = resolveAppDir()
        val assetFile = resolveStagedRuntimeConfigFile(appDir)
        val repoConfigFile = File(appDir, "../../../config/cyclekit-runtime.json").canonicalFile

        assertTrue("Expected bundled asset for mode=${BuildConfig.PACK_MODE} at ${assetFile.absolutePath}", assetFile.exists())
        assertTrue("Expected authoritative config at ${repoConfigFile.absolutePath}", repoConfigFile.exists())

        val assetJson = JSONObject(assetFile.readText(Charsets.UTF_8))
        val repoJson = JSONObject(repoConfigFile.readText(Charsets.UTF_8))

        assertEquals(2, assetJson.getInt("schemaVersion"))

        val requiredRootKeys = listOf(
            "schemaVersion",
            "session",
            "telemetry",
            "commands",
            "devices",
            "diagnostics",
            "safetyPolicies"
        )
        for (key in requiredRootKeys) {
            assertTrue("Missing required root key '$key' in assets/cyclekit-runtime.json", assetJson.has(key))
        }

        // Must match authoritative config/cyclekit-runtime.json exactly (normalized whitespace)
        assertEquals(repoJson.toString(), assetJson.toString())
    }
}
