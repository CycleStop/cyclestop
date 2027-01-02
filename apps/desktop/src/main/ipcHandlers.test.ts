import { describe, expect, it, vi } from 'vitest'

import {
  createDiagnosticsIpcHandlers,
  createEmbeddedBridgeIpcHandlers,
  createEmbeddedWebIpcHandlers,
  createValidatedIpcHandlers,
  parseReconnectDeviceIntent,
  type DeviceManagementIssue
} from './ipcHandlers'
import type { DeviceBindings } from './deviceBindingStore'

function buildHandlers(overrides?: {
  deviceChangesBlocked?: boolean
  currentConnection?: 'disconnected' | 'connected'
  currentId?: string | null
  bindings?: Partial<DeviceBindings>
  pendingClear?: boolean
  reconnectImpl?: (kind: 'trainer' | 'heart_rate', deviceId: string) => Promise<Record<string, unknown>>
}) {
  const issues: Record<'trainer' | 'heart_rate', DeviceManagementIssue> = {
    trainer: null,
    heart_rate: null
  }
  const bindings: DeviceBindings = {
    trainer: { kind: 'trainer', id: 'trainer-orig', label: 'KICKR' },
    heart_rate: { kind: 'heart_rate', id: 'hr-orig', label: 'TICKR' },
    voice: null,
    ...overrides?.bindings
  } as DeviceBindings
  const reconnectSpy = vi.fn(
    overrides?.reconnectImpl ?? (async (kind, deviceId) => ({ success: true, kind, device_id: deviceId }))
  )

  const handlers = createValidatedIpcHandlers({
    catalogQuery: () => [],
    catalogGet: () => null,
    connectDevice: async (kind, deviceId) => ({ device_id: deviceId, label: kind }),
    reconnectDevice: reconnectSpy,
    saveBinding: async () => bindings,
    readBindings: async () => bindings,
    disconnectDevice: async () => ({}) as never,
    clearBinding: async () => bindings,
    currentDevice: (kind) => ({
      id: overrides?.currentId === undefined ? bindings[kind]?.id ?? null : overrides.currentId,
      label: bindings[kind]?.label ?? null,
      connection: overrides?.currentConnection ?? 'disconnected'
    }),
    isBindingClearPending: () => overrides?.pendingClear ?? false,
    deviceChangesBlocked: () => overrides?.deviceChangesBlocked ?? true,
    getDeviceIssue: (kind) => issues[kind],
    setDeviceIssue: (kind, issue) => {
      issues[kind] = issue
    },
    suppressAutoConnect: () => {},
    allowAutoConnect: () => {},
    createActivity: () => ({}),
    intensity: () => ({}),
    mode: () => ({}),
    end: () => ({}),
    diagnostics: () => ({}),
    desktopEnvelope: () => ({}),
    currentGenerationId: () => 'gen-1'
  })

  return { handlers, reconnectSpy, issues }
}

