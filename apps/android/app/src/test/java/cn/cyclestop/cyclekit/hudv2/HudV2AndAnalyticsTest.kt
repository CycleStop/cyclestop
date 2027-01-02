package cn.cyclestop.cyclekit.hudv2

import cn.cyclestop.cyclekit.packs.LoadedPack
import cn.cyclestop.cyclekit.packs.OpenPackValidator
import cn.cyclestop.cyclekit.packs.PackSource
import cn.cyclestop.cyclekit.packs.PackTelemetryAnalytics
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream

class HudV2AndAnalyticsTest {

    private fun makeMinimalWebP(width: Int, height: Int): ByteArray {
        val wM1 = width - 1
        val hM1 = height - 1
        val vp8xPayload = byteArrayOf(
            0, 0, 0, 0,
            (wM1 and 0xFF).toByte(), ((wM1 ushr 8) and 0xFF).toByte(), ((wM1 ushr 16) and 0xFF).toByte(),
            (hM1 and 0xFF).toByte(), ((hM1 ushr 8) and 0xFF).toByte(), ((hM1 ushr 16) and 0xFF).toByte(),
        )
        val body = ByteArrayOutputStream().apply {
            write("WEBP".toByteArray(Charsets.US_ASCII))
            write("VP8X".toByteArray(Charsets.US_ASCII))
            write(byteArrayOf(vp8xPayload.size.toByte(), 0, 0, 0))
            write(vp8xPayload)
        }.toByteArray()
        return ByteArrayOutputStream().apply {
            write("RIFF".toByteArray(Charsets.US_ASCII))
            val len = body.size
            write(
                byteArrayOf(
                    (len and 0xFF).toByte(),
                    ((len ushr 8) and 0xFF).toByte(),
                    ((len ushr 16) and 0xFF).toByte(),
                    ((len ushr 24) and 0xFF).toByte(),
                )
            )
            write(body)
        }.toByteArray()
    }

    @Test
    fun colorScalesAndInclinometerAndStaleExtinguishingMatchSpec() {
        assertEquals("Z1", HudV2ColorScales.powerZone(100.0, 260.0).code)
        assertEquals("Z4", HudV2ColorScales.powerZone(255.0, 260.0).code)
        assertEquals("Z7", HudV2ColorScales.powerZone(450.0, 260.0).code)

        assertEquals("HR0", HudV2ColorScales.hrZone(98.0, 190.0).code)
        assertEquals("HR4", HudV2ColorScales.hrZone(168.0, 190.0).code)
        assertEquals("HR5", HudV2ColorScales.hrZone(185.0, 190.0).code)

        assertEquals(0xFF38BDF8L, HudV2ColorScales.climbProColorArgb(-2.0))
        assertEquals(0xFFF97316L, HudV2ColorScales.climbProColorArgb(6.4))
        assertEquals(0xFFC026D3L, HudV2ColorScales.climbProColorArgb(14.0))

        assertEquals(3.55, HudV2ColorScales.inclinometerAngleDeg(6.2), 0.05)
        assertEquals(20.0, HudV2ColorScales.inclinometerAngleDeg(60.0), 0.001)
        assertEquals(-20.0, HudV2ColorScales.inclinometerAngleDeg(-60.0), 0.001)

        val liveSpeed = HudV2MetricReading("speedKmh", 27.5, "27.5", "km/h", HudV2FieldStatus.LIVE)
        val staleSpeed = HudV2MetricReading("speedKmh", null, "—", "km/h", HudV2FieldStatus.STALE)
        val discSpeed = HudV2MetricReading("speedKmh", null, "—", "km/h", HudV2FieldStatus.DISCONNECTED)
        assertEquals(8, HudV2ColorScales.litDiagonalSegments(liveSpeed, 55.0, 16))
        assertEquals(0, HudV2ColorScales.litDiagonalSegments(staleSpeed, 55.0, 16))
        assertEquals(0, HudV2ColorScales.litDiagonalSegments(discSpeed, 55.0, 16))

        val liveHr = HudV2MetricReading("heartRateBpm", 162.0, "162", "bpm", HudV2FieldStatus.LIVE)
        val discHr = HudV2MetricReading("heartRateBpm", null, "—", "bpm", HudV2FieldStatus.DISCONNECTED)
        assertEquals(4, HudV2ColorScales.normalizedSparklinePoints(liveHr, listOf(140.0, 150.0, 158.0, 162.0), 16).size)
        assertTrue(HudV2ColorScales.normalizedSparklinePoints(discHr, listOf(140.0, 150.0, 162.0), 16).isEmpty())
    }

