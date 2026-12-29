package cn.cyclestop.cyclekit.ride

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class CycleKitRuntimeConfigAssetTest {

    private fun resolveProjectDir(): File {
        val cwd = File(System.getProperty("user.dir") ?: ".").canonicalFile
        // Gradle unit test working dir is apps/android/app
        return if (File(cwd, "build/generated/cyclekitRuntimeConfig/cyclekit-runtime.json").exists()) {
            cwd
        } else if (File(cwd, "app/build/generated/cyclekitRuntimeConfig/cyclekit-runtime.json").exists()) {
            File(cwd, "app")
        } else {
            File(cwd, "apps/android/app")
        }
    }

    @Test
    fun bundledAssetHasSchemaVersion2AndAllRequiredKeysAndMatchesAuthoritativeConfig() {
        val appDir = resolveProjectDir()
        val assetFile = File(appDir, "build/generated/cyclekitRuntimeConfig/cyclekit-runtime.json")
        val repoConfigFile = File(appDir, "../../../config/cyclekit-runtime.json").canonicalFile

        assertTrue("Expected bundled asset at ${assetFile.absolutePath}", assetFile.exists())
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