describe('WP-M2-06 ipcHandlers reconnect whitelist (#11)', () => {
  it('validates reconnectDevice intent payloads strictly', () => {
    expect(parseReconnectDeviceIntent({ kind: 'trainer' })).toEqual({ kind: 'trainer' })
    expect(parseReconnectDeviceIntent({ kind: 'heart_rate', deviceId: ' hr-1 ' })).toEqual({
      kind: 'heart_rate',
      deviceId: 'hr-1'
    })
    expect(() => parseReconnectDeviceIntent({ kind: 'trainer', extra: true })).toThrow(
      /unexpected reconnect intent field/
    )
    expect(() => parseReconnectDeviceIntent({ kind: 'trainer', deviceId: '   ' })).toThrow(
      /non-empty string/
    )
  })

  it('allows reconnectDevice during an active workout while connect/disconnect remain blocked', async () => {
    const { handlers, reconnectSpy } = buildHandlers({
      deviceChangesBlocked: true,
      currentConnection: 'disconnected'
    })

    // Normal connect/disconnect MUST stay blocked during active workouts.
    await expect(
      handlers.connectDevice({ kind: 'trainer', deviceId: 'trainer-orig', generation: 1 })
    ).rejects.toThrow(/unavailable during an active workout/)
    await expect(handlers.disconnectDevice({ kind: 'trainer' })).rejects.toThrow(
      /unavailable during an active workout/
    )

    // Allowlisted in-activity reconnect succeeds targeting ONLY the original bound device!
    const result = await handlers.reconnectDevice({ kind: 'trainer' })
    expect(reconnectSpy).toHaveBeenCalledTimes(1)
    expect(reconnectSpy).toHaveBeenCalledWith('trainer', 'trainer-orig')
    expect(result).toEqual({
      kind: 'trainer',
      deviceId: 'trainer-orig',
      reconnected: { success: true, kind: 'trainer', device_id: 'trainer-orig' },
      recoveryRequired: true
    })
  })

  it('rejects switching to a different deviceId during in-activity reconnect', async () => {
    const { handlers, reconnectSpy } = buildHandlers({
      deviceChangesBlocked: true,
      currentConnection: 'disconnected'
    })

    await expect(
      handlers.reconnectDevice({ kind: 'trainer', deviceId: 'trainer-other' })
    ).rejects.toThrow(/reconnect_device_mismatch/)
    expect(reconnectSpy).not.toHaveBeenCalled()
  })

  it('blocks reconnect when already connected, binding clear pending, or no original device exists', async () => {
    const connected = buildHandlers({ currentConnection: 'connected' })
    await expect(connected.handlers.reconnectDevice({ kind: 'trainer' })).rejects.toThrow(
      /must be disconnected/
    )

    const clearing = buildHandlers({ pendingClear: true })
    await expect(clearing.handlers.reconnectDevice({ kind: 'trainer' })).rejects.toThrow(
      /pending binding clear/
    )

    const unbound = buildHandlers({
      currentId: null,
      bindings: { trainer: null, heart_rate: null }
    })
    await expect(unbound.handlers.reconnectDevice({ kind: 'trainer' })).rejects.toThrow(
      /no original bound trainer/
    )
  })

  it('allows read-only heart_rate hot-connect and hot-swap during an active workout while keeping trainer locked', async () => {
    const connectSpy = vi.fn(async (kind: 'trainer' | 'heart_rate', deviceId: string) => ({
      success: true,
      kind,
      device_id: deviceId,
      label: 'Polar H10'
    }))
    const disconnectSpy = vi.fn(async () => ({ devices: {} }) as never)
    const { handlers } = buildHandlers({
      deviceChangesBlocked: true,
      currentConnection: 'disconnected'
    })
    const customHandlers = createValidatedIpcHandlers({
      catalogQuery: vi.fn(),
      catalogGet: vi.fn(),
      connectDevice: connectSpy,
      reconnectDevice: vi.fn(),
      saveBinding: vi.fn(async binding => ({ trainer: null, heart_rate: binding, voice: null })),
      readBindings: vi.fn(async () => ({ trainer: null, heart_rate: null, voice: null })),
      disconnectDevice: disconnectSpy,
      clearBinding: vi.fn(async () => ({ trainer: null, heart_rate: null, voice: null })),
      currentDevice: () => ({ id: null, label: null, connection: 'disconnected' }),
      isBindingClearPending: () => false,
      deviceChangesBlocked: () => true,
      getDeviceIssue: () => null,
      setDeviceIssue: vi.fn(),
      suppressAutoConnect: vi.fn(),
      allowAutoConnect: vi.fn(),
      createActivity: vi.fn(),
      intensity: vi.fn(),
      mode: vi.fn(),
      end: vi.fn(),
      diagnostics: vi.fn(),
      desktopEnvelope: vi.fn(),
      currentGenerationId: () => 'gen-1'
    })

    // Trainer connect stays strictly blocked during active ride
    await expect(
      handlers.connectDevice({ kind: 'trainer', deviceId: 'trainer-2', generation: 1 })
    ).rejects.toThrow(/unavailable during an active workout/)

    // Read-only HR hot-connect succeeds mid-ride without disrupting trainer or room
    const hrRes = await customHandlers.connectDevice({ kind: 'heart_rate', deviceId: 'polar-h10', generation: 2 })
    expect(connectSpy).toHaveBeenCalledWith('heart_rate', 'polar-h10', 2)
    expect(hrRes.connected).toMatchObject({ kind: 'heart_rate', device_id: 'polar-h10' })

    // Read-only HR hot-disconnect for hot-swap also succeeds mid-ride
    await customHandlers.disconnectDevice({ kind: 'heart_rate' })
    expect(disconnectSpy).toHaveBeenCalledWith('heart_rate')
  })
})

