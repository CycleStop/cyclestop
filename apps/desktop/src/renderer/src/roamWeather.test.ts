import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const DEMO_MULTI_WEATHER_WORLD = 'csp-synth-multi-weather'
const DEMO_SINGLE_WEATHER_WORLD = 'csp-synth-short-climb'

vi.mock('../../shared/sceneWeather', async () => {
  const actual = await vi.importActual<typeof import('../../shared/sceneWeather')>('../../shared/sceneWeather')
  const multiWorld = 'csp-synth-multi-weather'
  const demoSpec = Object.freeze({
    worldId: multiWorld,
    wireKey: 'laoshanSummer' as const,
    defaultId: 'sunny' as const,
    options: Object.freeze([
      Object.freeze({ id: 'sunny' as const, label: '晴空' }),
      Object.freeze({ id: 'shower' as const, label: '阵雨' })
    ])
  })
  return {
    ...actual,
    getWorldWeatherSpec: (id?: string | null) =>
      id === multiWorld ? demoSpec : null,
    getSceneChoiceSpec: (id?: string | null) =>
      id === multiWorld ? demoSpec : null,
    getDefaultWeatherForWorld: (id?: string | null) =>
      id === multiWorld ? 'sunny' : null,
    resolveSceneWeatherWireParams: (id?: string | null, selected?: string | null) => {
      if (id !== multiWorld) return {}
      return { laoshanSummer: selected === 'shower' ? 'shower' : 'sunny' }
    },
    resolveSceneChoiceWireParams: (id?: string | null, selected?: string | null) => {
      if (id !== multiWorld) return {}
      return { laoshanSummer: selected === 'shower' ? 'shower' : 'sunny' }
    }
  }
})

import { SquadStagingView } from './components/workbench/SquadStagingView'
import { SegmentSetupDrawer } from './SegmentBrowser'
import { createIdleSquadViewSnapshot } from '../../shared/squadContracts'
import type { CatalogSegment } from '../../shared/segmentContracts'

function makeSegment(worldId: string): CatalogSegment {
  return {
    id: `${worldId}-seg`,
    name: 'Synthetic Demo Climb',
    region: 'Synthetic',
    contentHash: 'sha256:demo',
    metrics: {
      distanceMeters: 4200,
      totalAscentMeters: 210,
      avgGradePercent: 5.0,
      maxGradePercent: 8.5,
      climbCategory: 'CAT4'
    },
    sectors: [
      { id: 's1', name: 'Sector 1', startMeters: 0, endMeters: 4200, distanceMeters: 4200, avgGradePercent: 5.0 }
    ],
    trackBounds: {
      segmentStartMeters: 0,
      segmentEndMeters: 4200,
      totalTrackMeters: 4200
    },
    profileGrid: {
      stepMeters: 2100,
      xMeters: [0, 2100, 4200],
      zMeters: [0, 0, 0],
      yAltitudeMeters: [100, 205, 310],
      gradePercent: [5.0, 5.0, 5.0]
    },
    worldBinding: {
      worldId,
      direction: 1,
      leadInWorldMeters: 0,
      startWorldMeters: 200,
      endWorldMeters: 4400
    }
  } as unknown as CatalogSegment
}

describe('3D roam & staging weather configuration wiring (public-first)', () => {
  it('renders weatherSlot inside SquadStagingView when provided', () => {
    const view = {
      ...createIdleSquadViewSnapshot(),
      connectionState: 'connected' as const,
      roomPhase: 'staging' as const,
      roomCode: '123456',
      routeId: `${DEMO_MULTI_WEATHER_WORLD}-seg`,
      hostUserId: 'u1',
      selfUserId: 'u1',
      members: [
        {
          userId: 'u1',
          displayName: 'Rider 1',
          slot: 0,
          online: true,
          ready: true,
          trainerReady: true,
          rideKind: 'segment_sim' as const
        }
      ],
      pacers: []
    } as never
    const html = renderToStaticMarkup(
      createElement(SquadStagingView, {
        view,
        roomSegment: makeSegment(DEMO_MULTI_WEATHER_WORLD),
        roomRouteLabel: 'Synthetic Demo Climb',
        weightKg: 68,
        trainerConnected: true,
        trainerName: 'RigSim',
        hrConnected: true,
        simSupported: true,
        rideKind: 'segment_sim',
        onRideKindChange: () => undefined,
        difficulty: 100,
        onDifficultyChange: () => undefined,
        workouts: [],
        selectedWorkout: null,
        onSelectWorkout: () => undefined,
        ftpWatts: 220,
        invalidFtp: false,
        intensity: 100,
        onIntensityChange: () => undefined,
        workoutMode: 'ERG',
        onWorkoutModeChange: () => undefined,
        weatherSlot: createElement('div', { 'data-testid': 'staging-weather-slot' }, '场景天气 · 晴空 / 阵雨'),
        onRequestLeave: () => undefined,
        onOpenDevicePopover: () => undefined
      })
    )
    expect(html).toContain('data-testid="staging-weather-slot"')
    expect(html).toContain('场景天气')
  })

  it('shows weather selector in SegmentSetupDrawer for multi-weather worlds and hides it for single-weather worlds', () => {
    const runtime = {
      ready: true,
      busy: false,
      desktopEnd: null,
      snapshot: {
        devices: {
          trainer_connection: 'connected',
          hr_connection: 'connected',
          capabilities: { supports_simulation: true }
        },
        activity: null
      }
    } as never
    const account = {
      identity: { epoch: 1 },
      profile: { ftpWatts: 220, weightKg: 68 },
      preferences: { segmentWarmupEnabled: false, trainerDifficultyPercent: 100 }
    } as never

    const multiHtml = renderToStaticMarkup(
      createElement(SegmentSetupDrawer, {
        segment: makeSegment(DEMO_MULTI_WEATHER_WORLD),
        runtime,
        account,
        onClose: () => undefined,
        onStartActivity: () => undefined,
        onLaunchIntro: () => () => undefined,
        onSceneDebug: () => undefined
      })
    )
    expect(multiHtml).toContain('data-testid="segment-drawer-weather-row"')
    expect(multiHtml).toContain('data-testid="segment-drawer-weather-opt-sunny"')
    expect(multiHtml).toContain('data-testid="segment-drawer-weather-opt-shower"')

    const singleHtml = renderToStaticMarkup(
      createElement(SegmentSetupDrawer, {
        segment: makeSegment(DEMO_SINGLE_WEATHER_WORLD),
        runtime,
        account,
        onClose: () => undefined,
        onStartActivity: () => undefined,
        onLaunchIntro: () => () => undefined,
        onSceneDebug: () => undefined
      })
    )
    expect(singleHtml).not.toContain('data-testid="segment-drawer-weather-row"')
    expect(singleHtml).not.toContain('data-testid="start-scene-debug"')

    const enabledAccount = {
      identity: { epoch: 1 },
      profile: { ftpWatts: 220, weightKg: 68 },
      preferences: { segmentWarmupEnabled: false, trainerDifficultyPercent: 100, sceneDebugEnabled: true }
    } as never
    const enabledHtml = renderToStaticMarkup(
      createElement(SegmentSetupDrawer, {
        segment: makeSegment(DEMO_SINGLE_WEATHER_WORLD),
        runtime,
        account: enabledAccount,
        onClose: () => undefined,
        onStartActivity: () => undefined,
        onLaunchIntro: () => () => undefined,
        onSceneDebug: () => undefined
      })
    )
    expect(enabledHtml).toContain('data-testid="start-scene-debug"')
  })
})
