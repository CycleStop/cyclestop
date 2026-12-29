import { auditTextHygiene } from '../../../../../../tools/public-audit.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ActivitySession } from '../ActivityPage'
import type { Snapshot } from '../api'
import { BRAND_ASSETS } from '../assets/design-v2/sceneVisualRegistry'
import { MinimalBikeComputer, type MinimalBikeComputerProps } from './MinimalBikeComputer'

function makeBaseProps(overrides: Partial<MinimalBikeComputerProps> = {}): MinimalBikeComputerProps {
  const snapshot = {
    runtime: { ready: true, sequence: 1, active_alerts: [] },
    activity: {
      state: 'running',
      duration_seconds: 600,
      timeline_seconds: 120,
      elapsed_seconds: 120,
      intensity_percent: 100,
      global_mode: 'erg',
      resolved_intent_mode: 'erg',
      resolved_intent_target_watts: 220,
      step: {
        index: 0,
        duration_seconds: 600,
        remaining_seconds: 480
      }
    },
    devices: {
      trainer_connection: 'connected',
      hr_connection: 'connected',
      control_blocked: false
    },
    telemetry: {
      power: { value: 218, current: true, source: 'trainer', received_at: null, received_age_seconds: 0 },
      cadence: { value: 88, current: true, source: 'trainer', received_at: null, received_age_seconds: 0 },
      heart_rate: { value: 146, current: true, source: 'hr', received_at: null, received_age_seconds: 0 }
    },
    result: { state: 'none' }
  } as unknown as Snapshot

  const session = {
    kind: 'workout',
    ftp: 250,
    intensity: 100,
    controlMode: 'ERG',
    workout: {
      id: 'sweet-spot-test',
      name: '甜区巡航',
      steps: [
        {
          id: 'step-1',
          name: '主段',
          durationSeconds: 600,
          powerTarget: { basis: 'FTP_RATIO', shape: 'STEADY', value: 0.88 },
          cadenceTarget: { minRpm: 85, maxRpm: 95 }
        }
      ]
    }
  } as unknown as ActivitySession

  return {
    session,
    snapshot,
    displaySnapshot: snapshot,
    ready: true,
    layout: 'portrait',
    pinned: false,
    safetyAlert: null,
    notice: null,
    busy: false,
    freeRide: false,
    canIntensity: true,
    canDifficulty: false,
    canPause: true,
    canSkip: true,
    difficulty: 100,
    activeSegment: null,
    onToggleLayout: vi.fn(),
    onTogglePinned: vi.fn(),
    onExpand: vi.fn(),
    onChangeIntensity: vi.fn(),
    onChangeDifficulty: vi.fn(),
    onTogglePause: vi.fn(),
    onSkip: vi.fn(),
    ...overrides
  }
}

describe('MinimalBikeComputer branding & A1 vector mark (ISS-02 / ISS-01)', () => {
  it('renders authoritative BRAND_ASSETS.markA1 in both portrait and compact layouts and does not expose CycleKit/LOAD copy', () => {
    const expectedMarkImg = renderToStaticMarkup(
      createElement('img', { className: 'minimal-chin__mark', src: BRAND_ASSETS.markA1, alt: '' })
    )
    for (const layout of ['portrait', 'compact'] as const) {
      const html = renderToStaticMarkup(createElement(MinimalBikeComputer, makeBaseProps({ layout })))
      expect(html).toContain(expectedMarkImg)
      expect(html).not.toContain('brand-mark.svg')
      expect(html).not.toContain('cs-champagne-gold')
      expect(html).not.toMatch(/\bCYCLEKIT\b/i)
      expect(auditTextHygiene('rendered', html).filter(f => f.ruleId.startsWith('REDLINE_'))).toEqual([])
    }
  })

  it('imports BRAND_ASSETS from sceneVisualRegistry without referencing legacy brand-mark.svg', () => {
    const tsx = readFileSync(resolve(import.meta.dirname, 'MinimalBikeComputer.tsx'), 'utf8')
    expect(tsx).toContain("import { BRAND_ASSETS } from '../assets/design-v2/sceneVisualRegistry'")
    expect(tsx).toContain('src={BRAND_ASSETS.markA1}')
    expect(tsx).not.toContain('brand-mark.svg')
  })

  it('preserves square non-clipping .minimal-chin__mark dimensions in MinimalBikeComputer.css', () => {
    const css = readFileSync(resolve(import.meta.dirname, 'MinimalBikeComputer.css'), 'utf8')
    const markBlock = css.match(/\.minimal-chin__mark\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(markBlock).toContain('width: 15px;')
    expect(markBlock).toContain('height: 15px;')
    expect(markBlock).toContain('object-fit: contain;')
  })
})
