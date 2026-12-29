import { randomUUID } from 'node:crypto'

import type { AssistantDeviceState, SiteVoiceEvent, VoiceEnableResult } from '../shared/assistant'
import { VoiceCaptureError, type CaptureEvent } from '../shared/voiceCapture'

type Subscription = { id: string; runtimeId: string; connectionId?: string }
type Probe = (
  runtimeId: string, isCurrent: () => boolean, accepted: (connectionId: string) => boolean
) => Promise<void>

export class SiteVoice {
  private subscription: Subscription | null = null
  private capture: { id: string; subscription: Subscription } | null = null

  constructor(
    private readonly send: (event: SiteVoiceEvent) => void,
    private readonly revoke: (runtimeId: string, subscriptionId: string) => void,
    private readonly cloudCapture?: (event: CaptureEvent, subscriptionId: string) => void
  ) {}

  async enable(id: string, probe: Probe, isPageCurrent: () => boolean): Promise<VoiceEnableResult> {
    this.invalidate()
    const subscription: Subscription = { id, runtimeId: randomUUID() }
    this.subscription = subscription
    const isCurrent = () => this.subscription === subscription && isPageCurrent()
    const cancelled = { ok: false, stage: 'host', message: '语音订阅已取消' } as const
    try {
      await probe(subscription.runtimeId, isCurrent, (connectionId) => {
        if (!isCurrent()) return false
        subscription.connectionId = connectionId
        return true
      })
    } catch (error) {
      const wasCurrent = isCurrent()
      if (this.subscription === subscription) this.invalidate()
      if (!wasCurrent) return cancelled
      return error instanceof VoiceCaptureError
        ? { ok: false, stage: error.stage, message: error.message }
        : { ok: false, stage: 'runtime', message: '语音 Runtime 检查失败' }
    }
    if (isCurrent() && subscription.connectionId) return { ok: true }
    if (this.subscription === subscription) this.invalidate()
    return cancelled
  }

  disable(id: string): void {
    if (this.subscription?.id === id) this.invalidate()
  }

  invalidate(message?: string): void {
    const subscription = this.subscription
    this.subscription = null
    this.capture = null
    if (subscription) {
      this.revoke(subscription.runtimeId, subscription.id)
      if (message) this.send({ type: 'disabled', subscriptionId: subscription.id, message })
    }
  }

  handleStatus(status: AssistantDeviceState): void {
    const subscription = this.subscription
    if (!subscription) return
    if (status.state !== 'connected' || (subscription.connectionId && (status.connectionId !== subscription.connectionId || status.voiceActive === false))) {
      this.invalidate(status.error ?? '语音外设已断开')
    }
  }

  handleCapture(event: CaptureEvent): void {
    const subscription = this.subscription
    if (!subscription?.connectionId || event.connectionId !== subscription.connectionId
        || event.subscriptionId !== subscription.runtimeId) return
    if (event.event === 'capture-started') {
      this.capture = { id: event.captureId, subscription }
      return
    }
    if (this.capture?.id !== event.captureId || this.capture.subscription !== subscription) return
    if (this.cloudCapture) {
      this.cloudCapture(event, subscription.id)
      if (event.event === 'capture-failed' || event.event === 'capture-revoked' || event.event === 'capture-completed') this.capture = null
      return
    }
    this.capture = null
    if (event.event === 'transcript') {
      this.send({ type: 'transcript', subscriptionId: subscription.id, captureId: event.captureId, text: event.text })
    }
  }
}

export function parseSiteAssistantUrl(value: string | undefined): URL | null {
  if (!value) return null
  try {
    const url = new URL(value)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
      && !url.username && !url.password && /^\/assistant\/?$/.test(url.pathname)
      ? url : null
  } catch {
    return null
  }
}

export function sameSiteOrigin(configured: URL, candidate: string): boolean {
  try { return new URL(candidate).origin === configured.origin } catch { return false }
}

export function isSiteAssistantPage(configured: URL, candidate: string): boolean {
  try {
    const url = new URL(candidate)
    return url.origin === configured.origin && url.pathname.replace(/\/$/, '') === configured.pathname.replace(/\/$/, '')
  } catch {
    return false
  }
}
