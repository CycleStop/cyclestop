import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn() }
}))

import { createEmbeddedWebBridge, EMBED_IPC_CHANNELS } from './embeddedWeb'

describe('embeddedWeb Preload Bridge v2', () => {
  it('exposes Bridge v2 metadata, capabilities, and all 11 allowlisted methods on a frozen object', () => {
    const invoke = vi.fn(async () => undefined)
    const bridge = createEmbeddedWebBridge(invoke)

    expect(Object.isFrozen(bridge)).toBe(true)
    expect(Object.isFrozen(bridge.capabilities)).toBe(true)
    expect(bridge.bridgeVersion).toBe(2)
    expect(bridge.capabilities).toEqual({
      topSheetHandoff: true,
      overlayStateSync: true,
      channelNavigation: true,
      localRideBridge: true
    })
    expect(Object.keys(bridge).sort()).toEqual([
      'bridgeVersion',
      'capabilities',
      'launchWorkout',
      'localRideAction',
      'navigateChannel',
      'notifyDataChanged',
      'notifyOverlayState',
      'openActivityReview',
      'openExternal',
      'openTopSheet',
      'requestLogout',
      'requestReauth',
      'syncTheme'
    ])
  })

  it('validates and forwards all Bridge v2 calls to controlled IPC channels', async () => {
    const invoke = vi.fn(async () => undefined)
    const bridge = createEmbeddedWebBridge(invoke)
    const planUuid = '11111111-2222-4333-8444-555555555555'

    await bridge.launchWorkout({
      plannedWorkoutId: planUuid.toUpperCase(),
      workoutId: 'wk_sweetspot_01',
      workoutSlug: 'sweet-spot-60',
      sceneId: 'csp-synth-short-climb',
      title: '  甜区巡航 60 分钟  '
    })
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.launchWorkout, {
      plannedWorkoutId: planUuid,
      workoutId: 'wk_sweetspot_01',
      workoutSlug: 'sweet-spot-60',
      sceneId: 'csp-synth-short-climb',
      title: '甜区巡航 60 分钟'
    })

    await bridge.openActivityReview('act_98765')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.openActivityReview, 'act_98765')

    await bridge.syncTheme('light')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.syncTheme, 'light')

    await bridge.notifyDataChanged('plan_changed')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.notifyDataChanged, 'plan_changed')

    await bridge.notifyDataChanged('wellness_updated')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.notifyDataChanged, 'wellness_updated')

    await bridge.notifyDataChanged('account')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.notifyDataChanged, 'account')

    await bridge.openTopSheet('pulse')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.openTopSheet, 'pulse')
    await bridge.openTopSheet('devices')
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.openTopSheet, 'devices')

    await bridge.notifyOverlayState({ channel: 'calendar', open: true })
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.notifyOverlayState, {
      channel: 'calendar',
      open: true
    })

    await bridge.navigateChannel({
      channel: 'me',
      subRoute: '/me/data-sources',
      params: { from: 'activities' }
    })
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.navigateChannel, {
      channel: 'me',
      subRoute: '/me/data-sources',
      params: { from: 'activities' }
    })

    await bridge.localRideAction({ action: 'upload', activityId: 'act_local_01' })
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.localRideAction, {
      action: 'upload',
      activityId: 'act_local_01'
    })

    invoke.mockResolvedValueOnce({ ok: true, status: 'deleted', activityId: 'act_local_02' } as never)
    await expect(bridge.localRideAction({ action: 'delete', activityId: 'act_local_02' })).resolves.toEqual({
      ok: true,
      status: 'deleted',
      activityId: 'act_local_02'
    })
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.localRideAction, {
      action: 'delete',
      activityId: 'act_local_02'
    })

    await bridge.openExternal('https://example.invalid/help/faq?lang=zh')
    expect(invoke).toHaveBeenLastCalledWith(
      EMBED_IPC_CHANNELS.openExternal,
      'https://example.invalid/help/faq?lang=zh'
    )

    await bridge.requestReauth()
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.requestReauth)

    await bridge.requestLogout()
    expect(invoke).toHaveBeenLastCalledWith(EMBED_IPC_CHANNELS.requestLogout)
  })

  it('strictly rejects invalid protocols, enums, IDs, UUIDs, titles, and Bridge v2 payloads before invoking IPC', async () => {
    const invoke = vi.fn(async () => undefined)
    const bridge = createEmbeddedWebBridge(invoke)

    await expect(bridge.openExternal('http://example.invalid')).rejects.toThrow('INVALID_EXTERNAL_URL')
    await expect(bridge.openExternal('javascript:alert(1)')).rejects.toThrow('INVALID_EXTERNAL_URL')
    await expect(bridge.openExternal('file:///etc/passwd')).rejects.toThrow('INVALID_EXTERNAL_URL')
    await expect(bridge.openExternal('https://example.org:pass@example.invalid/')).rejects.toThrow('INVALID_EXTERNAL_URL')

    await expect(bridge.syncTheme('system' as 'light')).rejects.toThrow('INVALID_THEME')
    await expect(bridge.notifyDataChanged('delete_all' as 'plan_changed')).rejects.toThrow('INVALID_DATA_CHANGE_KIND')
    await expect(bridge.openTopSheet('settings' as 'pulse')).rejects.toThrow('INVALID_TOP_SHEET_TAB')
    await expect(bridge.notifyOverlayState({ channel: 'today' as 'calendar', open: true })).rejects.toThrow('INVALID_OVERLAY_CHANNEL')
    await expect(bridge.notifyOverlayState({ channel: 'calendar', open: 'yes' as unknown as boolean })).rejects.toThrow('INVALID_OVERLAY_OPEN')
    await expect(bridge.navigateChannel({ channel: 'unknown' as 'today' })).rejects.toThrow('INVALID_SHELL_CHANNEL')
    await expect(bridge.navigateChannel({ channel: 'activities', subRoute: '//evil.com' })).rejects.toThrow('INVALID_EMBEDDED_SUBPATH')
    await expect(bridge.localRideAction({ action: 'wipe' as 'upload', activityId: 'act_1' })).rejects.toThrow('INVALID_LOCAL_RIDE_ACTION')
    await expect(bridge.localRideAction({ action: 'upload', activityId: '../escape' })).rejects.toThrow('INVALID_ACTIVITY_ID')

    await expect(bridge.launchWorkout('wk_1' as never)).rejects.toThrow('INVALID_LAUNCH_WORKOUT_PAYLOAD')
    await expect(bridge.launchWorkout({} as never)).rejects.toThrow('INVALID_LAUNCH_WORKOUT_PAYLOAD')
    await expect(bridge.launchWorkout({ workoutId: '../escape' })).rejects.toThrow('INVALID_WORKOUT_ID')
    await expect(bridge.openActivityReview('bad/id')).rejects.toThrow('INVALID_ACTIVITY_ID')

    expect(invoke).not.toHaveBeenCalled()
  })
})