    @Test
    fun skinV2ValidatorAndResolverHandleHeroArtworkAndRejectInvalidInputs() {
        val heroBytes = makeMinimalWebP(1440, 810)
        val heroSha = OpenPackValidator.sha256Hex(heroBytes)
        val skinObj = JSONObject(
            """
            {
              "schemaVersion": "0.2.0",
              "heroArtworkRef": "assets/hero.webp",
              "scrimStops": {
                "angleDeg": 94,
                "stops": [
                  { "position": 0.0, "color": "rgba(246, 245, 240, 0.92)" },
                  { "position": 0.5, "color": "rgba(246, 245, 240, 0.25)" },
                  { "position": 0.8, "color": "rgba(246, 245, 240, 0)" }
                ]
              },
              "modes": {
                "light": {
                  "window.background": "#F6F5F0",
                  "surface.primary": "#FFFFFF",
                  "text.primary": "#12151B",
                  "text.secondary": "#4E5664",
                  "accent.primary": "#D43326",
                  "border.subtle": "#DFDBD0"
                }
              },
              "typography": { "systemFontRole": "system-sans", "bodyFontSizePx": 15, "headingFontSizePx": 22, "captionFontSizePx": 12, "supportsTextScale": true },
              "metrics": { "radiusSmPx": 6, "radiusMdPx": 12, "radiusLgPx": 16, "spacingUnitPx": 8 },
              "touchTargets": { "desktopMinPx": 36, "ipadosMinPt": 44, "androidMinDp": 48, "pauseEndSpacingDp": 14 },
              "protectedSurfaces": {
                "respectEmergencyUnloadZone": true,
                "respectLegalAndConsentZones": true,
                "respectBrandAndSystemAlerts": true,
                "respectRidingHudIsolation": true
              }
            }
            """.trimIndent()
        )
        val skinBytes = skinObj.toString().toByteArray(Charsets.UTF_8)
        val manifestObj = JSONObject(
            """
            {
              "schemaVersion": "0.2.0",
              "type": "skin",
              "id": "cn.cyclestop.test.skin-v2",
              "version": "0.2.0",
              "engineApi": ">=1.0.0 <2.0.0",
              "name": { "zh-CN": "测试 v0.2 皮肤", "en": "Test v0.2 Skin" },
              "entry": "skin.json",
              "capabilities": ["skin.tokens.v1", "skin.artwork.v2"],
              "license": "Apache-2.0",
              "author": { "name": "CycleStop Contributors" },
              "contributors": [],
              "files": [
                { "path": "assets/hero.webp", "mediaType": "image/webp", "bytes": ${heroBytes.size}, "sha256": "$heroSha", "rights": "r1" },
                { "path": "skin.json", "mediaType": "application/json", "bytes": ${skinBytes.size}, "sha256": "${OpenPackValidator.sha256Hex(skinBytes)}", "rights": "r1" }
              ],
              "rights": [
                { "id": "r1", "source": "original", "holder": "CycleStop Contributors", "license": "Apache-2.0", "redistributionScope": "community-distribution" }
              ]
            }
            """.trimIndent()
        )
        val manifestRes = OpenPackValidator.validateManifestJson(manifestObj)
        assertTrue(manifestRes is OpenPackValidator.ValidationOutcome.Valid)
        val manifest = (manifestRes as OpenPackValidator.ValidationOutcome.Valid).value

        val validSkin = OpenPackValidator.validateSkinEntry(skinObj, manifest = manifest, heroArtworkBytes = heroBytes)
        assertTrue(validSkin is OpenPackValidator.ValidationOutcome.Valid)
        val loaded = LoadedPack(
            source = PackSource.LOCAL,
            relativePath = "skin/test-v2",
            digest = "sha256:${"a".repeat(64)}",
            manifest = manifest,
            entry = (validSkin as OpenPackValidator.ValidationOutcome.Valid).value,
            assetBasePath = "/sandbox/skin-v2",
            isLocalFilesystem = true,
        )
        val resolved = SkinV2PresentationResolver.resolve(loaded)
        assertEquals("assets/hero.webp", resolved.heroArtworkRelativeRef)
        assertEquals("/sandbox/skin-v2/assets/hero.webp", resolved.heroArtworkAssetPath)
        assertEquals(94f, resolved.scrimAngleDeg)
        assertEquals(3, resolved.scrimStops.size)

        // Reject oversized 2560x1440 hero image
        val oversizedBytes = makeMinimalWebP(2560, 1440)
        val oversizedRes = OpenPackValidator.validateSkinEntry(skinObj, manifest = manifest, heroArtworkBytes = oversizedBytes)
        assertTrue(oversizedRes is OpenPackValidator.ValidationOutcome.Invalid)
        assertEquals("SKIN_HERO_ARTWORK_EDGE_EXCEEDED", (oversizedRes as OpenPackValidator.ValidationOutcome.Invalid).code)

        // Reject external URL
        val urlSkin = JSONObject(skinObj.toString()).put("heroArtworkRef", "https://evil.invalid/a.webp")
        val urlRes = OpenPackValidator.validateSkinEntry(urlSkin, manifest = manifest)
        assertTrue(urlRes is OpenPackValidator.ValidationOutcome.Invalid)
    }

    @Test
    fun hudV2ValidatorAcceptsPrimitivesAndRejectsInvalid() {
        val hudObj = JSONObject(
            """
            {
              "schemaVersion": "0.2.0",
              "layout": { "name": "v2-grid", "columns": 12, "rows": 8 },
              "telemetryContract": {
                "readOnly": true,
                "requiredFields": ["elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01"],
                "optionalFields": ["speedKmh"],
                "staleValuePolicy": "show-missing-placeholder",
                "zeroValueDisplay": "show-zero"
              },
              "typography": { "tabularNums": true, "textColor": "#F8FAFC", "accentColor": "#FFE39A", "trackColor": "#94A3B8" },
              "scrim": { "enabled": true, "color": "#0A0E14", "opacity": 0.78, "blurPx": 0 },
              "effects": { "blurPx": 0, "backdropFilter": "none", "shadowBlurPx": 0, "offscreenFilter": "none" },
              "performance": { "refreshHz": 10, "estimatedMainThreadP95Ms": 0.6 },
              "viewportCoordination": {
                "inputPassthrough": true,
                "respectsTopRightToolbar": true,
                "settingsDrawerMode": "A2+A1",
                "respectsFpsCapsule": true,
                "fpsCapsuleBlurPx": 0,
                "safetyTopLayer": { "reserved": true, "allowHide": false, "allowRebind": false, "allowOverlap": false }
              },
              "widgets": [
                { "id": "elapsed", "kind": "display-number", "bind": "elapsedSec", "fallbackKind": "number", "slot": "upper", "grid": { "col": 0, "row": 0, "colSpan": 3, "rowSpan": 1 }, "face": "upright", "size": "M" },
                { "id": "arc", "kind": "arc-gauge", "bind": "powerW", "fallbackKind": "ring", "slot": "right", "grid": { "col": 8, "row": 0, "colSpan": 4, "rowSpan": 4 }, "sweepDeg": 224, "tickCount": 28 },
                { "id": "diag", "kind": "diagonal-bar", "bind": "speedKmh", "fallbackKind": "bar", "slot": "lower", "grid": { "col": 0, "row": 5, "colSpan": 6, "rowSpan": 2 }, "skewDeg": -18, "segments": 16, "scaleMax": 55 },
                { "id": "inc", "kind": "inclinometer", "bind": "gradePct", "fallbackKind": "number", "slot": "left", "grid": { "col": 0, "row": 1, "colSpan": 3, "rowSpan": 2 }, "minGrade": -12, "maxGrade": 16, "colorScale": "climbpro6" },
                { "id": "spk", "kind": "sparkline", "bind": "heartRateBpm", "fallbackKind": "bar", "slot": "left", "grid": { "col": 0, "row": 3, "colSpan": 5, "rowSpan": 2 }, "samples": 24, "windowSec": 60, "strokeWidthPx": 2.0, "fillAlpha": 0.22 }
              ]
            }
            """.trimIndent()
        )
        val okRes = OpenPackValidator.validateHudEntry(hudObj, manifestSchemaVersion = "0.2.0")
        assertTrue(okRes is OpenPackValidator.ValidationOutcome.Valid)
        assertEquals(5, (okRes as OpenPackValidator.ValidationOutcome.Valid).value.widgets.size)

        // Bad sweepDeg = 200 rejected
        val badSweepObj = JSONObject(hudObj.toString())
        (badSweepObj.getJSONArray("widgets").getJSONObject(1)).put("sweepDeg", 200)
        val badSweepRes = OpenPackValidator.validateHudEntry(badSweepObj, manifestSchemaVersion = "0.2.0")
        assertTrue(badSweepRes is OpenPackValidator.ValidationOutcome.Invalid)
        assertEquals("HUD_V2_ARC_SWEEP_INVALID", (badSweepRes as OpenPackValidator.ValidationOutcome.Invalid).code)

        // Missing fallbackKind rejected
        val noFbObj = JSONObject(hudObj.toString())
        (noFbObj.getJSONArray("widgets").getJSONObject(2)).remove("fallbackKind")
        val noFbRes = OpenPackValidator.validateHudEntry(noFbObj, manifestSchemaVersion = "0.2.0")
        assertTrue(noFbRes is OpenPackValidator.ValidationOutcome.Invalid)
        assertEquals("HUD_V2_FALLBACK_INVALID", (noFbRes as OpenPackValidator.ValidationOutcome.Invalid).code)
    }

