import { describe, expect, test } from 'vitest'

import type { SiteVoiceEvent } from '../shared/assistant'
import { isSiteAssistantPage, parseSiteAssistantUrl, sameSiteOrigin, SiteVoice } from './siteVoice'

const connectionId = 'link-1'
const pageCurrent = () => true

function siteVoice() {
  const events: SiteVoiceEvent[] = []
  const revoked: string[] = []
  const voice = new SiteVoice((event) => events.push(event), (runtimeId) => revoked.push(runtimeId))
  async function enable(id: string) {
    let runtimeId = ''
    await expect(voice.enable(id, async (next, isCurrent, accepted) => {
      runtimeId = next
      expect(isCurrent()).toBe(true)
      expect(accepted(connectionId)).toBe(true)
    }, pageCurrent)).resolves.toEqual({ ok: true })
    return runtimeId
  }
  return { events, revoked, voice, enable }
}

describe('site voice bridge', () => {
  test('only delivers recordings that start under the same live subscription and connection', async () => {
    const { events, revoked, voice, enable } = siteVoice()
    voice.handleCapture({ event: 'capture-started', captureId: 'before', connectionId, subscriptionId: 'none' })
    const a = await enable('A')
    voice.handleCapture({ event: 'transcript', captureId: 'before', connectionId, subscriptionId: a, text: '未授权的录音' })
    voice.handleCapture({ event: 'capture-started', captureId: 'during-A', connectionId, subscriptionId: a })
    const b = await enable('B')
    expect(revoked).toEqual([a])
    voice.disable('A')
    voice.handleCapture({ event: 'transcript', captureId: 'during-A', connectionId, subscriptionId: a, text: '旧会话录音' })
    voice.handleCapture({ event: 'capture-started', captureId: 'during-B', connectionId, subscriptionId: b })
    voice.handleCapture({ event: 'transcript', captureId: 'during-B', connectionId: 'old-link', subscriptionId: b, text: '旧连接录音' })
    voice.handleCapture({ event: 'transcript', captureId: 'during-B', connectionId, subscriptionId: a, text: '旧订阅录音' })
    voice.handleCapture({ event: 'transcript', captureId: 'during-B', connectionId, subscriptionId: b, text: '当前录音' })
    expect(events).toEqual([{ type: 'transcript', subscriptionId: 'B', captureId: 'during-B', text: '当前录音' }])
  })

  test('revokes a pending enable and cannot attach its late response to a replacement', async () => {
    const { events, revoked, voice, enable } = siteVoice()
    let receiveAck!: () => void
    let oldRuntimeId = ''
    const enabling = voice.enable('A', (runtimeId, isCurrent, accepted) => new Promise<void>((resolve) => {
      oldRuntimeId = runtimeId
      receiveAck = () => {
        expect(isCurrent()).toBe(false)
        expect(accepted(connectionId)).toBe(false)
        resolve()
      }
    }), pageCurrent)
    voice.disable('A')
    expect(revoked).toEqual([oldRuntimeId])
    const replacement = await enable('B')
    receiveAck()
    await expect(enabling).resolves.toMatchObject({ ok: false, stage: 'host' })
    voice.handleCapture({ event: 'capture-started', captureId: 'old', connectionId, subscriptionId: oldRuntimeId })
    voice.handleCapture({ event: 'transcript', captureId: 'old', connectionId, subscriptionId: oldRuntimeId, text: '旧录音' })
    voice.handleStatus({ state: 'disconnected' })
    expect(revoked).toEqual([oldRuntimeId, replacement])
    expect(events).toEqual([{ type: 'disabled', subscriptionId: 'B', message: '语音外设已断开' }])
  })

  test('rejects the probe if its original page has changed, even before cleanup IPC', async () => {
    const { revoked, voice } = siteVoice()
    let current = true
    let runtimeId = ''
    const enabling = voice.enable('A', async (id, isCurrent, accepted) => {
      runtimeId = id
      current = false
      expect(isCurrent()).toBe(false)
      expect(accepted(connectionId)).toBe(false)
    }, () => current)
    await expect(enabling).resolves.toMatchObject({ ok: false, stage: 'host' })
    expect(revoked).toEqual([runtimeId])
  })

  test('reports an unexpected input revocation without conflating it with media disconnect', async () => {
    const { voice, events, revoked, enable } = siteVoice()
    const runtimeId = await enable('page')
    voice.handleStatus({ state: 'connected', connectionId, voiceActive: false })
    expect(revoked).toEqual([runtimeId])
    expect(events).toEqual([{ type: 'disabled', subscriptionId: 'page', message: '语音外设已断开' }])
  })

  test('restricts the bridge to the configured assistant path and exact origin', () => {
    const config = parseSiteAssistantUrl('http://127.0.0.1:5183/assistant')!
    expect(config).not.toBeNull()
    expect(isSiteAssistantPage(config, `${config.href}?session=abc`)).toBe(true)
    expect(sameSiteOrigin(config, 'http://127.0.0.1:5183/auth')).toBe(true)
    expect(isSiteAssistantPage(config, 'http://127.0.0.1:5183/auth')).toBe(false)
    expect(isSiteAssistantPage(config, 'http://127.0.0.1:5184/assistant')).toBe(false)
    expect(parseSiteAssistantUrl('http://example.com/assistant')).toBeNull()
    expect(parseSiteAssistantUrl('https://example.org:password@example.com/assistant')).toBeNull()
  })

  test('cloud mode exports only capture events under the live runtime subscription; first PCM stays distinct', async () => {
    const legacy: SiteVoiceEvent[] = []
    const cloud: Array<{ event: string; subscriptionId: string }> = []
    const voice = new SiteVoice(event => legacy.push(event), () => {}, (event, subscriptionId) => cloud.push({ event: event.event, subscriptionId }))
    let runtimeId = ''
    await voice.enable('page', async (id, _current, accepted) => { runtimeId = id; accepted(connectionId) }, () => true)
    const capture = { captureId: 'capture', connectionId, subscriptionId: runtimeId }
    voice.handleCapture({ ...capture, event: 'capture-started' })
    expect(cloud).toEqual([])
    voice.handleCapture({ ...capture, event: 'capture.audio-first', subscriptionId: 'stale' })
    voice.handleCapture({ ...capture, event: 'capture.audio-first' })
    voice.handleCapture({ ...capture, event: 'capture.pcm', pcm: 'AAAA', sequence: 0 })
    voice.handleCapture({ ...capture, event: 'capture.input-ended' })
    voice.handleCapture({ ...capture, event: 'capture-completed' })
    voice.handleCapture({ ...capture, event: 'transcript', text: '不得重复提交' })
    expect(cloud).toEqual(['capture.audio-first', 'capture.pcm', 'capture.input-ended', 'capture-completed'].map(event => ({ event, subscriptionId: 'page' })))
    expect(legacy).toEqual([])
    voice.disable('page')
    voice.handleCapture({ ...capture, event: 'capture.audio-first' })
    expect(cloud).toHaveLength(4)
  })
})
