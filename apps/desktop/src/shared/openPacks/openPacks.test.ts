import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RuntimeSnapshot } from '../contracts'
import {
  PackLoader,
  buildPackSelectionAnalyticsPayload,
  createHudTelemetryProjector,
  evaluateRideStartSafety,
  inferSkinPackPolarity,
  parseOpenPackSelectionState,
  projectHudTelemetry,
  resolveAllPackSelections,
  validateOpenPackIndexEntry,
  type OpenPackIndexEntry,
  type PackManifest,
  type HudPackEntry,
  type RiderPackEntry,
  type ScenePackEntry,
  type SkinPackEntry
} from './index'

const VECTORS_DIR = resolve(import.meta.dirname, '../../../../../spec/asset-packs/v0.1/vectors/valid')

function loadVector(dirName: string, entryFile: string, source: 'demo' | 'local' | 'official' = 'demo', digestSeed = 'a'): OpenPackIndexEntry {
  const base = resolve(VECTORS_DIR, dirName)
  const manifest = JSON.parse(readFileSync(resolve(base, 'manifest.json'), 'utf8')) as PackManifest
  const entry = JSON.parse(readFileSync(resolve(base, entryFile), 'utf8')) as
    | ScenePackEntry
    | RiderPackEntry
    | SkinPackEntry
    | HudPackEntry
  return {
    source,
    path: `${manifest.type}/${dirName}`,
    digest: `sha256:${digestSeed.repeat(64)}`,
    manifest,
    entry
  }
}