    @Test
    fun zeroPiiAnalyticsWhitelistNormalizesOfficialAndCustomIds() {
        val officialSkins = listOf(
            "official.skin.daylight-studio",
            "official.skin.daylight-sprint",
            "official.skin.obsidian-dusk",
            "official.skin.night-pavilion",
            "official.skin.fresh-terrace",
            "official.skin.fresh-road",
        )
        for (id in officialSkins) {
            assertEquals(id, PackTelemetryAnalytics.normalizeUiSkinId(id, PackSource.OFFICIAL))
            assertEquals("community_custom", PackTelemetryAnalytics.normalizeUiSkinId(id, PackSource.LOCAL))
        }

        val officialHuds = listOf(
            "official.hud.sport-precision",
            "official.hud.sport-chrono",
            "official.hud.digits-stealth",
            "official.hud.digits-problock",
            "official.hud.action-wing",
            "official.hud.action-aero",
        )
        for (id in officialHuds) {
            assertEquals(id, PackTelemetryAnalytics.normalizeCockpitHudId(id, PackSource.OFFICIAL))
            assertEquals("community_custom", PackTelemetryAnalytics.normalizeCockpitHudId(id, PackSource.LOCAL))
        }

        assertEquals("cn.cyclestop.demo.skin.slate", PackTelemetryAnalytics.normalizeUiSkinId("cn.cyclestop.demo.skin.slate", PackSource.DEMO))
        assertEquals("cn.cyclestop.demo.hud.minimal", PackTelemetryAnalytics.normalizeCockpitHudId("cn.cyclestop.demo.hud.minimal", PackSource.DEMO))
        assertEquals("community_custom", PackTelemetryAnalytics.normalizeUiSkinId("/sdcard/Download/custom-skin.zip"))
        assertEquals("community_custom", PackTelemetryAnalytics.normalizeCockpitHudId("com.community.author-hud"))

        assertEquals("default", PackTelemetryAnalytics.normalizeUiSkinId(null))
        assertEquals("default", PackTelemetryAnalytics.normalizeCockpitHudId("  "))

        val payload = PackTelemetryAnalytics.buildPayload(
            skinId = "official.skin.night-pavilion",
            skinSource = PackSource.OFFICIAL,
            hudId = "com.thirdparty.my-hud",
            hudSource = PackSource.LOCAL,
        )
        val json = payload.toJson()
        assertNotNull(json)
        assertEquals("official.skin.night-pavilion", json.getString("ui_skin_id"))
        assertEquals("community_custom", json.getString("cockpit_hud_id"))
    }

    @Test
    fun fitUploadMultipartCarriesWhitelistedUiSkinIdAndCockpitHudId() {
        val tmpFit = kotlin.io.path.createTempFile("123e4567-e89b-12d3-a456-426614174000", ".fit").toFile()
        tmpFit.deleteOnExit()
        tmpFit.writeBytes(byteArrayOf(0x0E, 0x10, 0x43, 0x08, 0x00, 0x00, 0x00, 0x00, 0x2E, 0x46, 0x49, 0x54))

        val officialBody = cn.cyclestop.cyclekit.catalog.OkHttpFitUploadTransport.buildMultipartBody(
            fitFile = tmpFit,
            clientActivityId = "123e4567-e89b-12d3-a456-426614174000",
            sanitizedTitle = "Longjing Climb",
            packSelection = PackTelemetryAnalytics.buildPayload(
                skinId = "official.skin.daylight-studio",
                skinSource = PackSource.OFFICIAL,
                hudId = "official.hud.sport-precision",
                hudSource = PackSource.OFFICIAL,
            ),
        )
        val buf = okio.Buffer()
        officialBody.writeTo(buf)
        val wire = buf.readUtf8()
        assertTrue(wire.contains("name=\"ui_skin_id\""))
        assertTrue(wire.contains("official.skin.daylight-studio"))
        assertTrue(wire.contains("name=\"cockpit_hud_id\""))
        assertTrue(wire.contains("official.hud.sport-precision"))

        // Local/custom skin & HUD normalize strictly to community_custom with zero PII
        val customBody = cn.cyclestop.cyclekit.catalog.OkHttpFitUploadTransport.buildMultipartBody(
            fitFile = tmpFit,
            clientActivityId = null,
            sanitizedTitle = null,
            packSelection = PackTelemetryAnalytics.SelectionPayload(
                uiSkinId = "/sdcard/Download/alice-custom-skin",
                cockpitHudId = "com.thirdparty.custom-hud",
            ),
        )
        val buf2 = okio.Buffer()
        customBody.writeTo(buf2)
        val wire2 = buf2.readUtf8()
        assertTrue(wire2.contains("community_custom"))
        assertTrue(!wire2.contains("alice-custom-skin"))
    }

