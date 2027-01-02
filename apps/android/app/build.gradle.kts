import java.io.File
import java.util.Properties
import groovy.json.JsonOutput
import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Verify before reading any optional distribution input, including configuration.
require(!gradle.startParameter.isConfigurationCacheRequested) {
    "Distribution verification runs on every build. Disable the Gradle configuration cache."
}
val overlay = providers.exec {
    workingDir(rootProject.file("../.."))
    commandLine("python3.12", "-B", "tools/verify-overlay.py")
}.standardOutput.asText.get().trim().takeIf { it.isNotEmpty() }?.let(::File)
val isDemoPackMode = overlay == null
val packMode = if (isDemoPackMode) "demo" else "official"
for (requested in listOfNotNull(providers.gradleProperty("cycleStopPackMode").orNull,
        providers.environmentVariable("CYCLESTOP_PACK_MODE").orNull)) {
    require(requested == packMode) { "Pack mode does not match verified build inputs" }
}
val distribution = overlay?.resolve("android")
val identity = Properties().apply {
    distribution?.resolve("build.properties")?.inputStream()?.use { load(it) }
}
fun identityValue(key: String, fallback: String): String =
    if (isDemoPackMode) fallback else identity.getProperty(key) ?: error("Missing $key")
require(!providers.gradleProperty("cycleStopMobile3dDir").isPresent) {
    "The viewport must be built from the same verified source as the application."
}
if (!isDemoPackMode) layout.buildDirectory.set(layout.projectDirectory.dir("build/official"))
val demoPacksRootOverride = providers.gradleProperty("cycleStopDemoPacksRoot").orNull?.trim()?.takeIf { it.isNotEmpty() }
val runtimeAdapterMode = (providers.gradleProperty("cycleStopRuntimeAdapter").orNull ?: if (isDemoPackMode) "rigsim" else "ble").trim().lowercase()
require(runtimeAdapterMode == "ble" || runtimeAdapterMode == "rigsim") {
    "Unsupported -PcycleStopRuntimeAdapter='$runtimeAdapterMode'. Expected 'rigsim' or 'ble'."
}
val cloudModeProp = (providers.gradleProperty("cycleStopCloudMode").orNull ?: if (isDemoPackMode) "offline" else "official").trim().lowercase()
require(cloudModeProp == "offline" || (!isDemoPackMode && cloudModeProp == "official")) {
    "Unsupported -PcycleStopCloudMode='$cloudModeProp'. Expected offline, or official with verified inputs."
}
require(providers.gradleProperty("cycleStopCustomCloudConfigJson").orNull.isNullOrBlank()) {
    "Custom endpoint injection is disabled for this distribution."
}

val androidWebGpu = providers.gradleProperty("cyclekitAndroidWebGpu").orNull != "false"
val webGpuAssets = layout.buildDirectory.dir("generated/cyclekitWebGpuDemo/assets")
val webGpuDist = layout.buildDirectory.dir("cyclekitWebGpuDemo/dist")
val openPacksStagedDir = layout.buildDirectory.dir("generated/openPacks/$packMode/staged")
val runtimeConfigStagedDir = layout.buildDirectory.dir("generated/cyclekitRuntimeConfig")

