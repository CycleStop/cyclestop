import { CatalogRevisionConflictError } from './api'
import { logControlTiming, type ControlTiming } from '../../shared/controlTiming'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { useAssistantDevices } from './assistantDevices'
import App, { type ProductRuntime } from './App'
import { isBackgroundAutoControl } from './ActivityPage'
import type { CatalogWorkout } from './workoutCatalog'
import type {
  ActivityResult,
  DesktopEndResult,
  DeviceBindings,
  DeviceIssues,
  DeviceKind,
  RuntimeHealth,
  RuntimeStatus,
  Snapshot
} from './api'
import { fallbackFailedEnd, resolveEndIntent, shellChanged, shouldAutoFallback, type EndIntent } from './sessionLifecycle'
import './styles/designV2Tokens.css'
import './styles.css'
if (import.meta.env.CYCLESTOP_PACK_MODE !== 'demo') {
  void import('./styles/fonts.css')
}
import { initDesktopTheme } from './styles/theme'
import { initDesktopPlatform } from './styles/platform'
import { ActivityTelemetryStore } from './activity/telemetryStore'
import type { HistoryPersistError } from '../../shared/contracts'
import { ASSISTANT_CLIENT_ENABLED } from '../../shared/featureFlags'
import type { TelemetryDelta } from '../../shared/runtimeBridge'

export function useActivityResult(
  snapshot: Snapshot | null,
  setResult: (result: ActivityResult | null) => void,
  setError: (error: string) => void
): void {
  useEffect(() => {
    if (snapshot?.result.state !== 'available') {
      setResult(null)
      return
    }
    let active = true
    setResult(null)
    void window.cycleStopDesktop.activityResult()
      .then((next) => { if (active) setResult(next) })
      .catch((reason) => { if (active) setError(String(reason)) })
    return () => { active = false }
  }, [snapshot?.result.state, snapshot?.result.activityId])
}