    @Test
    fun cockpitHudGridProjectionStripsDescriptiveLabelsAndDeduplicatesFields() {
        val hudObj = JSONObject(
            """
            {
              "schemaVersion": "0.2.0",
              "layout": { "name": "sport-precision", "columns": 12, "rows": 8 },
              "telemetryContract": {
                "readOnly": true,
                "requiredFields": ["elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01"],
                "optionalFields": ["speedKmh"],
                "staleValuePolicy": "show-missing-placeholder",
                "zeroValueDisplay": "show-zero"
              },
              "typography": { "tabularNums": true, "textColor": "#F3F2ED", "accentColor": "#FFE39A", "trackColor": "#98A4B8" },
              "scrim": { "enabled": true, "color": "#0A0E14", "opacity": 0.78, "blurPx": 0 },
              "effects": { "blurPx": 0, "backdropFilter": "none", "shadowBlurPx": 0, "offscreenFilter": "none" },
              "performance": { "refreshHz": 10, "estimatedMainThreadP95Ms": 0.5 },
              "viewportCoordination": {
                "inputPassthrough": true,
                "respectsTopRightToolbar": true,
                "settingsDrawerMode": "A2+A1",
                "respectsFpsCapsule": true,
                "fpsCapsuleBlurPx": 0,
                "safetyTopLayer": { "reserved": true, "allowHide": false, "allowRebind": false, "allowOverlap": false }
              },
              "widgets": [
                { "id": "top-elapsed", "kind": "number", "bind": "elapsedSec", "slot": "upper", "grid": { "col": 0, "row": 0, "colSpan": 3, "rowSpan": 1 } },
                { "id": "top-label", "kind": "label", "text": "赛段 / 课程统一顶栏", "hostTruncate": true, "emptyFallback": "--", "slot": "upper", "grid": { "col": 3, "row": 0, "colSpan": 6, "rowSpan": 1 } },
                { "id": "top-prog", "kind": "bar", "bind": "progress01", "slot": "track", "grid": { "col": 3, "row": 1, "colSpan": 6, "rowSpan": 1 } },
                { "id": "power-arc", "kind": "arc-gauge", "bind": "powerW", "fallbackKind": "ring", "slot": "primary", "grid": { "col": 9, "row": 1, "colSpan": 3, "rowSpan": 2 }, "sweepDeg": 270, "tickCount": 17 },
                { "id": "power-dup", "kind": "display-number", "bind": "powerW", "fallbackKind": "number", "slot": "primary", "grid": { "col": 9, "row": 3, "colSpan": 3, "rowSpan": 1 }, "face": "upright", "size": "L" },
                { "id": "cad-arc", "kind": "arc-gauge", "bind": "cadenceRpm", "fallbackKind": "ring", "slot": "secondary", "grid": { "col": 9, "row": 4, "colSpan": 2, "rowSpan": 1 }, "sweepDeg": 270, "tickCount": 15 },
                { "id": "hr-val", "kind": "number", "bind": "heartRateBpm", "slot": "left", "grid": { "col": 11, "row": 4, "colSpan": 1, "rowSpan": 1 } },
                { "id": "spd-val", "kind": "number", "bind": "speedKmh", "slot": "right", "grid": { "col": 9, "row": 5, "colSpan": 2, "rowSpan": 1 } },
                { "id": "grd-val", "kind": "number", "bind": "gradePct", "slot": "lower", "grid": { "col": 11, "row": 5, "colSpan": 1, "rowSpan": 1 } }
              ]
            }
            """.trimIndent()
        )
        val res = OpenPackValidator.validateHudEntry(hudObj, manifestSchemaVersion = "0.2.0")
        assertTrue(res is OpenPackValidator.ValidationOutcome.Valid)
        val entry = (res as OpenPackValidator.ValidationOutcome.Valid).value
        val flat = CockpitHudGridProjection.resolveRows(entry).flatMap { it.widgets }
        assertTrue(flat.none { it.kind == "label" })
        assertTrue(flat.none { it.id == "top-elapsed" || it.id == "top-prog" })
        assertEquals(1, flat.count { it.bind == "powerW" })
        assertEquals("arc-gauge", flat.first { it.bind == "powerW" }.kind)
        assertEquals(5, flat.size)
    }

