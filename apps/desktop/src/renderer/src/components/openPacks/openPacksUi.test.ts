import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { loadOpenPacksHost } from '../../../../main/openPacksHost'
import {
  PackLoader,
  projectHudTelemetry,
  resolveAllPackSelections,
  type OpenPacksHostSnapshot,
  type VerifiedPack
} from '../../../../shared/openPacks'
import type { RuntimeSnapshot } from '../../../../shared/contracts'
import type { OpenPacksHostController } from '../../openPacks/useOpenPacksHost'
import { fetchOpenPacksHostSnapshot } from '../../openPacks/virtualOpenPacks'
import {
  checkRiderPackDesktop3dSupport,
  resolveDesktopRiderPackSelection
} from '../../openPacks/riderPackSelection'
import { CockpitHudOverlay } from '../../activity/CockpitHudOverlay'
import { NativeSegmentsPage, buildSegmentWorldGalleryItems } from '../workbench/NativeSegmentsPage'
import { RiderGarageModal } from '../workbench/RiderGarageModal'
import { AboutCreditsContent } from './AboutCreditsModal'
import { OpenPacksSettingsPanel } from './OpenPacksSettingsPanel'

const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../..')
const PREPARE_SCRIPT = resolve(REPO_ROOT, 'scripts/prepare_demo_packs.py')
const DEMO_ROOT = resolve(REPO_ROOT, 'content/demo')
const BANNED_COPY_RE = /\b(?:LOAD|SP|IF|负荷|CycleKit)\b|阻力档|虚拟赛道/

