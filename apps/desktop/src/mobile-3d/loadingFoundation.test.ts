import { describe, expect, it, vi } from 'vitest'
import { readBootParams } from './main'
import { encodeRiderAppearanceQueryParams, type OutboundMessage } from './protocol'
import { createMobileViewportController } from './viewportController'
import type { RiderAppearancePreference } from '../shared/riderAppearance'
import type { LoadedMobileWorld } from './worldCatalog'
import { cyclekitRoute } from '../renderer/src/activity/routeModel'

const CUSTOM_APPEARANCE: RiderAppearancePreference = {
  bodyProfileId: 'f1-climber',
  kitId: 'terracotta-red',
  helmetId: 'black',
  shoeId: 'black',
  lensId: 'amber-gold',
  sockTone: 'dark',
  bikeModelId: 'climbing-feather-sl'
}

function makeFakeContainer() {
  const children: unknown[] = []
  return {
    appendChild(node: unknown) {
      children.push(node)
      return node
    },
    children
  } as unknown as HTMLElement
}

function makeFakeCanvas() {
  return {
    width: 1280,
    height: 720,
    dataset: {},
    style: {},
    parentNode: null,
    getContext: () => null
  } as unknown as HTMLCanvasElement
}

describe('Build 904 mobile-3d loading foundation', () => {
  it('parses non-default riderAppearance & deviceMaxPixels from entryUrl and triggers 0 rebuilds on matching config handshake', async () => {
    const query = new URLSearchParams({
      world: 'csp-synth-short-climb',
      tier: '3',
      camera: 'chase',
      deviceMaxPixels: '2400000',
      maxPixels: '2400000',
      ...encodeRiderAppearanceQueryParams(CUSTOM_APPEARANCE)
    })
    const boot = readBootParams(false, `?${query.toString()}`)
    expect(boot.initialConfigPatch.riderAppearance).toEqual(CUSTOM_APPEARANCE)
    expect(boot.initialConfigPatch.deviceMaxPixels).toBe(2_400_000)

    const events: OutboundMessage[] = []
    let clock = 100
    const worldFixture: LoadedMobileWorld = {
      world: {
        id: 'csp-synth-short-climb',
        name: 'Short Climb',
        biomeTheme: 'alpine',
        role: 'smoke'
      },
      route: { ...cyclekitRoute, routeId: 'csp-synth-short-climb' }
    } as unknown as LoadedMobileWorld

    const startThreeScene = vi.fn((_canvas, opts) => {
      clock += 250
      opts.ready()
      return () => {}
    })

    const controller = createMobileViewportController({
      container: makeFakeContainer(),
      initialWorldId: boot.worldId,
      initialTier: boot.tier,
      initialCameraMode: boot.cameraMode,
      initialConfigPatch: boot.initialConfigPatch,
      onEvent: msg => events.push(msg),
      deps: {
        catalog: {
          has: id => id === 'csp-synth-short-climb',
          list: () => [{ worldId: 'csp-synth-short-climb', name: 'Short Climb', biomeTheme: 'alpine', role: 'smoke' }],
          load: async () => worldFixture
        },
        loadEngine: async () => ({
          startThreeScene: startThreeScene as unknown as Parameters<typeof createMobileViewportController>[0]['deps'] extends infer D
            ? D extends { loadEngine?: () => Promise<infer R> }
              ? R extends { startThreeScene: infer F }
                ? F
                : never
              : never
            : never,
          defaultBikeAsset: '',
          defaultBikeFit: {} as never
        }),
        createCanvas: makeFakeCanvas,
        now: () => clock,
        installGlslErrorMonitor: () => () => {}
      }
    })

    await controller.start()
    expect(controller.getState().generation).toBe(1)
    expect(controller.getState().config.riderAppearance).toEqual(CUSTOM_APPEARANCE)

    // Handshake config arrives with identical non-default garage appearance -> MUST NOT trigger Gen 2 rebuild!
    await controller.updateConfig({
      worldId: 'csp-synth-short-climb',
      qualityTier: 3,
      cameraMode: 'chase',
      maxPixels: 2_400_000,
      deviceMaxPixels: 2_400_000,
      riderAppearance: { ...CUSTOM_APPEARANCE }
    })

    expect(controller.getState().generation).toBe(1)
    expect(events.filter(e => e.type === 'rebuilding')).toHaveLength(0)
    expect(startThreeScene).toHaveBeenCalledTimes(1)

    // Verify monotonic loading_status events and stageTimingsMs on ready
    const loadingEvents = events.filter(e => e.type === 'loading_status')
    expect(loadingEvents.length).toBeGreaterThanOrEqual(2)
    for (let i = 1; i < loadingEvents.length; i++) {
      expect(loadingEvents[i].overallProgress).toBeGreaterThanOrEqual(loadingEvents[i - 1].overallProgress)
    }
    const readyEvent = events.find(e => e.type === 'ready')
    expect(readyEvent).toBeDefined()
    expect(readyEvent?.type === 'ready' && readyEvent.startupMs).toBeGreaterThan(0)
    expect(readyEvent?.type === 'ready' && readyEvent.stageTimingsMs).toBeDefined()

    controller.dispose()
  })
})