android {
    namespace = "cn.cyclestop.cyclekit"
    compileSdk = 35

    defaultConfig {
        applicationId = identityValue("applicationId", "cn.cyclestop.cyclekit")
        minSdk = 29
        targetSdk = 35
        val baselineCode = identityValue("versionCode", "100").toInt()
        versionCode = providers.gradleProperty("cycleStopOfficialVersionCode").orNull?.toInt()?.also {
            require(!isDemoPackMode && it > baselineCode)
        } ?: baselineCode
        versionName = identityValue("versionName", "0.1.0-oss")

        val devCloud = providers.gradleProperty("cycleStopCommunityDev").orNull == "true"
        require(!devCloud || isDemoPackMode)
        if (devCloud) applicationIdSuffix = ".dev"
        buildConfigField("boolean", "COMMUNITY_DEV", devCloud.toString())
        buildConfigField("String", "PACK_MODE", "\"$packMode\"")
        buildConfigField("boolean", "IS_DEMO_PACK_MODE", isDemoPackMode.toString())
        buildConfigField("String", "RUNTIME_ADAPTER", "\"$runtimeAdapterMode\"")
        buildConfigField("String", "CLOUD_MODE", "\"$cloudModeProp\"")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64").filter {
                file("src/main/jniLibs/$it/libcyclekit_mobile.so").isFile
            }
        }
    }

    buildTypes {
        debug {
            // Anonymous ephemeral debug signing managed by AGP inside GRADLE_USER_HOME/ANDROID_USER_HOME;
            // never reads any personal keystore or production signing credentials.
            isMinifyEnabled = false
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    if (distribution != null) {
        sourceSets["main"].java.srcDir(distribution.resolve("java"))
        sourceSets["main"].manifest.srcFile(distribution.resolve("AndroidManifest.xml"))
        sourceSets["test"].java.srcDir(distribution.resolve("test"))
        sourceSets["debug"].res.srcDir(overlay!!.resolve("files/apps/android/app/src/main/res"))
        sourceSets["release"].res.srcDir(overlay.resolve("files/apps/android/app/src/main/res"))
    } else {
        sourceSets["main"].java.srcDir("src/community/java")
    }
    sourceSets["main"].assets.setSrcDirs(listOf(webGpuAssets))

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        aidl = true
        buildConfig = true
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")

    // UniFFI Kotlin (JNA) runtime
    implementation("net.java.dev.jna:jna:5.15.0@aar")

    // WebViewAssetLoader & WebMessagePort for local 3D viewport
    implementation("androidx.webkit:webkit:1.12.1")

    // Custom Tabs for optional user-configured OAuth 2.1 PKCE
    implementation("androidx.browser:browser:1.8.0")

    // HTTP client (guarded by ObservableOfflineNetworkGuard -> 0 outbound calls in offline mode)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // Coroutines
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    debugImplementation("androidx.compose.ui:ui-tooling")

    // Pure JVM unit tests
    testImplementation("net.java.dev.jna:jna:5.15.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
}

val verifyMobileNativeLib = tasks.register("verifyMobileNativeLib") {
    val jniLibsDir = layout.projectDirectory.dir("src/main/jniLibs").asFile
    doLast {
        val candidates = listOf(
            jniLibsDir.resolve("arm64-v8a/libcyclekit_mobile.so"),
            jniLibsDir.resolve("x86_64/libcyclekit_mobile.so"),
        )
        if (candidates.none { it.isFile && it.length() > 0L }) {
            throw GradleException(
                "Missing native library libcyclekit_mobile.so under ${jniLibsDir.absolutePath}. " +
                    "Run `node scripts/build-mobile-native.mjs --locked` before building Android APK."
            )
        }
    }
}

val syncOpenPacksAssets = tasks.register("syncOpenPacksAssets") {
    outputs.upToDateWhen { false }
    val repoRoot = rootProject.file("../..")
    val prepareScript = repoRoot.resolve("scripts/prepare_demo_packs.py")
    val defaultDemoRoot = repoRoot.resolve("content/demo")
    val noticesSource = repoRoot.resolve("THIRD_PARTY_NOTICES.generated.txt")
    val stagedOut = openPacksStagedDir.get().asFile
    val configuredRoot = demoPacksRootOverride
    val pythonOverride = providers.gradleProperty("cycleStopPython312").orNull?.trim()

    doLast {
        delete(stagedOut)
        stagedOut.mkdirs()

        if (!isDemoPackMode) {
            val officialPacksSrc = overlay?.resolve("packs/official")
                ?: throw GradleException("Official mode requires verified overlay/packs/official directory")
            val officialIndex = officialPacksSrc.resolve("index.json")
            val officialTrusted = officialPacksSrc.resolve("trusted-digests.json")
            if (!officialIndex.isFile || !officialTrusted.isFile) {
                throw GradleException("Missing official packs index.json or trusted-digests.json under ${officialPacksSrc.absolutePath}")
            }
            project.copy {
                from(officialPacksSrc)
                into(stagedOut)
            }
            if (noticesSource.exists() && noticesSource.isFile) {
                noticesSource.copyTo(stagedOut.resolve("THIRD_PARTY_NOTICES.generated.txt"), overwrite = true)
            }
            val indexText = stagedOut.resolve("index.json").readText(Charsets.UTF_8)
            if (!indexText.contains("official.skin.daylight-studio") || !indexText.contains("official.hud.sport-precision")) {
                throw GradleException("Staged official open-packs index.json missing required Build 904 default packs")
            }
            logger.lifecycle(
                "[syncOpenPacksAssets] mode=official staged=${stagedOut.absolutePath} indexExists=true trustedDigestsExists=true"
            )
            return@doLast
        }
        val effectiveRoot = if (configuredRoot != null) File(configuredRoot) else defaultDemoRoot
        val pythonExe = listOfNotNull(
            pythonOverride?.takeIf { it.isNotEmpty() },
            File(System.getProperty("user.home"), ".local/bin/python3.12").takeIf { it.exists() }?.absolutePath,
            File("/opt/homebrew/bin/python3.12").takeIf { it.exists() }?.absolutePath,
            File("/usr/local/bin/python3.12").takeIf { it.exists() }?.absolutePath,
            "python3.12",
            "python3"
        ).first()

        val result = project.exec {
            workingDir = repoRoot
            commandLine(
                pythonExe,
                prepareScript.absolutePath,
                "--out",
                stagedOut.absolutePath,
                "--root",
                effectiveRoot.absolutePath
            )
        }
        if (result.exitValue != 0) {
            throw GradleException("prepare_demo_packs.py failed with exit code ${result.exitValue}")
        }

        val targetNotices = stagedOut.resolve("THIRD_PARTY_NOTICES.generated.txt")
        if (noticesSource.exists() && noticesSource.isFile) {
            val rootNoticesText = noticesSource.readText(Charsets.UTF_8)
            val stagedText = if (targetNotices.exists()) targetNotices.readText(Charsets.UTF_8) else ""
            val rootLeadAnchor = rootNoticesText.lineSequence().firstOrNull { it.isNotBlank() }?.trim().orEmpty()
            val alreadyHasRootNotices = rootNoticesText.isNotEmpty() &&
                stagedText.length >= rootNoticesText.length &&
                (rootLeadAnchor.isEmpty() || stagedText.contains(rootLeadAnchor))
            if (!alreadyHasRootNotices) {
                val combined = if (stagedText.isBlank()) {
                    rootNoticesText
                } else {
                    buildString {
                        append(rootNoticesText.trimEnd())
                        append("\n\n================================================================================\n")
                        append("OPEN ASSET PACKS ATTRIBUTION APPENDIX\n")
                        append("================================================================================\n\n")
                        append(stagedText.trimStart())
                    }
                }
                targetNotices.writeText(combined, Charsets.UTF_8)
            }
        }
        logger.lifecycle(
            "[syncOpenPacksAssets] mode=$packMode staged=${stagedOut.absolutePath} indexExists=${stagedOut.resolve("index.json").exists()}"
        )
    }
}

val syncRuntimeConfigAsset = tasks.register<Sync>("syncRuntimeConfigAsset") {
    outputs.upToDateWhen { false }
    from(rootProject.file("../../config")) {
        include("cyclekit-runtime.json")
    }
    into(runtimeConfigStagedDir)
}

val buildAndroidWebGpu = tasks.register<Exec>("buildAndroidWebGpu") {
    outputs.upToDateWhen { false }
    workingDir(rootProject.file("../desktop"))
    environment("CYCLESTOP_PACK_MODE", packMode)
    if (demoPacksRootOverride != null) {
        environment("CYCLESTOP_DEMO_PACKS_ROOT", File(demoPacksRootOverride).absolutePath)
    }
    doFirst {
        delete(webGpuDist.get().asFile)
    }
    commandLine(
        "npm", "run", "build:mobile-3d", "--", "--mode",
        if (androidWebGpu) "android-webgpu" else "mobile-webgl",
        "--outDir", webGpuDist.get().asFile.absolutePath
    )
}

val syncMobile3dAssets = tasks.register<Sync>("syncMobile3dAssets") {
    outputs.upToDateWhen { false }
    dependsOn(buildAndroidWebGpu)
    dependsOn(syncOpenPacksAssets)
    if (overlay != null) {
        val desktop = overlay.resolve("files/apps/desktop")
        from(desktop.resolve("src/renderer/src/activity/assets")) {
            include("CC0-POLYHAVEN-LICENSE.txt", "kenney-nature/LICENSE.txt")
            into("licenses")
        }
        from(desktop.resolve("resources")) {
            include("worlds/*.json", "segments/*.json", "workouts/*.json")
            exclude("segments/csp-synth-*.json")
            into("cyclekit-catalog")
        }
        from(desktop.resolve("src/renderer/src/assets/design-v2")) {
            include("home-*.jpg", "art-*.jpg", "badges/*@card.webp", "badges/*@medal.webp")
            into("design-v2")
        }
        doLast {
            val catalog = destinationDir.resolve("cyclekit-catalog")
            fun names(dir: String) = catalog.resolve(dir).listFiles()!!.map { it.name }.sorted()
            check(names("worlds").size == 11 && names("segments").size == 21)
            check(destinationDir.resolve("design-v2/badges").listFiles()!!.size >= 20)
            check(destinationDir.resolve("cyclekit-3d/index.html").isFile)
            check(destinationDir.resolve("open-packs/index.json").isFile)
            check(destinationDir.resolve("open-packs/trusted-digests.json").isFile)
            catalog.resolve("manifest.json").writeText(JsonOutput.toJson(mapOf(
                "version" to 1, "worlds" to names("worlds"), "segments" to names("segments"),
                "workouts" to names("workouts")
            )))
        }
    }
    doFirst {
        delete(webGpuAssets.get().asFile)
    }
    from(openPacksStagedDir) {
        into("open-packs")
    }
    from(rootProject.file("../..")) {
        include("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.generated.txt")
        into("licenses")
    }
    from(rootProject.file("../../config")) {
        include("cyclekit-runtime.json")
    }
    from(webGpuDist) {
        into("cyclekit-3d")
    }
    into(webGpuAssets)
}

val verifyDemoMergedAssetsIsolation = tasks.register("verifyDemoMergedAssetsIsolation") {
    outputs.upToDateWhen { false }
    val generatedAssetsDir = webGpuAssets.get().asFile
    val debugMergedAssetsDir = layout.buildDirectory.dir("intermediates/assets/debug/mergeDebugAssets").get().asFile
    val releaseMergedAssetsDir = layout.buildDirectory.dir("intermediates/assets/release/mergeReleaseAssets").get().asFile
    val repoRoot = rootProject.file("../..")

    doLast {
        fun sha256Hex(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    md.update(buf, 0, read)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }

        val checkRoots = mutableListOf("generatedAssets" to generatedAssetsDir)
        if (debugMergedAssetsDir.exists()) checkRoots.add("mergeDebugAssets" to debugMergedAssetsDir)
        if (releaseMergedAssetsDir.exists()) checkRoots.add("mergeReleaseAssets" to releaseMergedAssetsDir)

        val violations = mutableListOf<String>()
        for ((label, root) in checkRoots) {
            if (!root.resolve("open-packs/index.json").isFile) {
                violations.add("$label missing open-packs/index.json")
            } else {
                val idxText = root.resolve("open-packs/index.json").readText(Charsets.UTF_8)
                if (idxText.contains("official.skin.") || idxText.contains("official.hud.")) {
                    violations.add("$label/open-packs/index.json leaks official packs in demo mode")
                }
            }
            if (root.resolve("open-packs/trusted-digests.json").exists()) {
                violations.add("$label leaks official trusted-digests.json in demo mode")
            }
            if (!root.resolve("cyclekit-runtime.json").isFile) {
                violations.add("$label missing cyclekit-runtime.json")
            }
            for (licName in listOf("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.generated.txt")) {
                val srcFile = repoRoot.resolve(licName)
                val dstFile = root.resolve("licenses/$licName")
                if (!srcFile.isFile || !dstFile.isFile || sha256Hex(srcFile) != sha256Hex(dstFile)) {
                    violations.add("$label/licenses/$licName missing or SHA-256 mismatch against repo root $licName")
                }
            }
            root.walkTopDown().filter { it.isFile }.forEach { file ->
                val ext = file.extension.lowercase()
                if (ext in setOf("ttf", "otf", "woff", "woff2")) {
                    violations.add("$label contains forbidden bundled font: ${file.relativeTo(root)}")
                }
            }
        }
        val resDir = layout.projectDirectory.dir("src/main/res").asFile
        if (resDir.exists()) {
            resDir.walkTopDown().filter { it.isFile }.forEach { file ->
                val ext = file.extension.lowercase()
                if (ext in setOf("ttf", "otf", "woff", "woff2")) {
                    violations.add("src/main/res contains forbidden bundled font: ${file.relativeTo(resDir)}")
                }
            }
        }
        if (violations.isNotEmpty()) {
            throw GradleException("Public Android asset isolation check FAILED:\n" + violations.joinToString("\n"))
        }
        logger.lifecycle("[verifyDemoMergedAssetsIsolation] PASS — verified open-packs, cyclekit-runtime.json, byte-for-byte LICENSE/NOTICE/THIRD_PARTY_NOTICES, and 0 bundled fonts")
    }
}

tasks.named("preBuild") {
    dependsOn(syncOpenPacksAssets, verifyMobileNativeLib)
}
tasks.matching { it.name.startsWith("generate") && it.name.endsWith("Assets") }.configureEach {
    dependsOn(syncMobile3dAssets)
}
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("Assets") }.configureEach {
    dependsOn(syncMobile3dAssets)
    if (isDemoPackMode) finalizedBy(verifyDemoMergedAssetsIsolation)
}
tasks.matching { it.name == "testDebugUnitTest" }.configureEach {
    dependsOn(syncOpenPacksAssets, syncRuntimeConfigAsset)
    if (this is Test) {
        systemProperty("cyclestop.openPacks.stagedDir", openPacksStagedDir.get().asFile.absolutePath)
        systemProperty("cyclestop.runtimeConfig.stagedDir", runtimeConfigStagedDir.get().asFile.absolutePath)
        systemProperty("cyclestop.packMode", packMode)
    }
    if (!isDemoPackMode && this is Test) {
        dependsOn(syncMobile3dAssets)
        systemProperty("distribution.assets", webGpuAssets.get().asFile.absolutePath)
    }
    val hostNativeDir = providers.gradleProperty("cycleStopHostNativeLibDir").orNull?.trim()?.takeIf { it.isNotEmpty() }
    if (hostNativeDir != null && this is Test) {
        systemProperty("jna.library.path", hostNativeDir)
        systemProperty("cyclestop.host.native.lib.dir", hostNativeDir)
    }
}