describe('Shared Open Asset Packs validation, trust model & registries', () => {
  it('validates all four valid spec vector domains and enforces trust rules', () => {
    const scene = loadVector('scene-minimal', 'scene.json', 'demo', '1')
    const rider = loadVector('rider-minimal', 'rider.json', 'demo', '2')
    const skin = loadVector('skin-community-creative', 'skin.json', 'local', '3')
    const hud = loadVector('hud-minimal', 'hud.json', 'demo', '4')

    const loaded = PackLoader.load({
      mode: 'demo',
      entries: [scene, rider, skin, hud]
    })

    expect(loaded.diagnostics).toEqual([])
    expect(loaded.scenes.list()).toHaveLength(1)
    expect(loaded.riders.list()).toHaveLength(1)
    expect(loaded.themes.list()).toHaveLength(1)
    expect(loaded.huds.list()).toHaveLength(1)
    expect(loaded.themes.list()[0].hostTrustedOfficial).toBe(false)
    expect(loaded.scenes.list()[0].hostTrustedOfficial).toBe(false)
  })

  it('rejects manifest self-certification, demo override by local pack, and unverified official packs', () => {
    const demoScene = loadVector('scene-minimal', 'scene.json', 'demo', '1')
    const localOverride = loadVector('scene-minimal', 'scene.json', 'local', '9')
    const unverifiedOfficial = loadVector('hud-minimal', 'hud.json', 'official', '7')
    const selfCert = loadVector('skin-community-creative', 'skin.json', 'local', '8')
    ;(selfCert.manifest as unknown as Record<string, unknown>).isOfficial = true

    const loaded = PackLoader.load({
      mode: 'official',
      entries: [demoScene, localOverride, unverifiedOfficial, selfCert],
      trustedOfficialDigests: new Set()
    })

    expect(loaded.scenes.list()).toHaveLength(1)
    expect(loaded.scenes.list()[0].source).toBe('demo')
    expect(loaded.huds.list()).toHaveLength(0)
    expect(loaded.themes.list()).toHaveLength(0)

    const codes = loaded.diagnostics.map(d => d.code)
    expect(codes).toContain('DEMO_PACK_OVERRIDE_FORBIDDEN')
    expect(codes).toContain('OFFICIAL_TRUST_UNVERIFIED')
    expect(codes).toContain('MANIFEST_SELF_CERTIFICATION')

    // Official pack succeeds ONLY when its digest is present in trustedOfficialDigests
    const trustedOfficial = PackLoader.load({
      mode: 'official',
      entries: [unverifiedOfficial],
      trustedOfficialDigests: new Set([unverifiedOfficial.digest])
    })
    expect(trustedOfficial.huds.list()).toHaveLength(1)
    expect(trustedOfficial.huds.list()[0].hostTrustedOfficial).toBe(true)
  })

  it('rejects low contrast skins, unsafe touch targets, and blurred or non-readonly HUD packs', () => {
    const badSkin = loadVector('skin-community-creative', 'skin.json', 'local', '5')
    ;(badSkin.entry as unknown as { modes: { light: Record<string, string> } }).modes.light['text.primary'] = '#EAEAEA'
    ;(badSkin.entry as unknown as { touchTargets: { pauseEndSpacingDp: number } }).touchTargets.pauseEndSpacingDp = 4
    const skinRes = validateOpenPackIndexEntry(badSkin)
    expect(skinRes.ok).toBe(false)
    if (!skinRes.ok) {
      const codes = skinRes.diagnostics.map(d => d.code)
      expect(codes).toContain('SKIN_CONTRAST_TEXT_PRIMARY')
      expect(codes).toContain('SKIN_TOUCH_TARGETS')
    }

    const badHud = loadVector('hud-minimal', 'hud.json', 'local', '6')
    ;(badHud.entry as unknown as { effects: { blurPx: number } }).effects.blurPx = 8
    ;(badHud.entry as unknown as { performance: { refreshHz: number } }).performance.refreshHz = 30
    ;(badHud.entry as unknown as { telemetryContract: { readOnly: boolean } }).telemetryContract.readOnly = false
    const hudRes = validateOpenPackIndexEntry(badHud)
    expect(hudRes.ok).toBe(false)
    if (!hudRes.ok) {
      const codes = hudRes.diagnostics.map(d => d.code)
      expect(codes).toContain('HUD_BLUR_FORBIDDEN')
      expect(codes).toContain('HUD_PERFORMANCE_BUDGET')
      expect(codes).toContain('HUD_TELEMETRY_CONTRACT')
    }
  })

  it('validates 5-tuple selection persistence, falls back per-domain cleanly, and blocks ride start when safety data is missing', () => {
    const scene = loadVector('scene-minimal', 'scene.json', 'demo', '1')
    const hud = loadVector('hud-minimal', 'hud.json', 'demo', '4')
    const loaded = PackLoader.load({ mode: 'demo', entries: [scene, hud] })

    const parsed = parseOpenPackSelectionState({
      scene: {
        source: 'demo',
        type: 'scene',
        id: 'cn.cyclestop.demo.scene.hairpins',
        version: '0.1.0',
        digest: `sha256:${'f'.repeat(64)}`
      },
      hud: {
        source: 'demo',
        type: 'hud',
        id: hud.manifest.id,
        version: hud.manifest.version,
        digest: hud.digest
      }
    })
    expect(parsed).not.toBeNull()
    const resolved = resolveAllPackSelections(loaded, parsed)
    expect(resolved.scene?.manifest.id).toBe(scene.manifest.id)
    expect(resolved.hud?.manifest.id).toBe(hud.manifest.id)
    expect(resolved.fallbackNotices).toHaveLength(1)
    expect(resolved.fallbackNotices[0].type).toBe('scene')

    const blocked = evaluateRideStartSafety({
      mode: 'demo',
      loaded,
      selectedSegment: null,
      requireSegment: true,
      activeHud: resolved.hud
    })
    expect(blocked.allowed).toBe(false)
    expect(blocked.code).toBe('SAFETY_MISSING_SEGMENT_DATA')
  })

  it('projects immutable HUD telemetry <=10Hz distinguishing live, zero, missing, stale, disconnected, and dropping regressions', () => {
    const baseSnapshot = {
      runtime: { ready: true, sequence: 10 },
      devices: { trainer_connection: 'connected', hr_connection: 'disconnected' },
      activity: { state: 'running', elapsed_seconds: 0, duration_seconds: 600, timeline_seconds: 0 },
      virtual_kinematics: {
        enabled: true,
        route_id: 'csp-synth-short-climb',
        motion_state: 'pedaling',
        speed_mps: 0,
        speed_kmh: 0,
        distance_meters: 0,
        route_s_meters: 0,
        altitude_meters: 100,
        grade_ratio: 0,
        grade_percent: 0,
        total_ascent_meters: 0,
        total_descent_meters: 0
      },
      telemetry: {
        power: { value: 0, source: 'trainer', received_at: null, received_age_seconds: 0.2, current: true },
        cadence: { value: 85, source: 'trainer', received_at: null, received_age_seconds: 6.5, current: false },
        heart_rate: { value: 140, source: 'hr', received_at: null, received_age_seconds: 0.1, current: true }
      }
    } as unknown as RuntimeSnapshot

    const rawCopy = structuredClone(baseSnapshot)
    const frame = projectHudTelemetry(baseSnapshot, 1000)

    expect(frame.fields.powerW.status).toBe('zero')
    expect(frame.fields.powerW.formatted).toBe('0')
    expect(frame.fields.elapsedSec.status).toBe('zero')
    expect(frame.fields.elapsedSec.formatted).toBe('00:00')
    expect(frame.fields.gradePct.status).toBe('zero')
    expect(frame.fields.speedKmh.status).toBe('zero')
    expect(frame.fields.cadenceRpm.status).toBe('stale')
    expect(frame.fields.cadenceRpm.formatted).toBe('—')
    expect(frame.fields.heartRateBpm.status).toBe('disconnected')
    expect(frame.fields.heartRateBpm.formatted).toBe('—')
    // Input snapshot was NEVER mutated
    expect(baseSnapshot).toEqual(rawCopy)

    const projector = createHudTelemetryProjector(10)
    const f1 = projector.ingest(baseSnapshot, 1000, 'sess-1')
    expect(f1.sequence).toBe(10)
    // Throttled within <100ms window
    const nextSnap = {
      ...baseSnapshot,
      runtime: { ready: true, sequence: 11 },
      activity: { ...baseSnapshot.activity, elapsed_seconds: 5 }
    } as unknown as RuntimeSnapshot
    const fThrottled = projector.ingest(nextSnap, 1050, 'sess-1')
    expect(fThrottled.sequence).toBe(10)
    // Emitted after >=100ms
    const f2 = projector.ingest(nextSnap, 1120, 'sess-1')
    expect(f2.sequence).toBe(11)
    expect(f2.fields.elapsedSec.formatted).toBe('00:05')
    // Out-of-order regression is dropped cleanly
    const regressed = {
      ...baseSnapshot,
      runtime: { ready: true, sequence: 9 },
      activity: { ...baseSnapshot.activity, elapsed_seconds: 2 }
    } as unknown as RuntimeSnapshot
    const fReg = projector.ingest(regressed, 1300, 'sess-1')
    expect(fReg.droppedRegression).toBe(true)
    expect(fReg.sequence).toBe(11)
  })

  it('resolves dual-slot lightSkin & darkSkin independently based on active polarity while preserving legacy skin fallback', () => {
    const validSha = 'c'.repeat(64)
    const makeSkin = (id: string, bgLight: string, bgDark: string, inkLight: string, inkDark: string): OpenPackIndexEntry<'skin'> => ({
      source: 'local',
      path: `local/${id}`,
      digest: `sha256:${id.replace(/[^a-f0-9]/g, 'a').padEnd(64, '0').slice(0, 64)}`,
      manifest: {
        schemaVersion: '0.2.0',
        type: 'skin',
        id,
        version: '1.0.0',
        engineApi: '>=1.0.0 <2.0.0',
        name: { 'zh-CN': id, en: id },
        entry: 'skin.json',
        targetZone: 'community',
        capabilities: ['skin.tokens.v1'],
        license: 'Apache-2.0',
        author: { name: 'Test Author' },
        contributors: [],
        files: [{ path: 'skin.json', mediaType: 'application/json', bytes: 256, sha256: validSha, rights: 'r1' }],
        rights: [{ id: 'r1', source: 'original', holder: 'Test Author', license: 'Apache-2.0', redistributionScope: 'community-distribution' }]
      },
      entry: {
        schemaVersion: '0.2.0',
        modes: {
          light: {
            'window.background': bgLight,
            'surface.primary': bgLight,
            'text.primary': inkLight,
            'text.secondary': inkLight,
            'accent.primary': '#D43326',
            'border.subtle': '#CBD5E1'
          },
          dark: {
            'window.background': bgDark,
            'surface.primary': bgDark,
            'text.primary': inkDark,
            'text.secondary': inkDark,
            'accent.primary': '#E84538',
            'border.subtle': '#334155'
          }
        },
        typography: {
          systemFontRole: 'system-sans',
          bodyFontSizePx: 14,
          headingFontSizePx: 20,
          captionFontSizePx: 12,
          supportsTextScale: true
        },
        metrics: {
          radiusSmPx: 6,
          radiusMdPx: 10,
          radiusLgPx: 14,
          spacingUnitPx: 8
        },
        touchTargets: { desktopMinPx: 36, ipadosMinPt: 44, androidMinDp: 48, pauseEndSpacingDp: 12 },
        protectedSurfaces: {
          respectEmergencyUnloadZone: true,
          respectLegalAndConsentZones: true,
          respectBrandAndSystemAlerts: true,
          respectRidingHudIsolation: true
        }
      }
    })

    const lightA = makeSkin('cn.cyclestop.test.skin.bright-a', '#F6F5F0', '#F2F0EA', '#12151B', '#12151B')
    const lightB = makeSkin('cn.cyclestop.test.skin.bright-b', '#F8FAFC', '#F1F5F9', '#0F172A', '#0F172A')
    const darkA = makeSkin('cn.cyclestop.test.skin.night-a', '#0D1117', '#0B0F16', '#F2F1EC', '#F2F1EC')
    const darkB = makeSkin('cn.cyclestop.test.skin.night-b', '#12151E', '#0F1218', '#F8FAFC', '#F8FAFC')

    const loaded = PackLoader.load({ mode: 'demo', entries: [lightA, lightB, darkA, darkB] })
    const packs = loaded.themes.list()
    expect(packs).toHaveLength(4)
    expect(inferSkinPackPolarity(packs[0])).toBe('light')
    expect(inferSkinPackPolarity(packs[2])).toBe('dark')

    // Defaults auto-bind polarity-matching skins
    const defaultLight = resolveAllPackSelections(loaded, {}, 'light')
    expect(defaultLight.skin?.manifest.id).toBe('cn.cyclestop.test.skin.bright-a')
    expect(defaultLight.lightSkin?.manifest.id).toBe('cn.cyclestop.test.skin.bright-a')
    expect(defaultLight.darkSkin?.manifest.id).toBe('cn.cyclestop.test.skin.night-a')

    const defaultDark = resolveAllPackSelections(loaded, {}, 'dark')
    expect(defaultDark.skin?.manifest.id).toBe('cn.cyclestop.test.skin.night-a')

    // Explicit dual-slot bindings persist independently and drive active skin + analytics payload
    const persisted = parseOpenPackSelectionState({
      lightSkin: packs[1].key,
      darkSkin: packs[3].key
    })
    expect(persisted?.lightSkin?.id).toBe('cn.cyclestop.test.skin.bright-b')
    expect(persisted?.darkSkin?.id).toBe('cn.cyclestop.test.skin.night-b')

    const resolvedLight = resolveAllPackSelections(loaded, persisted, 'light')
    const resolvedDark = resolveAllPackSelections(loaded, persisted, 'dark')
    expect(resolvedLight.skin?.manifest.id).toBe('cn.cyclestop.test.skin.bright-b')
    expect(resolvedDark.skin?.manifest.id).toBe('cn.cyclestop.test.skin.night-b')

    // Legacy single `skin` field maps cleanly into its matching slot
    const legacyResolved = resolveAllPackSelections(loaded, { skin: packs[3].key }, 'dark')
    expect(legacyResolved.darkSkin?.manifest.id).toBe('cn.cyclestop.test.skin.night-b')
    expect(legacyResolved.skin?.manifest.id).toBe('cn.cyclestop.test.skin.night-b')

    // Analytics payload always tracks active effective skin
    const analytics = buildPackSelectionAnalyticsPayload({
      skinId: resolvedDark.skin?.manifest.id ?? null,
      skinSource: resolvedDark.skin?.source ?? null,
      hudId: null,
      hudSource: null
    })
    expect(analytics.ui_skin_id).toBe('community_custom')
  })
})