async function buildDemoController(frozen = false): Promise<{
  controller: OpenPacksHostController
  snapshot: OpenPacksHostSnapshot
  cleanup: () => void
}> {
  const work = mkdtempSync(join(tmpdir(), 'cs-ui-open-packs-'))
  const outDir = join(work, 'open-packs')
  const python = process.env.CYCLESTOP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3.12')
  execFileSync(python, [PREPARE_SCRIPT, '--out', outDir, '--root', DEMO_ROOT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const { snapshot } = await loadOpenPacksHost({
    openPacksDir: outDir,
    localPacksRoot: join(work, 'local'),
    mode: 'demo'
  })
  const loaded = PackLoader.load({
    mode: 'demo',
    entries: snapshot.packs,
    preDiagnostics: snapshot.diagnostics
  })
  const selections = resolveAllPackSelections(loaded, {})
  const controller: OpenPacksHostController = {
    mode: 'demo',
    loaded,
    selections,
    persistedSelections: {},
    frozen,
    diagnostics: loaded.diagnostics,
    thirdPartyNoticesText: snapshot.thirdPartyNoticesText,
    thirdPartyNoticesSource: snapshot.thirdPartyNoticesSource,
    notice: null,
    activeSkinHeroUrl: null,
    activeSkinScrimGradient: null,
    activeSkinHeroTone: 'light',
    activeSkinWindowBg: '#F6F5F0',
    analyticsPayload: { ui_skin_id: 'cn.cyclestop.demo.skin.slate', cockpit_hud_id: 'cn.cyclestop.demo.hud.minimal' },
    selectPack: vi.fn(async () => ({ ok: !frozen })),
    selectSkinForSlot: vi.fn(async () => ({ ok: !frozen })),
    reloadPacks: vi.fn(async () => undefined)
  }
  return {
    controller,
    snapshot,
    cleanup: () => rmSync(work, { recursive: true, force: true })
  }
}

describe('Desktop Open Asset Packs UI, Attribution, Credits & Cockpit HUD', () => {
  it('renders demo scenes without csp-synth hard filtering, shows attribution on cards & detail, and supports deleting hairpins', async () => {
    const { controller, cleanup } = await buildDemoController()
    try {
      const segments = [...controller.loaded.scenes.listSegments()]
      const worlds = buildSegmentWorldGalleryItems(segments, {
        openScenePacks: controller.loaded.scenes.list(),
        packMode: 'demo'
      })
      expect(worlds).toHaveLength(2)
      expect(worlds.map(w => w.worldKey).sort()).toEqual([
        'csp-synth-alpine-hairpins',
        'csp-synth-short-climb'
      ])

      const l1Html = renderToStaticMarkup(
        createElement(NativeSegmentsPage, {
          segments,
          earnedScenes: new Set<string>(),
          openPacks: controller,
          onOpenMedalsSheet: vi.fn(),
          onSelectScene: vi.fn()
        })
      )
      expect(l1Html).toContain('合成 · 短坡')
      expect(l1Html).toContain('CycleStop Contributors')
      expect(l1Html).toContain('Apache-2.0')
      expect(l1Html).not.toMatch(BANNED_COPY_RE)

      const l2Html = renderToStaticMarkup(
        createElement(NativeSegmentsPage, {
          segments,
          earnedScenes: new Set<string>(),
          openPacks: controller,
          onOpenMedalsSheet: vi.fn(),
          onSelectScene: vi.fn(),
          initialDetailWorldKey: 'csp-synth-short-climb'
        })
      )
      expect(l2Html).toContain('data-testid="seg-l2-attribution"')
      expect(l2Html).toContain('CycleStop Contributors')
      expect(l2Html).toContain('Apache-2.0')
      expect(l2Html).toContain('发车准备')
      expect(l2Html).not.toMatch(BANNED_COPY_RE)

      // Deleting second scene (hairpins) leaves short-climb cleanly intact
      const singleSceneWorlds = buildSegmentWorldGalleryItems(
        segments.filter(s => s.id === 'csp-synth-short-climb'),
        {
          openScenePacks: controller.loaded.scenes.list().filter(p => p.segmentId === 'csp-synth-short-climb'),
          packMode: 'demo'
        }
      )
      expect(singleSceneWorlds).toHaveLength(1)
      expect(singleSceneWorlds[0].worldKey).toBe('csp-synth-short-climb')
    } finally {
      cleanup()
    }
  })

  it('renders 4-domain pack selector, RiderGarage pack cards, independent About/Credits & THIRD_PARTY_NOTICES', async () => {
    const { controller, cleanup } = await buildDemoController(true)
    try {
      const panelHtml = renderToStaticMarkup(
        createElement(OpenPacksSettingsPanel, { openPacks: controller, theme: 'light' })
      )
      expect(panelHtml).toContain('data-testid="open-packs-domain-scene"')
      expect(panelHtml).toContain('data-testid="open-packs-domain-rider"')
      expect(panelHtml).toContain('data-testid="open-packs-domain-skin"')
      expect(panelHtml).toContain('data-testid="open-packs-domain-hud"')
      expect(panelHtml).toContain('data-testid="open-packs-frozen-banner"')
      expect(panelHtml).toContain('CycleStop Contributors')
      expect(panelHtml).not.toMatch(BANNED_COPY_RE)

      const creditsHtml = renderToStaticMarkup(
        createElement(AboutCreditsContent, { openPacks: controller, appVersion: '0.9.0' })
      )
      expect(creditsHtml).toContain('data-testid="about-credits-view"')
      expect(creditsHtml).toContain('data-testid="third-party-notices-body"')
      expect(creditsHtml).toContain('support@cyclestop.cn')
      const rootNotices = readFileSync(resolve(REPO_ROOT, 'THIRD_PARTY_NOTICES.generated.txt'), 'utf8')
      expect(Buffer.byteLength(rootNotices, 'utf8')).toBeGreaterThan(0)
      expect(controller.thirdPartyNoticesText).toBe(rootNotices)
      expect(creditsHtml).toContain('原始全文')
      // License text can contain English words that coincide with metric abbreviations.
      const escaped = renderToStaticMarkup(createElement('pre', null, rootNotices)).slice(5, -6)
      const body = /<pre[^>]*data-testid="third-party-notices-body"[^>]*>([\s\S]*?)<\/pre>/.exec(creditsHtml)
      expect(body?.[1]).toBe(escaped)
      const interfaceHtml = creditsHtml.replace(escaped, '')
      expect(interfaceHtml).toContain('Community Build · Powered by CycleStop Open Core（非官方签名发行版）')
      expect(interfaceHtml).not.toMatch(BANNED_COPY_RE)

      const mockAccount = {
        identity: { status: 'signed-out', user: null, epoch: 1, authOrigin: null, offlineAccountHint: null },
        scope: 'guest',
        profile: { status: 'unauthenticated', source: null, stale: false, athlete: null, effectiveCloudFtpWatts: null, effectiveWeightKg: 70, ftpOutOfRange: false, error: null },
        preferences: { manualFtpWatts: null },
        updatePreferences: vi.fn(async () => undefined),
        reloadIdentity: vi.fn()
      } as unknown as Parameters<typeof RiderGarageModal>[0]['account']

      const garageHtml = renderToStaticMarkup(
        createElement(RiderGarageModal, {
          account: mockAccount,
          openPacks: controller,
          theme: 'light',
          onClose: vi.fn()
        })
      )
      expect(garageHtml).toContain('data-testid="garage-rider-packs-section"')
      expect(garageHtml).toContain('cn.cyclestop.demo.rider.basic')
      expect(garageHtml).toContain('CycleStop Contributors')
    } finally {
      cleanup()
    }
  })

  it('renders CockpitHudOverlay strictly read-only, zero-blur, tabular-nums, distinguishing live/zero/stale/disconnected', async () => {
    const { controller, cleanup } = await buildDemoController()
    try {
      const hudPack = controller.selections.hud as VerifiedPack<'hud'>
      expect(hudPack).not.toBeNull()

      const frame = projectHudTelemetry(
        {
          runtime: { ready: true, sequence: 42 },
          devices: { trainer_connection: 'connected', hr_connection: 'disconnected' },
          activity: { state: 'running', elapsed_seconds: 125, duration_seconds: 600, timeline_seconds: 125 },
          virtual_kinematics: {
            enabled: true,
            route_id: 'csp-synth-short-climb',
            motion_state: 'pedaling',
            speed_mps: 6.2,
            speed_kmh: 22.3,
            distance_meters: 450,
            route_s_meters: 450,
            altitude_meters: 132,
            grade_ratio: 0.058,
            grade_percent: 5.8,
            total_ascent_meters: 26,
            total_descent_meters: 0
          },
          telemetry: {
            power: { value: 245, source: 'trainer', received_at: null, received_age_seconds: 0.1, current: true },
            cadence: { value: 0, source: 'trainer', received_at: null, received_age_seconds: 0.1, current: true },
            heart_rate: { value: null, source: 'hr', received_at: null, received_age_seconds: null, current: false }
          }
        } as unknown as RuntimeSnapshot,
        10_000
      )

      const html = renderToStaticMarkup(
        createElement(CockpitHudOverlay, { hudPack, overrideFrame: frame })
      )
      expect(html).toContain('data-testid="cockpit-hud-pack-overlay"')
      expect(html).toContain('data-hud-readonly="true"')
      expect(html).toContain('data-hud-blur-px="0"')
      expect(html).toContain('backdrop-filter:none')
      expect(html).toContain('245')
      expect(html).toContain('02:05')
      expect(html).toContain('+5.8')
      expect(html).toContain('22.3')
      expect(html).toContain('data-field-status="zero"')
      expect(html).toContain('data-field-status="disconnected"')
      expect(html).toContain('断连')
      expect(html).not.toMatch(BANNED_COPY_RE)

      // End-of-ride last frame (100% progress, stale power, zero cadence, disconnected HR)
      const lastFrame = projectHudTelemetry(
        {
          runtime: { ready: true, sequence: 99 },
          devices: { trainer_connection: 'connected', hr_connection: 'disconnected' },
          activity: { state: 'ended', elapsed_seconds: 900, duration_seconds: 900, timeline_seconds: 900 },
          virtual_kinematics: {
            enabled: true,
            route_id: 'csp-synth-short-climb',
            motion_state: 'stopped',
            speed_mps: 0,
            speed_kmh: 0,
            distance_meters: 1500,
            route_s_meters: 1700,
            altitude_meters: 187,
            grade_ratio: 0,
            grade_percent: 0,
            total_ascent_meters: 87,
            total_descent_meters: 0
          },
          telemetry: {
            power: { value: 180, source: 'trainer', received_at: null, received_age_seconds: 6.2, current: false },
            cadence: { value: 0, source: 'trainer', received_at: null, received_age_seconds: 0.2, current: true },
            heart_rate: { value: null, source: null, received_at: null, received_age_seconds: null, current: false }
          }
        } as unknown as RuntimeSnapshot,
        20_000
      )
      const lastHtml = renderToStaticMarkup(
        createElement(CockpitHudOverlay, { hudPack, overrideFrame: lastFrame })
      )
      expect(lastHtml).toContain('15:00')
      expect(lastHtml).toContain('100%')
      expect(lastHtml).toContain('data-field-status="stale"')
      expect(lastHtml).toContain('过期')
      expect(lastHtml).toContain('data-field-status="disconnected"')
      expect(lastHtml).toContain('断连')
      expect(lastHtml).toContain('data-field-status="zero"')
    } finally {
      cleanup()
    }
  })

  it('resolves trusted RiderPackSelection for demo/official and refuses to falsely activate unsupported local custom GLB rider packs', async () => {
    const { controller, cleanup } = await buildDemoController()
    try {
      const demoRider = controller.selections.rider as VerifiedPack<'rider'>
      expect(demoRider).not.toBeNull()

      // 1. Demo mode activates built-in rider/basic with full trusted RiderPackSelection payload
      const demoRes = resolveDesktopRiderPackSelection({
        mode: 'demo',
        selectedPack: demoRider,
        explicitlySelected: false
      })
      expect(demoRes.supported).toBe(true)
      expect(demoRes.selection).not.toBeNull()
      expect(demoRes.selection?.id).toBe('cn.cyclestop.demo.rider.basic')
      expect(demoRes.selection?.digest).toBe(demoRider.digest)
      expect(demoRes.selection?.skeletonVersion).toBe('rider-skel-v1')

      // 2. Official mode without explicit selection preserves official curated rider (selection === null)
      const officialDefault = resolveDesktopRiderPackSelection({
        mode: 'official',
        selectedPack: demoRider,
        explicitlySelected: false
      })
      expect(officialDefault.selection).toBeNull()
      expect(officialDefault.activePack).toBeNull()

      // 3. Local custom GLB rider pack is verified for metadata/attribution, NOT falsely activated for 3D rendering
      const localCustomGlbRider: VerifiedPack<'rider'> = {
        ...demoRider,
        source: 'local',
        path: 'rider/community.custom.rider@1.0.0',
        manifest: {
          ...demoRider.manifest,
          id: 'community.custom.rider',
          version: '1.0.0',
          name: { 'zh-CN': '社区自定义 GLB 车手', 'en-US': 'Community Custom GLB Rider' }
        },
        key: {
          source: 'local',
          type: 'rider',
          id: 'community.custom.rider',
          version: '1.0.0',
          digest: demoRider.digest
        }
      }
      const support = checkRiderPackDesktop3dSupport(localCustomGlbRider)
      expect(support.supported).toBe(false)
      expect(support.unsupportedReason).toBeTruthy()

      const localRes = resolveDesktopRiderPackSelection({
        mode: 'demo',
        selectedPack: localCustomGlbRider,
        explicitlySelected: true
      })
      expect(localRes.supported).toBe(false)
      expect(localRes.selection).toBeNull()
      expect(localRes.activePack).toBeNull()
      expect(localRes.unsupportedReason).toBeTruthy()
    } finally {
      cleanup()
    }
  })

  it('treats Electron main-process IPC openPacksState as sole authority and never resurrects virtual bundle entries', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window
    try {
      ;(globalThis as { window?: unknown }).window = {
        cycleStopDesktop: {
          openPacksState: vi.fn(async () => ({
            mode: 'demo' as const,
            schemaVersion: '0.1.0',
            packs: [],
            diagnostics: [
              {
                code: 'OPEN_PACKS_INDEX_MISSING',
                severity: 'error' as const,
                path: 'open-packs/index.json',
                message: 'missing on disk'
              }
            ],
            thirdPartyNoticesText: '',
            thirdPartyNoticesSource: null,
            trustedOfficialDigests: []
          }))
        }
      }
      const snap = await fetchOpenPacksHostSnapshot()
      expect(snap.packs).toEqual([])
      expect(snap.diagnostics.some(d => d.code === 'OPEN_PACKS_INDEX_MISSING')).toBe(true)
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }
  })
})
