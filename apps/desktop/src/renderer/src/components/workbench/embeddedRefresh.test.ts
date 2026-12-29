import { describe, expect, it } from 'vitest'
import type { EmbeddedWebStatus } from '../../../../shared/contracts'
import {
  decideTrainingRefreshOnShow,
  decideTrainingRefreshOnUpload,
  isEmbeddedRefreshShortcut,
  shouldShowEmbeddedRefreshButton,
  type EmbeddedTarget
} from './embeddedRefresh'

describe('embedded training auto-refresh decisions', () => {
  it('reloads immediately when a FIT upload finishes while training view is actively mounted', () => {
    expect(
      decideTrainingRefreshOnUpload({
        activeTab: 'training',
        online: true,
        embeddedBlocked: false,
        embeddedStatus: { state: 'ready', tab: 'training' }
      })
    ).toBe('reload_now')

    expect(
      decideTrainingRefreshOnUpload({
        activeTab: 'training',
        online: true,
        embeddedBlocked: false,
        embeddedStatus: { state: 'loading', tab: 'training' }
      })
    ).toBe('reload_now')
  })

  it('marks pending instead of reloading immediately when not on mounted training tab', () => {
    expect(
      decideTrainingRefreshOnUpload({
        activeTab: 'home',
        online: true,
        embeddedBlocked: false,
        embeddedStatus: { state: 'ready', tab: 'training' }
      })
    ).toBe('mark_pending')

    expect(
      decideTrainingRefreshOnUpload({
        activeTab: 'training',
        online: true,
        embeddedBlocked: true, // e.g., RideResultView is still displayed
        embeddedStatus: { state: 'ready', tab: 'training' }
      })
    ).toBe('mark_pending')

    expect(
      decideTrainingRefreshOnUpload({
        activeTab: 'training',
        online: false,
        embeddedBlocked: false,
        embeddedStatus: { state: 'ready', tab: 'training' }
      })
    ).toBe('mark_pending')

    expect(
      decideTrainingRefreshOnUpload({
        activeTab: 'training',
        online: true,
        embeddedBlocked: false,
        embeddedStatus: { state: 'offline', tab: 'training' }
      })
    ).toBe('mark_pending')
  })

  it('reloads cached training tab once after pending upload and never loops on subsequent visits', () => {
    let pendingRefresh = true
    const prevTarget: EmbeddedTarget = { tab: 'training', subPath: undefined }
    const prevStatus: EmbeddedWebStatus = { state: 'ready', tab: 'training' }

    // Switching to another embedded tab (assistant) keeps the pending flag intact
    const visitAssistant = decideTrainingRefreshOnShow({
      pendingRefresh,
      activeTab: 'assistant',
      subPath: undefined,
      prevTarget,
      prevStatus
    })
    expect(visitAssistant).toEqual({ consumePending: false, shouldReload: false })

    // Returning to cached training tab consumes pending flag and triggers a single reload()
    const firstReturn = decideTrainingRefreshOnShow({
      pendingRefresh,
      activeTab: 'training',
      subPath: undefined,
      prevTarget,
      prevStatus
    })
    expect(firstReturn).toEqual({ consumePending: true, shouldReload: true })
    if (firstReturn.consumePending) pendingRefresh = false

    // Visiting training again without another upload does NOT reload (zero loops)
    const secondReturn = decideTrainingRefreshOnShow({
      pendingRefresh,
      activeTab: 'training',
      subPath: undefined,
      prevTarget,
      prevStatus
    })
    expect(secondReturn).toEqual({ consumePending: false, shouldReload: false })
  })

  it('consumes pending flag without redundant reload when show() already navigates fresh', () => {
    // 1. Navigating directly to a newly uploaded activity detail subPath
    expect(
      decideTrainingRefreshOnShow({
        pendingRefresh: true,
        activeTab: 'training',
        subPath: '/performance/activity?activityId=123',
        prevTarget: { tab: 'training', subPath: undefined },
        prevStatus: { state: 'ready', tab: 'training' }
      })
    ).toEqual({ consumePending: true, shouldReload: false })

    // 2. Coming from another embedded tab (assistant -> training)
    expect(
      decideTrainingRefreshOnShow({
        pendingRefresh: true,
        activeTab: 'training',
        subPath: undefined,
        prevTarget: { tab: 'assistant', subPath: undefined },
        prevStatus: { state: 'ready', tab: 'assistant' }
      })
    ).toEqual({ consumePending: true, shouldReload: false })

    // 3. First load from idle or recovery from offline/error
    for (const state of ['idle', 'offline', 'error'] as const) {
      expect(
        decideTrainingRefreshOnShow({
          pendingRefresh: true,
          activeTab: 'training',
          subPath: undefined,
          prevTarget: { tab: 'training', subPath: undefined },
          prevStatus: { state, tab: state === 'idle' ? null : 'training' }
        })
      ).toEqual({ consumePending: true, shouldReload: false })
    }
  })

  it('matches Cmd+R / Ctrl+R shortcut strictly without extra modifiers', () => {
    expect(isEmbeddedRefreshShortcut({ key: 'r', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBe(true)
    expect(isEmbeddedRefreshShortcut({ key: 'R', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false })).toBe(true)
    expect(isEmbeddedRefreshShortcut({ key: 'r', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false)
    expect(isEmbeddedRefreshShortcut({ key: 'r', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false })).toBe(false)
    expect(isEmbeddedRefreshShortcut({ key: 'r', metaKey: false, ctrlKey: true, shiftKey: false, altKey: true })).toBe(false)
    expect(isEmbeddedRefreshShortcut({ key: 't', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false })).toBe(false)
  })

  it('shows embedded refresh button only on enabled embedded tabs outside ride/result overlays', () => {
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'training', isActivityActive: false, showResult: false })).toBe(true)
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'assistant', isActivityActive: false, showResult: false })).toBe(false)
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'me', isActivityActive: false, showResult: false })).toBe(true)
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'home', isActivityActive: false, showResult: false })).toBe(false)
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'course', isActivityActive: false, showResult: false })).toBe(false)
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'training', isActivityActive: true, showResult: false })).toBe(false)
    expect(shouldShowEmbeddedRefreshButton({ activeTab: 'training', isActivityActive: false, showResult: true })).toBe(false)
  })
})
