import { createElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { ActivityPage, resolveActivityShortcutAction } from './ActivityPage'
import { createActivityTelemetryStore } from './activity/telemetryStore'
import { readFileSync } from 'node:fs'
import type { Snapshot } from './api'

// Render the production toolbar without mounting the 3D canvas.
vi.mock('./activity/ActivityViewport', () => ({
  ActivityViewport: ({ assistant }: { assistant: ReactNode }) => assistant
}))

test('only explicit shortcuts switch camera or minimal mode', () => {
  const action = (key: string, modalOrSettingsOpen = false) => resolveActivityShortcutAction({
    key, code: 'Key' + key.toUpperCase(), target: null, defaultPrevented: false,
    repeat: false, altKey: false, ctrlKey: false, metaKey: false
  }, { modalOrSettingsOpen, canDifficulty: false, canIntensity: true, canPause: true,
    viewMode: '3d', voicePttEnabled: false })
  expect(action('v')).toBeNull()
  expect(action('V')).toBeNull()
  expect(action('m')).toEqual({ type: 'toggle_minimal' })
  expect(action('c')).toEqual({ type: 'cycle_camera' })
  expect(action('m', true)).toBeNull()
  expect(action('c', true)).toBeNull()
})

test('the camera button is separated from both view targets and the standard view is selected', () => {
  const telemetryStore = createActivityTelemetryStore()
  telemetryStore.push({
    runtime: { ready: true, sequence: 1, active_alerts: [] },
    activity: { state: 'running', global_mode: 'erg', elapsed_seconds: 5, intensity_percent: 100,
      step: { index: 0, duration_seconds: 60, remaining_seconds: 55 } },
    devices: { trainer_connection: 'connected', hr_connection: 'connected' },
    telemetry: {}, result: { state: 'none' }
  } as unknown as Snapshot)
  const noop = async () => {}
  const props = {
    initialViewMode: '3d', telemetryStore, runtimeStatus: { state: 'ready' }, busy: false,
    renderSceneSlot: () => null,
    session: { kind: 'workout', ftp: 200, intensity: 100, controlMode: 'ERG',
      workout: { id: 'demo', name: 'Demo', steps: [{ id: 'a', name: 'Easy', durationSeconds: 60 }] } },
    onIntensity: noop, onMode: noop, onPause: noop, onResume: noop, onSkip: noop, onEnd: noop
  } as unknown as ComponentProps<typeof ActivityPage>
  const html = renderToStaticMarkup(createElement(ActivityPage, props))
  expect(html).toMatch(/class="camera-cycle"[^>]*>.*?<\/button><span class="activity-toolbar-divider" aria-hidden="true"><\/span><div class="view-toggle"/)
  expect(html).toContain('aria-pressed="true" data-view-button="standard"')
  expect(html).toContain('aria-pressed="false" data-view-button="minimal"')
  expect(html).not.toContain('(V)')
  const toolbarStyles = readFileSync(new URL('./ActivityPage.css', import.meta.url), 'utf8')
  expect(toolbarStyles).toMatch(/\.activity-toolbar-divider\s*\{[^}]*flex-shrink:\s*0/)
  const gaps = [...toolbarStyles.matchAll(/\.activity-toolbar-leading\s*\{\s*gap:\s*(\d+)px/g)]
  expect(gaps.map(match => Number(match[1]))).toEqual([10, 8, 6])
})