    @Test
    fun pureDeclarativeHudCompositionModeResolvesAllSixArchetypesAndFallback() {
        fun makeHud(schemaVersion: String = "0.2.0", widgetsJson: String): cn.cyclestop.cyclekit.packs.HudPackEntry {
            val obj = JSONObject(
                """
                {
                  "schemaVersion": "$schemaVersion",
                  "layout": { "name": "test-hud", "columns": 12, "rows": 8 },
                  "telemetryContract": {
                    "readOnly": true,
                    "requiredFields": ["elapsedSec", "powerW", "heartRateBpm", "cadenceRpm", "gradePct", "progress01"],
                    "optionalFields": ["speedKmh"],
                    "staleValuePolicy": "show-missing-placeholder",
                    "zeroValueDisplay": "show-zero"
                  },
                  "typography": { "tabularNums": true, "textColor": "#F3F2ED", "accentColor": "#FFE39A", "trackColor": "#98A4B8" },
                  "scrim": { "enabled": true, "color": "#0A0E14", "opacity": 0.78, "blurPx": 0 },
                  "effects": { "blurPx": 0, "backdropFilter": "none", "shadowBlurPx": 0, "offscreenFilter": "none" },
                  "performance": { "refreshHz": 10, "estimatedMainThreadP95Ms": 0.5 },
                  "viewportCoordination": {
                    "inputPassthrough": true,
                    "respectsTopRightToolbar": true,
                    "settingsDrawerMode": "A2+A1",
                    "respectsFpsCapsule": true,
                    "fpsCapsuleBlurPx": 0,
                    "safetyTopLayer": { "reserved": true, "allowHide": false, "allowRebind": false, "allowOverlap": false }
                  },
                  "widgets": $widgetsJson
                }
                """.trimIndent(),
            )
            val res = OpenPackValidator.validateHudEntry(obj, manifestSchemaVersion = schemaVersion)
            assertTrue("Expected valid HUD entry: $res", res is OpenPackValidator.ValidationOutcome.Valid)
            return (res as OpenPackValidator.ValidationOutcome.Valid).value
        }

        val watchmaker = makeHud(
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"arc-gauge","bind":"powerW","fallbackKind":"ring","slot":"primary","grid":{"col":9,"row":1,"colSpan":3,"rowSpan":2},"sweepDeg":270,"tickCount":28,"tickStyle":"watchmaker-fine"},
                {"id":"c","kind":"arc-gauge","bind":"cadenceRpm","fallbackKind":"ring","slot":"secondary","grid":{"col":9,"row":3,"colSpan":3,"rowSpan":2},"sweepDeg":270,"tickCount":20}
            ]""",
        )
        assertEquals(HudV2CompositionMode.WATCHMAKER_DUAL_RING, HudV2CompositionMode.resolve(watchmaker))

        val chrono = makeHud(
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"arc-gauge","bind":"powerW","fallbackKind":"ring","slot":"primary","grid":{"col":9,"row":1,"colSpan":3,"rowSpan":2},"sweepDeg":270,"tickCount":40,"tickStyle":"zone-radial"},
                {"id":"c","kind":"arc-gauge","bind":"cadenceRpm","fallbackKind":"ring","slot":"secondary","grid":{"col":9,"row":3,"colSpan":3,"rowSpan":2},"sweepDeg":270,"tickCount":24}
            ]""",
        )
        assertEquals(HudV2CompositionMode.CHRONO_DUAL_RING, HudV2CompositionMode.resolve(chrono))

        val stealth = makeHud(
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"display-number","bind":"powerW","fallbackKind":"number","slot":"primary","grid":{"col":9,"row":1,"colSpan":3,"rowSpan":2},"face":"race","size":"L","powerCardStyle":"standard"}
            ]""",
        )
        assertEquals(HudV2CompositionMode.DIGITS_STEALTH, HudV2CompositionMode.resolve(stealth))

        val problock = makeHud(
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"display-number","bind":"powerW","fallbackKind":"number","slot":"primary","grid":{"col":9,"row":1,"colSpan":3,"rowSpan":2},"face":"race","size":"L","powerCardStyle":"zone-fill-block"}
            ]""",
        )
        assertEquals(HudV2CompositionMode.DIGITS_PROBLOCK, HudV2CompositionMode.resolve(problock))

        val wing = makeHud(
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"arc-gauge","bind":"powerW","fallbackKind":"ring","slot":"primary","grid":{"col":9,"row":1,"colSpan":3,"rowSpan":3},"sweepDeg":224,"tickCount":28,"needleStyle":"wing"},
                {"id":"g","kind":"inclinometer","bind":"gradePct","fallbackKind":"number","slot":"left","grid":{"col":0,"row":2,"colSpan":3,"rowSpan":1},"minGrade":-12,"maxGrade":16,"colorScale":"climbpro6","inclinometerStyle":"wing-ramp"}
            ]""",
        )
        assertEquals(HudV2CompositionMode.ACTION_WING, HudV2CompositionMode.resolve(wing))

        val aero = makeHud(
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"arc-gauge","bind":"powerW","fallbackKind":"ring","slot":"primary","grid":{"col":9,"row":1,"colSpan":3,"rowSpan":3},"sweepDeg":243,"tickCount":28,"needleStyle":"pointer"},
                {"id":"g","kind":"inclinometer","bind":"gradePct","fallbackKind":"number","slot":"left","grid":{"col":0,"row":4,"colSpan":3,"rowSpan":1},"minGrade":-12,"maxGrade":16,"colorScale":"climbpro6","inclinometerStyle":"aero-horizon"}
            ]""",
        )
        assertEquals(HudV2CompositionMode.ACTION_AERO, HudV2CompositionMode.resolve(aero))

        val v1 = makeHud(
            schemaVersion = "0.1.0",
            widgetsJson = """[
                {"id":"e","kind":"number","bind":"elapsedSec","slot":"upper","grid":{"col":0,"row":0,"colSpan":2,"rowSpan":1}},
                {"id":"p","kind":"number","bind":"powerW","slot":"primary","grid":{"col":0,"row":1,"colSpan":2,"rowSpan":1}}
            ]""",
        )
        assertEquals(HudV2CompositionMode.GENERIC_GRID, HudV2CompositionMode.resolve(v1))
    }

    @Test
    fun appThemeModeAndDualSlotSkinPolarityWorkWithBackwardCompatibility() {
        assertEquals(false, AppThemeMode.SYSTEM.resolveIsDark(false))
        assertEquals(true, AppThemeMode.SYSTEM.resolveIsDark(true))
        assertEquals(false, AppThemeMode.LIGHT.resolveIsDark(true))
        assertEquals(true, AppThemeMode.DARK.resolveIsDark(false))
        assertEquals(AppThemeMode.DARK, AppThemeMode.fromStorageValue(null, legacyDarkTheme = true))
        assertEquals(AppThemeMode.SYSTEM, AppThemeMode.fromStorageValue(null, legacyDarkTheme = null))

        fun makeSkin(id: String, scrimColor: String?): cn.cyclestop.cyclekit.packs.LoadedPack<cn.cyclestop.cyclekit.packs.SkinPackEntry> {
            val scrimBlock = if (scrimColor != null) {
                """
                "heroArtworkRef": "artwork/hero.webp",
                "scrimStops": {
                  "angleDeg": 94,
                  "stops": [
                    { "position": 0.0, "color": "$scrimColor" },
                    { "position": 0.8, "color": "rgba(0,0,0,0)" }
                  ]
                },
                """
            } else {
                ""
            }
            val entryObj = JSONObject(
                """
                {
                  "schemaVersion": "0.2.0",
                  $scrimBlock
                  "modes": {
                    "light": {
                      "window.background": "#F6F5F0",
                      "surface.primary": "#FFFFFF",
                      "text.primary": "#12151B",
                      "text.secondary": "#4E5664",
                      "accent.primary": "#D43326",
                      "border.subtle": "#DFDBD0"
                    },
                    "dark": {
                      "window.background": "#0B0F16",
                      "surface.primary": "#151C28",
                      "text.primary": "#F2F1EC",
                      "text.secondary": "#A6B2C6",
                      "accent.primary": "#CF3428",
                      "border.subtle": "#263245"
                    }
                  },
                  "typography": { "systemFontRole": "system-sans", "bodyFontSizePx": 14, "headingFontSizePx": 24, "captionFontSizePx": 12, "supportsTextScale": true },
                  "metrics": { "radiusSmPx": 8, "radiusMdPx": 12, "radiusLgPx": 18, "spacingUnitPx": 4 },
                  "touchTargets": { "desktopMinPx": 36, "ipadosMinPt": 44, "androidMinDp": 48, "pauseEndSpacingDp": 16 },
                  "protectedSurfaces": { "respectEmergencyUnloadZone": true, "respectLegalAndConsentZones": true, "respectBrandAndSystemAlerts": true, "respectRidingHudIsolation": true }
                }
                """.trimIndent(),
            )
            val valid = OpenPackValidator.validateSkinEntry(entryObj) as OpenPackValidator.ValidationOutcome.Valid
            val manifest = cn.cyclestop.cyclekit.packs.PackManifest(
                schemaVersion = "0.2.0",
                type = cn.cyclestop.cyclekit.packs.PackType.SKIN,
                id = id,
                version = "0.2.0",
                engineApi = ">=1.0.0 <2.0.0",
                name = cn.cyclestop.cyclekit.packs.LocalizedPackText(zhCn = id, en = id),
                description = null,
                entry = "skin.json",
                targetZone = "community",
                capabilities = listOf("skin.tokens.v1"),
                license = "Apache-2.0",
                author = cn.cyclestop.cyclekit.packs.PackAuthor(name = "Test"),
                contributors = emptyList(),
                homepage = null,
                repository = null,
                contributionNote = null,
                files = emptyList(),
                rights = emptyList(),
            )
            return cn.cyclestop.cyclekit.packs.LoadedPack(
                source = PackSource.DEMO,
                relativePath = "skin/$id",
                digest = "sha256:$id",
                manifest = manifest,
                entry = valid.value,
                assetBasePath = "open-packs/skin/$id",
                isLocalFilesystem = false,
            )
        }

        val lightOne = makeSkin("test.skin.light-one", "rgba(246, 245, 240, 0.92)")
        val lightTwo = makeSkin("test.skin.light-two", "rgba(239, 246, 237, 0.92)")
        val darkOne = makeSkin("test.skin.dark-one", "rgba(11, 15, 22, 0.92)")
        val dualOne = makeSkin("test.skin.dual-one", null)

        assertEquals(SkinPackPolarity.LIGHT, SkinPackPolarity.infer(lightOne))
        assertEquals(SkinPackPolarity.DARK, SkinPackPolarity.infer(darkOne))
        assertEquals(SkinPackPolarity.DUAL, SkinPackPolarity.infer(dualOne))

        val reg = cn.cyclestop.cyclekit.packs.ThemeRegistry(listOf(lightOne, lightTwo, darkOne))
        val lightRes = reg.resolveSkinSlot(persistedSlot = null, legacyPersisted = lightTwo.selectionKey, darkMode = false)
        val darkRes = reg.resolveSkinSlot(persistedSlot = null, legacyPersisted = lightTwo.selectionKey, darkMode = true)
        assertEquals("test.skin.light-two", lightRes.active?.manifest?.id)
        assertEquals("test.skin.dark-one", darkRes.active?.manifest?.id)
    }

    @Test
    fun loadingEscapePolicyHandlesNeverReady15sEscapeLateReadyAndNormalReady() {
        // 1. Initial 3D loading (never ready yet, full-width tablet): cover owns foreground cleanly
        val loading = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = false,
            requested2dFallback = false,
            downgradedByThermalOrCrash = false,
            viewport3dReady = false,
            settingsOpen = false,
        )
        assertTrue(loading.isLoadingCoverActive)
        assertEquals(false, loading.use2dHudFallback)
        assertEquals(false, loading.effectiveMinimalMode)

        // 2. User taps 15s "切换极简视图" escape -> immediately enters operable 2D minimal cockpit, lifts cover
        val escaped = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = true,
            requested2dFallback = true,
            downgradedByThermalOrCrash = false,
            viewport3dReady = false,
            settingsOpen = false,
        )
        assertEquals(false, escaped.isLoadingCoverActive)
        assertTrue(escaped.use2dHudFallback)
        assertTrue(escaped.effectiveMinimalMode)

        // 3. Late viewport3dReady arrives AFTER user escaped -> stays in 2D minimal, never snaps back or re-covers
        val lateReadyAfterEscape = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = true,
            requested2dFallback = true,
            downgradedByThermalOrCrash = false,
            viewport3dReady = true,
            settingsOpen = false,
        )
        assertEquals(false, lateReadyAfterEscape.isLoadingCoverActive)
        assertTrue(lateReadyAfterEscape.use2dHudFallback)
        assertTrue(lateReadyAfterEscape.effectiveMinimalMode)

        // 4. Normal 3D ready (without escape) -> cover lifts cleanly while remaining in 3D cockpit
        val normalReady = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = false,
            requested2dFallback = false,
            downgradedByThermalOrCrash = false,
            viewport3dReady = true,
            settingsOpen = false,
        )
        assertEquals(false, normalReady.isLoadingCoverActive)
        assertEquals(false, normalReady.use2dHudFallback)
        assertEquals(false, normalReady.effectiveMinimalMode)
    }

    @Test
    fun settingsDrawerNeverOverlapsTopRightHudAcrossSegmentCourseAndTabletSizes() {
        val sideInset = 12.0
        val modes = listOf(
            "WATCHMAKER_DUAL_RING",
            "CHRONO_DUAL_RING",
            "DIGITS_STEALTH",
            "DIGITS_PROBLOCK",
            "ACTION_WING",
            "ACTION_AERO",
        )
        val cases = listOf(
            Triple(1360.0, 860.0, true),   // Codex P1-2 exact segment counterexample
            Triple(1360.0, 1024.0, false), // Codex P1-2 exact course counterexample
            Triple(1080.0, 800.0, true),
            Triple(1080.0, 800.0, false),
            Triple(960.0, 720.0, false),
        )
        for ((vw, vh, isSeg) in cases) {
            for (mode in modes) {
                val hudW = cn.cyclestop.cyclekit.ui.theme.InRideSettingsDrawerLayoutMath.resolveTopRightHudMaxWidthDp(
                    compositionModeName = mode,
                    hasActiveHudPack = true,
                    fallbackGaugeWidthDp = 228.0,
                )
                val drawer = cn.cyclestop.cyclekit.ui.theme.InRideSettingsDrawerLayoutMath.resolve(
                    viewportWidthDp = vw,
                    viewportHeightDp = vh,
                    topToolbarBottomDp = 60.0,
                    topToolbarHeightDp = 56.0,
                    middleBandHeightDp = vh - if (isSeg) 78.0 else 172.0,
                    gaugeWidthDp = hudW,
                    gaugeTotalHeightDp = hudW + 46.0,
                    sideInsetDp = sideInset,
                    isSegmentMode = isSeg,
                    isMinimalMode = false,
                    bottomDockReservedHeightDp = if (isSeg) 124.0 else 96.0,
                    unifiedTopRightHud = true,
                )
                assertEquals(
                    "Expected LEFT_OF_GAUGE for $vw x $vh seg=$isSeg mode=$mode",
                    cn.cyclestop.cyclekit.ui.theme.InRideSettingsDrawerPlacement.LEFT_OF_GAUGE,
                    drawer.placement,
                )
                val hudLeft = vw - sideInset - hudW
                val drawerRight = vw - drawer.trailingOffsetDp
                assertTrue(
                    "Drawer right ($drawerRight) must stay >=12dp left of HUD left ($hudLeft) for $vw x $vh seg=$isSeg mode=$mode",
                    drawerRight <= hudLeft - 12.0 + 0.001,
                )
            }
        }

        // Narrow split-screen fallback: when drawer overlays TopEnd, DeclarativeHudViewportMath yields HUD cleanly
        val narrowDrawer = cn.cyclestop.cyclekit.ui.theme.InRideSettingsDrawerLayoutMath.resolve(
            viewportWidthDp = 520.0,
            viewportHeightDp = 760.0,
            topToolbarBottomDp = 60.0,
            topToolbarHeightDp = 56.0,
            middleBandHeightDp = 588.0,
            gaugeWidthDp = 292.0,
            gaugeTotalHeightDp = 338.0,
            sideInsetDp = sideInset,
            isSegmentMode = false,
            isMinimalMode = false,
            unifiedTopRightHud = true,
        )
        assertTrue(narrowDrawer.overlaysGauge)
        val narrowHudPlan = cn.cyclestop.cyclekit.ui.components.DeclarativeHudViewportMath.resolve(
            viewportWidthDp = 520.0,
            viewportHeightDp = 760.0,
            settingsDrawerOpen = true,
            drawerWidthDp = narrowDrawer.widthDp,
            drawerTrailingOffsetDp = narrowDrawer.trailingOffsetDp,
            drawerTopOffsetDp = narrowDrawer.topOffsetDp,
            drawerHeightDp = narrowDrawer.maxHeightDp,
            drawerOverlaysHud = narrowDrawer.overlaysGauge,
        )
        assertTrue("Narrow overlay drawer must hide TopEnd HUD so 0dp overlap occurs", narrowHudPlan.hiddenByNarrowDrawer)
    }

    @Test
    fun dualRingScaleGeometry270SweepAndSafeMargins() {
        assertEquals(135.0, DualRingScaleGeometry.START_DEG, 0.001)
        assertEquals(270.0, DualRingScaleGeometry.SWEEP_DEG, 0.001)

        // FTP 250W
        val chrono250 = DualRingScaleGeometry.computeLabels(isChrono = true, ftpW = 250.0, canvasSizePx = 232f)
        assertEquals(listOf(0, 75, 150, 225, 300, 375, 450), chrono250.map { it.watts })
        val watch250 = DualRingScaleGeometry.computeLabels(isChrono = false, ftpW = 250.0, canvasSizePx = 232f)
        assertEquals(listOf(138, 188, 225, 263, 300, 375), watch250.map { it.watts })

        // FTP 260W (includes 390 and 468)
        val chrono260 = DualRingScaleGeometry.computeLabels(isChrono = true, ftpW = 260.0, canvasSizePx = 232f)
        assertTrue("Expected 390 in FTP 260 chrono labels", 390 in chrono260.map { it.watts })
        assertTrue("Expected 468 in FTP 260 chrono labels", 468 in chrono260.map { it.watts })

        // All labels maintain safe inset inside canvas bounds (never clip on right/top/left/bottom)
        for (lbl in chrono250 + watch250 + chrono260) {
            assertTrue("Expected safe edge margin >= 18px for ${lbl.watts}, got ${lbl.minEdgeMarginPx}", lbl.minEdgeMarginPx >= 18.0f)
        }
        // Anti-collision radial gap between shortened major tick tip and label center >= 14 design units
        val radialClearanceUnits = DualRingScaleGeometry.LABEL_RADIUS_UNITS - DualRingScaleGeometry.TICK_OUTER_MAJOR_NEAR_LABEL_UNITS
        assertTrue("Expected >= 14 units radial clearance between tick and label, got $radialClearanceUnits", radialClearanceUnits >= 14.0f)
    }

    @Test
    fun legacyDarkThemePreferenceMigrationDistinguishesAbsentFalseAndTrue() {
        // 1. Fresh install: neither theme_mode nor dark_theme present -> SYSTEM
        val freshStore = cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore(
            cn.cyclestop.cyclekit.ui.theme.InMemoryPreferencesBackend()
        )
        assertEquals(AppThemeMode.SYSTEM, freshStore.state.value.themeMode)

        // 2. Legacy explicit light preference (dark_theme = false, no theme_mode) -> LIGHT (Codex P2-2)
        val lightBackend = cn.cyclestop.cyclekit.ui.theme.InMemoryPreferencesBackend().apply {
            putBoolean("dark_theme", false)
        }
        val lightStore = cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore(lightBackend)
        assertEquals(AppThemeMode.LIGHT, lightStore.state.value.themeMode)
        assertEquals(false, lightStore.state.value.darkTheme)

        // 3. Legacy explicit dark preference (dark_theme = true, no theme_mode) -> DARK
        val darkBackend = cn.cyclestop.cyclekit.ui.theme.InMemoryPreferencesBackend().apply {
            putBoolean("dark_theme", true)
        }
        val darkStore = cn.cyclestop.cyclekit.ui.theme.CycleKitPreferencesStore(darkBackend)
        assertEquals(AppThemeMode.DARK, darkStore.state.value.themeMode)
        assertEquals(true, darkStore.state.value.darkTheme)
    }

    @Test
    fun loadingCoverExitPolicyGuardsActiveRide() {
        // 1. Pre-start state: direct return to prep page without end confirmation
        val preStart = cn.cyclestop.cyclekit.ui.theme.LoadingCoverExitPolicy.resolve(
            isActivityActive = false,
            isInSquadRoom = false,
        )
        assertEquals("返回准备页", preStart.buttonLabelZh)
        assertEquals(false, preStart.requiresConfirmation)

        // 2. Active solo ride: explicit end-ride label + mandatory confirmation dialog
        val soloActive = cn.cyclestop.cyclekit.ui.theme.LoadingCoverExitPolicy.resolve(
            isActivityActive = true,
            isInSquadRoom = false,
        )
        assertEquals("结束骑行", soloActive.buttonLabelZh)
        assertTrue(soloActive.requiresConfirmation)
        assertTrue(soloActive.dialogBodyZh.contains("释放骑行台阻力"))

        // 3. Active squad ride: explicitly discloses both ending ride and leaving squad room
        val squadActive = cn.cyclestop.cyclekit.ui.theme.LoadingCoverExitPolicy.resolve(
            isActivityActive = true,
            isInSquadRoom = true,
        )
        assertEquals("结束骑行", squadActive.buttonLabelZh)
        assertTrue(squadActive.requiresConfirmation)
        assertTrue(squadActive.dialogTitleZh.contains("小队房"))
        assertTrue(squadActive.confirmLabelZh.contains("退房"))

        // Simulated two-step guard: first tap only opens confirmation; callback runs only on confirm
        var endCalls = 0
        var confirmDialogOpen = false
        if (squadActive.requiresConfirmation) {
            confirmDialogOpen = true
        } else {
            endCalls += 1
        }
        assertTrue(confirmDialogOpen)
        assertEquals(0, endCalls)
        // Explicit user confirm
        confirmDialogOpen = false
        endCalls += 1
        assertEquals(false, confirmDialogOpen)
        assertEquals(1, endCalls)
    }

    @Test
    fun manualReturnTo3dClearsMinimalFlag() {
        // After 15s escape + late viewport3dReady, user stays in 2D minimal
        val stayed2d = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = true,
            requested2dFallback = true,
            downgradedByThermalOrCrash = false,
            viewport3dReady = true,
            settingsOpen = false,
        )
        assertTrue(stayed2d.use2dHudFallback)
        assertTrue(stayed2d.effectiveMinimalMode)

        // Explicit tap on "3D 座舱" clears hudMinimalMode + downgraded + requestedViewport=THREE_D
        val returnedStandard3d = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = false,
            requested2dFallback = false,
            downgradedByThermalOrCrash = false,
            viewport3dReady = true,
            settingsOpen = false,
        )
        assertEquals(false, returnedStandard3d.use2dHudFallback)
        assertEquals(false, returnedStandard3d.effectiveMinimalMode)
        assertEquals(false, returnedStandard3d.isLoadingCoverActive)

        // If 3D is still not ready when user explicitly taps "3D 座舱", loading cover resumes cleanly
        val returnedLoading3d = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = false,
            hudMinimalMode = false,
            requested2dFallback = false,
            downgradedByThermalOrCrash = false,
            viewport3dReady = false,
            settingsOpen = false,
        )
        assertEquals(false, returnedLoading3d.use2dHudFallback)
        assertEquals(false, returnedLoading3d.effectiveMinimalMode)
        assertTrue(returnedLoading3d.isLoadingCoverActive)

        // Split-screen forced minimal policy remains respected even when hudMinimalMode is cleared
        val splitStillMinimal = cn.cyclestop.cyclekit.ui.theme.CockpitLoadingEscapePolicy.resolve(
            splitScreenForcedMinimal = true,
            hudMinimalMode = false,
            requested2dFallback = false,
            downgradedByThermalOrCrash = false,
            viewport3dReady = true,
            settingsOpen = false,
        )
        assertEquals(false, splitStillMinimal.use2dHudFallback)
        assertTrue(splitStillMinimal.effectiveMinimalMode)
    }

    @Test
    fun dualRingMultiDensityBoundsClearTicks() {
        val densities = listOf(1.0f, 1.5f, 2.0f, 2.5f, 3.0f, 3.5f, 4.0f)
        val dialSizesDp = listOf(232f, 196f)
        val ftps = listOf(250.0, 260.0)
        for (density in densities) {
            for (dialDp in dialSizesDp) {
                val canvasPx = dialDp * density
                val scale = canvasPx / DualRingScaleGeometry.DESIGN_UNIT
                val textSizePx = DualRingScaleGeometry.computeLabelTextSizePx(canvasPx)
                // Strictly linear with canvasPx (never quadratic density^2!)
                assertEquals(
                    DualRingScaleGeometry.LABEL_TEXT_SIZE_UNITS / DualRingScaleGeometry.DESIGN_UNIT,
                    textSizePx / canvasPx,
                    0.0001f,
                )
                val tickTipR = DualRingScaleGeometry.tickOuterCapRadiusNearLabelPx(canvasPx)
                val cx = canvasPx * 0.5f
                val cy = canvasPx * 0.5f

                for (isChrono in listOf(true, false)) {
                    for (ftp in ftps) {
                        val labels = DualRingScaleGeometry.computeLabels(isChrono, ftp, canvasPx)
                        for (lbl in labels) {
                            val text = lbl.watts.toString()
                            // Conservative upper bound for bold tabular digits (~0.68 em/char width, 1.05 em height)
                            val halfW = text.length * 0.68f * textSizePx * 0.5f
                            val halfH = 1.05f * textSizePx * 0.5f

                            // 1. Zero clipping against all 4 canvas borders across 1.0x–4.0x
                            val left = lbl.xPx - halfW
                            val right = lbl.xPx + halfW
                            val top = lbl.yPx - halfH
                            val bottom = lbl.yPx + halfH
                            assertTrue("Left clip at d=$density dial=$dialDp lbl=$text: $left", left >= 3f * scale)
                            assertTrue("Right clip at d=$density dial=$dialDp lbl=$text: $right vs $canvasPx", right <= canvasPx - 3f * scale)
                            assertTrue("Top clip at d=$density dial=$dialDp lbl=$text: $top", top >= 3f * scale)
                            assertTrue("Bottom clip at d=$density dial=$dialDp lbl=$text: $bottom vs $canvasPx", bottom <= canvasPx - 3f * scale)

                            // 2. Nearest point on text box to dial center stays strictly outside tick cap radius
                            val nearestX = cx.coerceIn(left, right)
                            val nearestY = cy.coerceIn(top, bottom)
                            val dx = nearestX - cx
                            val dy = nearestY - cy
                            val nearestDist = kotlin.math.sqrt(dx * dx + dy * dy)
                            assertTrue(
                                "Tick pierces label $text at d=$density dial=$dialDp chrono=$isChrono: nearestDist=$nearestDist <= tickTipR=$tickTipR",
                                nearestDist > tickTipR + 2.0f * scale,
                            )
                        }
                    }
                }
            }
        }
    }
}
