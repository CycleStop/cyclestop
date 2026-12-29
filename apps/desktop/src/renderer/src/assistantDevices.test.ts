import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'

import type { AssistantDeviceState } from '../../shared/assistant'
import { VoiceDeviceResults } from './App'
import type { AssistantDevices } from './assistantDevices'

function render(status: AssistantDeviceState, overrides: Partial<AssistantDevices> = {}, blocked = false) {
  const assistant: AssistantDevices = {
    status, devices: [], binding: null, scanStatus: 'failed', operation: null, error: null,
    discover: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), openAssistant: vi.fn(), ...overrides
  }
  return renderToStaticMarkup(createElement(VoiceDeviceResults, { assistant, blocked }))
}

describe('语音设备扫描错误展示', () => {
  test.each(['无法启动语音 Runtime', '语音 Runtime 启动超时', '语音外设操作失败'])(
    '保留 Main 提供的安全原因：%s', (error) => {
      const html = render({ state: 'error', error })
      expect(html).toContain('语音外设扫描失败')
      expect(html).toContain(`<p class="device-result-error" role="status">${error}</p>`)
      expect(html).not.toContain('语音外设连接异常')
    }
  )

  test.each([undefined, ''])('缺少原因时保留通用提示', (error) => {
    expect(render({ state: 'error', error })).toContain('语音外设连接异常')
  })

  test('保留当前操作错误的优先级', () => {
    const html = render({ state: 'error', error: '无法启动语音 Runtime' }, { error: '连接语音外设失败' })
    expect(html).toContain('连接语音外设失败')
    expect(html).not.toContain('无法启动语音 Runtime')
  })

  test.each(['scanning', 'completed'] as const)('重试恢复到 %s 时不显示过期错误', (scanStatus) => {
    const html = render({ state: 'disconnected', error: '无法启动语音 Runtime' }, { scanStatus })
    expect(html).not.toContain('无法启动语音 Runtime')
    expect(html).not.toContain('device-result-error')
    expect(html).toContain(scanStatus === 'scanning' ? '搜索中' : '未发现设备')
  })
})

test('distinguishes a connected voice device from active voice when its binding was not saved', () => {
  const status: AssistantDeviceState = { state: 'connected', id: 'voice', label: 'VOICE', voiceActive: false }
  expect(render(status, { error: '未能保存语音外设绑定' })).toContain('未能保存语音外设绑定')
  expect(render(status)).toContain('已连接')
  expect(render(status)).not.toContain('已激活')
  expect(render({ ...status, voiceActive: true })).toContain('已激活')
})

test('active training preserves voice status but disables rebind and disconnect', () => {
  const html = render({ state: 'connected', id: 'voice', label: 'VOICE', voiceActive: false }, {
    devices: [{ id: 'other', label: 'VOICE 备用' }]
  }, true)
  expect(html).toContain('已连接')
  expect(html).toMatch(/<button[^>]*disabled[^>]*>断开/)
  expect(html).toMatch(/<button[^>]*disabled[^>]*>连接/)
})