function RuntimeShell(): React.JSX.Element {
  const [telemetryStore] = useState(() => new ActivityTelemetryStore())
  const [persistError, setPersistError] = useState<HistoryPersistError | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [bindings, setBindings] = useState<DeviceBindings | null>(null)
  const [deviceIssues, setDeviceIssues] = useState<DeviceIssues>({
    trainer: null,
    heart_rate: null
  })
  const [health, setHealth] = useState<RuntimeHealth | null>(null)
  const [status, setStatus] = useState<RuntimeStatus>({ state: 'starting' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [resultReadFailed, setResultReadFailed] = useState(false)
  const [result, setResult] = useState<ActivityResult | null>(null)
  const [endFallbackError, setEndFallbackError] = useState<string | null>(null)
  const [desktopEnd, setDesktopEnd] = useState<DesktopEndResult | null>(null)
  const snapshotRef = useRef<Snapshot | null>(null)
  const statusRef = useRef<RuntimeStatus>(status)
  const lastGenerationIdRef = useRef<string | undefined>(undefined)
  const endRequestId = useRef<string | null>(null)
  const fallbackStarted = useRef(false)
  const resyncInFlight = useRef(false)

  const applySnapshot = useCallback((next: Snapshot | null) => {
    const previous = snapshotRef.current
    if (previous && next && next.runtime.sequence < previous.runtime.sequence) return
    snapshotRef.current = next
    if (next) telemetryStore.push(next)
    else telemetryStore.clear()
    if (shellChanged(previous, next)) setSnapshot(next)
  }, [telemetryStore])

  const applyTelemetryDelta = useCallback((delta: TelemetryDelta) => {
    const result = telemetryStore.applyDelta(delta)
    if (result.applied) {
      const merged = telemetryStore.readLatest()?.snapshot ?? null
      if (merged) {
        const previous = snapshotRef.current
        snapshotRef.current = merged
        if (shellChanged(previous, merged)) setSnapshot(merged)
      }
      return
    }
    if (result.needsResync && !resyncInFlight.current) {
      resyncInFlight.current = true
      void window.cycleStopDesktop.snapshot()
        .then((fresh) => { if (fresh) applySnapshot(fresh) })
        .catch(() => undefined)
        .finally(() => { resyncInFlight.current = false })
    }
  }, [applySnapshot, telemetryStore])

  const currentEndIntent = useCallback((): EndIntent | null => {
    const raw = sessionStorage.getItem('cyclestop:end-intent')
    if (!raw) return null
    try { return JSON.parse(raw) as EndIntent } catch { return null }
  }, [])

  const bindEndIntent = useCallback((sessionId: string | null) => {
    const intent = resolveEndIntent(
      sessionStorage.getItem('cyclestop:end-intent'),
      sessionId,
      () => crypto.randomUUID()
    )
    sessionStorage.setItem('cyclestop:end-intent', JSON.stringify(intent))
    return intent.requestId
  }, [])

  const fallbackEnd = useCallback(async (reason: string) => {
    if (fallbackStarted.current) return
    fallbackStarted.current = true
    try {
      const sessionId = snapshotRef.current?.diagnostics?.session_id ?? null
      const requestId = endRequestId.current ?? bindEndIntent(sessionId)
      endRequestId.current = requestId
      const activity = snapshotRef.current?.activity
      const closed = await window.cycleStopDesktop.endFallback({
        requestId,
        runtimeGenerationId: statusRef.current.runtimeGenerationId,
        sessionId,
        endOperationId: activity?.end_operation?.id ?? null,
        lastKnownActivityRevision: activity?.activity_revision ?? null,
        reason
      })
      setDesktopEnd(closed)
      setError(closed.status === 'safe'
        ? '训练已结束，Runtime 已由 Desktop fallback 停止；重启 App 后才能开始新训练。'
        : '训练已结束，但安全释放未确认；重启 App 后才能开始新训练。')
      setEndFallbackError(null)
    } catch {
      fallbackStarted.current = false
      setEndFallbackError('结束训练的备用流程未完成，安全释放未确认。请重试结束训练。')
    }
  }, [bindEndIntent])

  useEffect(() => {
    void fallbackFailedEnd(snapshot, currentEndIntent(), fallbackEnd)
  }, [snapshot, currentEndIntent, fallbackEnd])

  useEffect(() => {
    let active = true
    const applyStatus = (next: RuntimeStatus) => {
      if (!active) return
      const nextGen = next.runtimeGenerationId
      if (nextGen && lastGenerationIdRef.current && nextGen !== lastGenerationIdRef.current) {
        snapshotRef.current = null
        telemetryStore.clear()
        setSnapshot(null)
      }
      if (nextGen) {
        lastGenerationIdRef.current = nextGen
      }
      statusRef.current = next
      setStatus(next)
      if (next.state === 'failed' || next.state === 'lost') {
        setError(next.detail ?? 'Runtime connection lost')
        if (shouldAutoFallback(next, currentEndIntent())) void fallbackEnd('runtime_unavailable')
      }
    }
    const stopHistoryError = window.cycleStopDesktop.onHistoryPersistError(setPersistError)
    const stopStatus = window.cycleStopDesktop.onRuntimeStatus(applyStatus)
    const stopSnapshot = window.cycleStopDesktop.onSnapshot(applySnapshot)
    const stopTelemetryDelta = window.cycleStopDesktop.onTelemetryDelta?.(applyTelemetryDelta)
    const stopFatalCrash = window.cycleStopDesktop.onFatalCrash?.((crash) => {
      if (!active) return
      const lostStatus: RuntimeStatus = {
        state: 'lost',
        detail: crash.message,
        runtimeGenerationId: crash.runtimeGenerationId
      }
      statusRef.current = lostStatus
      setStatus(lostStatus)
      setError('训练运行时异常退出，安全释放未确认，请检查骑行台阻力并重启 App。')
    })
    void window.cycleStopDesktop.runtimeStatus().then(applyStatus)
    return () => {
      active = false
      stopHistoryError()
      stopStatus()
      stopSnapshot()
      stopTelemetryDelta?.()
      stopFatalCrash?.()
    }
  }, [applySnapshot, applyTelemetryDelta, currentEndIntent, fallbackEnd, telemetryStore])

  useEffect(() => {
    if (status.state !== 'ready') return
    void Promise.all([
      window.cycleStopDesktop.runtimeHealth(),
      window.cycleStopDesktop.snapshot(),
      window.cycleStopDesktop.deviceBindings(),
      window.cycleStopDesktop.deviceManagementState()
    ]).then(([nextHealth, nextSnapshot, nextBindings, nextManagement]) => {
      setHealth(nextHealth)
      applySnapshot(nextSnapshot)
      setBindings(nextBindings)
      setDeviceIssues(nextManagement.issues)
      setError(null)
    }).catch((reason) => setError(String(reason)))
  }, [applySnapshot, status.state, status.runtimeGenerationId])

  useActivityResult(snapshot, setResult, reason => {
    setError(reason)
    setResultReadFailed(true)
  })

  const act = useCallback(async (operation: () => Promise<Snapshot>, timing?: ControlTiming) => {
    setBusy(true)
    setError(null)
    try {
      applySnapshot(await operation())
      logControlTiming(timing?.requestId, 't8_renderer_applied')
    } catch (reason) {
      if (!(reason instanceof CatalogRevisionConflictError)) setError(reason instanceof Error ? reason.message : String(reason))
      throw reason
    } finally {
      setBusy(false)
    }
  }, [applySnapshot])

  const setDeviceIssue = useCallback((kind: DeviceKind, issue: DeviceIssues[DeviceKind]) => {
    setDeviceIssues((current) => ({ ...current, [kind]: issue }))
  }, [])

  const refreshDeviceFacts = useCallback(async () => {
    const [nextSnapshot, nextBindings, nextManagement] = await Promise.all([
      window.cycleStopDesktop.snapshot(),
      window.cycleStopDesktop.deviceBindings(),
      window.cycleStopDesktop.deviceManagementState()
    ])
    applySnapshot(nextSnapshot)
    setBindings(nextBindings)
    setDeviceIssues(nextManagement.issues)
  }, [applySnapshot])

  const assistant = useAssistantDevices(Boolean(snapshot?.activity && snapshot.activity.state !== 'ended' && !desktopEnd))
  const resetActivityCloseout = () => {
    endRequestId.current = null
    fallbackStarted.current = false
    setDesktopEnd(null)
    setEndFallbackError(null)
    setPersistError(null)
    setResult(null)
    setResultReadFailed(false)
    sessionStorage.removeItem('cyclestop:end-intent')
  }

  const manualCommandInFlight = Boolean(snapshot?.in_flight_command && !isBackgroundAutoControl(snapshot.in_flight_command))
  const runtime: ProductRuntime = {
    assistant,
    status,
    snapshot,
    result,
    resultReadFailed,
    devices: snapshot?.devices.scan.devices ?? [],
    bindings,
    deviceIssues,
    endFallbackError,
    error: error ?? snapshot?.last_error?.error ?? null,
    ready: status.state === 'ready' && Boolean(snapshot?.runtime.ready),
    busy: busy || manualCommandInFlight || snapshot?.activity?.state === 'ending',
    health,
    desktopEnd,
    discover: () => {
      if (ASSISTANT_CLIENT_ENABLED) void assistant.discover()
      return act(() => window.cycleStopDesktop.scanDevices())
    },
    connectDevice: async (kind: DeviceKind, deviceId: string) => {
      const generation = snapshotRef.current?.devices.scan.generation
      if (!generation) throw new Error('请先发现设备')
      setBusy(true)
      setDeviceIssue(kind, null)
      try {
        const connected = await window.cycleStopDesktop.connectDevice({ kind, deviceId, generation })
        setBindings(connected.bindings)
        applySnapshot(await window.cycleStopDesktop.snapshot())
        setDeviceIssue(kind, connected.bindingIssue)
      } catch (reason) {
        await refreshDeviceFacts().catch(() => undefined)
        setDeviceIssue(kind, 'connect_failed')
        throw reason
      } finally {
        setBusy(false)
      }
    },
    disconnectDevice: async (kind: DeviceKind) => {
      setBusy(true)
      setDeviceIssue(kind, null)
      try {
        const disconnected = await window.cycleStopDesktop.disconnectDevice({ kind })
        applySnapshot(disconnected.snapshot)
        setBindings(disconnected.bindings)
        setDeviceIssue(kind, disconnected.bindingIssue)
      } catch (reason) {
        await refreshDeviceFacts().catch(() => undefined)
        setDeviceIssue(kind, 'disconnect_failed')
        throw reason
      } finally {
        setBusy(false)
      }
    },
    retryClearBinding: async (kind: DeviceKind) => {
      setBusy(true)
      try {
        const repaired = await window.cycleStopDesktop.retryClearBinding({ kind })
        setBindings(repaired.bindings)
        setDeviceIssue(kind, null)
        applySnapshot(await window.cycleStopDesktop.snapshot())
      } finally {
        setBusy(false)
      }
    },
    retrySaveBinding: async (kind: DeviceKind) => {
      setBusy(true)
      try {
        const repaired = await window.cycleStopDesktop.retrySaveBinding({ kind })
        setBindings(repaired.bindings)
        setDeviceIssue(kind, null)
        applySnapshot(await window.cycleStopDesktop.snapshot())
      } finally {
        setBusy(false)
      }
    },
    startWorkout: (workout: CatalogWorkout, setup) => act(async () => {
      const response = await window.cycleStopDesktop.createActivity({
        accountScopeEpoch: setup.accountScopeEpoch,
        workout: { id: workout.id, revision: workout.revision, contentHash: workout.contentHash },
        setup: {
          baselineFtpWatts: setup.ftp,
          intensityPercent: setup.intensity,
          globalControlMode: setup.mode === 'ERG' ? 'erg' : 'free_ride'
        }
      })
      if ('code' in response) throw new CatalogRevisionConflictError()
      resetActivityCloseout()
      return response
    }),
    startSegment: intent => act(async () => {
      const snapshot = await window.cycleStopDesktop.createSegmentActivity(intent)
      resetActivityCloseout()
      return snapshot
    }),
    enterSegment: () => act(() => window.cycleStopDesktop.enterSegment()),
    setTrainerDifficulty: percent => act(() => window.cycleStopDesktop.setTrainerDifficulty(percent)),
    setIntensity: (percent, timing) => act(() => window.cycleStopDesktop.setIntensity(percent, timing), timing),
    setMode: (mode, timing) => act(() => window.cycleStopDesktop.setMode(mode, timing), timing),
    pause: () => act(() => window.cycleStopDesktop.pause()),
    resume: () => act(() => window.cycleStopDesktop.resume()),
    skip: () => act(() => window.cycleStopDesktop.skip()),
    end: async () => {
      const requestId = endRequestId.current
        ?? bindEndIntent(snapshotRef.current?.diagnostics?.session_id ?? null)
      endRequestId.current = requestId
      const failed = fallbackFailedEnd(snapshotRef.current, currentEndIntent(), fallbackEnd)
      if (failed) return failed
      if (status.state !== 'ready') return fallbackEnd('runtime_unavailable')
      try {
        await act(() => window.cycleStopDesktop.end(requestId))
      } catch (reason) {
        await fallbackEnd('end_admission_failed')
        throw reason
      }
    }
  }

  return <App runtime={runtime} telemetryStore={telemetryStore} persistError={persistError} />
}

initDesktopPlatform()
initDesktopTheme()
createRoot(document.getElementById('root')!).render(<RuntimeShell />)
