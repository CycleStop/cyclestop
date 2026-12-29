import { useCallback, useEffect, useRef, useState } from 'react'

import type { AssistantDeviceState, VoiceDevice } from '../../shared/assistant'
import { ASSISTANT_CLIENT_ENABLED } from '../../shared/featureFlags'
import { DEVICE_SCAN_TIMEOUT_SECONDS, type DeviceBinding } from './api'

type DeviceOperation = { kind: 'connect'; id: string } | { kind: 'disconnect' }

export function useAssistantDevices(blocked: boolean) {
  const desktop = window.cycleStopDesktop
  const [status, setStatus] = useState<AssistantDeviceState | null>(null)
  const [devices, setDevices] = useState<VoiceDevice[]>([])
  const [binding, setBinding] = useState<DeviceBinding | null>(null)
  const [scanStatus, setScanStatus] = useState<'idle' | 'scanning' | 'completed' | 'failed'>('idle')
  const [operation, setOperation] = useState<DeviceOperation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const scan = useRef<{ attempted: boolean } | null>(null)
  const inFlight = useRef<DeviceOperation | null>(null)

  const discover = useCallback(async () => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    if (scan.current) return
    const current = { attempted: false }
    scan.current = current
    setDevices([])
    setScanStatus('scanning')
    try {
      const result = await desktop.assistantDiscover(DEVICE_SCAN_TIMEOUT_SECONDS * 1_000)
      if (scan.current !== current) return
      setDevices(result.devices)
      setScanStatus('completed')
    } catch {
      if (scan.current === current) setScanStatus('failed')
    } finally {
      if (scan.current === current) scan.current = null
    }
  }, [desktop])

  useEffect(() => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    let active = true
    let receivedStatus = false
    const unsubscribeStatus = desktop.onAssistantStatus((next) => {
      receivedStatus = true
      setStatus(next)
    })
    const unsubscribeDiscovery = desktop.onAssistantDiscovery((found) => {
      if (scan.current) setDevices(found)
    })
    void desktop.assistantStatus().then((next) => {
      if (active && !receivedStatus) setStatus(next)
    }).catch(() => {
      if (active && !receivedStatus) setStatus({ state: 'error' })
    })
    void desktop.deviceBindings().then((saved) => {
      if (active) setBinding(saved.voice ?? null)
    }).catch(() => undefined)
    void discover()
    return () => {
      active = false
      scan.current = null
      unsubscribeStatus()
      unsubscribeDiscovery()
    }
  }, [desktop, discover])

  const connect = useCallback(async (id: string) => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    if (blocked || inFlight.current) return
    if (scan.current) scan.current.attempted = true
    const pending = { kind: 'connect', id } as const
    inFlight.current = pending
    setOperation(pending)
    setError(null)
    try {
      const result = await desktop.assistantConnect(id)
      if (result.bindingIssue) setError('未能保存语音外设绑定')
      else setBinding({ kind: 'voice', id: result.id, label: result.label })
    } catch {
      setError('连接语音外设失败')
    } finally {
      inFlight.current = null
      setOperation(null)
    }
  }, [blocked, desktop])

  const disconnect = useCallback(async () => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    if (blocked || inFlight.current) return
    if (scan.current) scan.current.attempted = true
    const pending = { kind: 'disconnect' } as const
    inFlight.current = pending
    setOperation(pending)
    setError(null)
    try {
      await desktop.assistantDisconnect()
    } catch {
      setError('断开语音外设失败')
    } finally {
      inFlight.current = null
      setOperation(null)
    }
  }, [blocked, desktop])

  useEffect(() => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    if (!binding || !status || !scan.current || scan.current.attempted || blocked || inFlight.current) return
    if (status.state === 'connected' || status.state === 'connecting') return
    if (devices.some((device) => device.id === binding.id)) void connect(binding.id)
  }, [binding, blocked, connect, devices, status])

  const openAssistant = useCallback(async () => {
    if (!ASSISTANT_CLIENT_ENABLED) return
    setError(null)
    try {
      await desktop.openAssistant()
    } catch {
      setError('无法打开 CycleStop 助手')
    }
  }, [desktop])

  const deviceStatus: AssistantDeviceState = status ?? { state: 'disconnected' }
  return { status: deviceStatus, devices, binding, scanStatus, operation, error, discover, connect, disconnect, openAssistant }
}

export type AssistantDevices = ReturnType<typeof useAssistantDevices>