describe('embeddedWeb & embed:* bridge IPC handlers', () => {
  it('validates renderer embeddedWeb:* requests strictly', async () => {
    const show = vi.fn(async () => ({ state: 'ready' as const, tab: 'training' as const }))
    const hide = vi.fn()
    const setRightInset = vi.fn()
    const setOverlayOccluded = vi.fn()
    const reload = vi.fn()
    const syncTheme = vi.fn()
    const getStatus = vi.fn(() => ({ state: 'idle' as const, tab: null }))

    const handlers = createEmbeddedWebIpcHandlers({
      show,
      hide,
      setRightInset,
      setOverlayOccluded,
      reload,
      syncTheme,
      getStatus
    })

    await expect(handlers.show({ tab: 'training', subPath: '/performance/activity?activityId=1', theme: 'light' }))
      .resolves.toEqual({ state: 'ready', tab: 'training' })
    expect(show).toHaveBeenCalledWith({
      tab: 'training',
      subPath: '/performance/activity?activityId=1',
      theme: 'light'
    })

    await expect(handlers.setRightInset(320)).resolves.toBeUndefined()
    expect(setRightInset).toHaveBeenCalledWith(320)
    await expect(handlers.setOverlayOccluded(true)).resolves.toBeUndefined()
    expect(setOverlayOccluded).toHaveBeenCalledWith(true)
    await expect(handlers.syncTheme('dark')).resolves.toBeUndefined()
    expect(syncTheme).toHaveBeenCalledWith('dark')
    await expect(handlers.hide()).resolves.toBeUndefined()
    await expect(handlers.reload()).resolves.toBeUndefined()
    expect(handlers.getStatus()).toEqual({ state: 'idle', tab: null })

    expect(() => handlers.show({ tab: 'invalid' })).toThrow('INVALID_EMBEDDED_TAB')
    expect(() => handlers.show({ tab: 'training', subPath: '//evil.com' })).toThrow('INVALID_EMBEDDED_SUBPATH')
    expect(() => handlers.show({ tab: 'training', extra: 1 })).toThrow(/not allowed/)
    await expect(handlers.setRightInset(Number.NaN)).rejects.toThrow('INVALID_RIGHT_INSET')
    await expect(handlers.setOverlayOccluded('yes')).rejects.toThrow('INVALID_OVERLAY_OCCLUDED')
    await expect(handlers.syncTheme('system')).rejects.toThrow('INVALID_THEME')
  })

  it('validates all 7 embed:* bridge requests strictly', async () => {
    const onLaunchWorkout = vi.fn()
    const onOpenActivityReview = vi.fn()
    const onSyncTheme = vi.fn()
    const onNotifyDataChanged = vi.fn()
    const onOpenExternal = vi.fn()
    const onRequestReauth = vi.fn()
    const onRequestLogout = vi.fn()

    const bridge = createEmbeddedBridgeIpcHandlers({
      onLaunchWorkout,
      onOpenActivityReview,
      onSyncTheme,
      onNotifyDataChanged,
      onOpenExternal,
      onRequestReauth,
      onRequestLogout
    })

    const uuid = '11111111-2222-4333-8444-555555555555'
    await bridge.launchWorkout({ plannedWorkoutId: uuid.toUpperCase(), workoutSlug: 'sweet-spot', title: '  甜区  ' })
    expect(onLaunchWorkout).toHaveBeenCalledWith({
      plannedWorkoutId: uuid,
      workoutSlug: 'sweet-spot',
      title: '甜区'
    })
    await bridge.openActivityReview('act_123')
    expect(onOpenActivityReview).toHaveBeenCalledWith('act_123')
    await bridge.syncTheme('light')
    expect(onSyncTheme).toHaveBeenCalledWith('light')
    await bridge.notifyDataChanged('plan_changed')
    expect(onNotifyDataChanged).toHaveBeenCalledWith('plan_changed')
    await bridge.notifyDataChanged('account')
    expect(onNotifyDataChanged).toHaveBeenCalledWith('account')
    await bridge.openExternal('https://example.invalid/help')
    expect(onOpenExternal).toHaveBeenCalledWith('https://example.invalid/help')
    await bridge.requestReauth()
    expect(onRequestReauth).toHaveBeenCalledOnce()
    await bridge.requestLogout()
    expect(onRequestLogout).toHaveBeenCalledOnce()

    await expect(bridge.launchWorkout({})).rejects.toThrow('INVALID_LAUNCH_WORKOUT_PAYLOAD')
    await expect(bridge.launchWorkout({ workoutId: 'bad/id' })).rejects.toThrow('INVALID_WORKOUT_ID')
    await expect(bridge.openActivityReview('../bad')).rejects.toThrow('INVALID_ACTIVITY_ID')
    await expect(bridge.syncTheme('auto')).rejects.toThrow('INVALID_THEME')
    await expect(bridge.notifyDataChanged('unknown')).rejects.toThrow('INVALID_DATA_CHANGE_KIND')
    await expect(bridge.openExternal('http://example.invalid')).rejects.toThrow('INVALID_EXTERNAL_URL')
    await expect(bridge.openExternal('javascript:alert(1)')).rejects.toThrow('INVALID_EXTERNAL_URL')
  })

  it('validates diagnostics feedback/export/reveal IPC handlers before downstream execution', async () => {
    const submitFeedback = vi.fn(async () => ({
      ok: true as const,
      feedbackId: 'fb_1',
      reportCode: 'FB-20261219-8A3F',
      createdAt: '2026-12-19T08:00:00.000Z',
      hasDiagnostics: true
    }))
    const exportBundle = vi.fn(async () => ({
      ok: true as const,
      filePath: '/tmp/diag.json',
      fileName: 'diag.json',
      sizeBytes: 512
    }))
    const revealFile = vi.fn(async () => ({ ok: true as const, target: 'logs_dir' as const }))

    const handlers = createDiagnosticsIpcHandlers({ submitFeedback, exportBundle, revealFile })

    await expect(
      handlers.submitFeedback({
        category: 'performance_ui',
        summary: '  3D 卡顿  ',
        includeDiagnostics: true
      })
    ).resolves.toMatchObject({ ok: true, reportCode: 'FB-20261219-8A3F' })
    expect(submitFeedback).toHaveBeenCalledWith({
      category: 'performance_ui',
      summary: '3D 卡顿',
      includeDiagnostics: true
    })

    await expect(handlers.exportBundle(undefined)).resolves.toMatchObject({ ok: true, fileName: 'diag.json' })
    expect(exportBundle).toHaveBeenCalledWith({})

    await expect(handlers.revealFile({ target: 'logs_dir' })).resolves.toEqual({ ok: true, target: 'logs_dir' })
    expect(revealFile).toHaveBeenCalledWith({ target: 'logs_dir' })

    expect(() => handlers.submitFeedback({ category: 'bad', summary: 'x', includeDiagnostics: true })).toThrow(
      'INVALID_FEEDBACK_CATEGORY'
    )
    expect(() => handlers.revealFile({ target: 'other' })).toThrow('INVALID_DIAGNOSTICS_REVEAL_TARGET')
  })

  it('forwards structured results and errors from embed localRideAction delete handler', async () => {
    const onLocalRideAction = vi.fn(async (payload: { action: string; activityId: string }) => {
      if (payload.activityId === 'act_missing') throw new Error('ACTIVITY_NOT_FOUND')
      if (payload.activityId === 'act_uploading') throw new Error('UPLOAD_IN_PROGRESS')
      return { ok: true, status: 'deleted', activityId: payload.activityId }
    })
    const bridge = createEmbeddedBridgeIpcHandlers({
      onLaunchWorkout: () => {},
      onOpenActivityReview: () => {},
      onSyncTheme: () => {},
      onNotifyDataChanged: () => {},
      onLocalRideAction,
      onOpenExternal: () => {},
      onRequestReauth: () => {},
      onRequestLogout: () => {}
    })

    await expect(bridge.localRideAction({ action: 'delete', activityId: 'act_001' })).resolves.toEqual({
      ok: true,
      status: 'deleted',
      activityId: 'act_001'
    })
    await expect(bridge.localRideAction({ action: 'delete', activityId: 'act_missing' })).rejects.toThrow(
      'ACTIVITY_NOT_FOUND'
    )
    await expect(bridge.localRideAction({ action: 'delete', activityId: 'act_uploading' })).rejects.toThrow(
      'UPLOAD_IN_PROGRESS'
    )
    await expect(bridge.localRideAction({ action: 'wipe', activityId: 'act_001' })).rejects.toThrow(
      'INVALID_LOCAL_RIDE_ACTION'
    )
  })
})
