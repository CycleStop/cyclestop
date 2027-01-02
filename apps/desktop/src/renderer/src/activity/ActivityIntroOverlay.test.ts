import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  ActivityIntroOverlay,
  DefaultLoadingVisualShell,
  shouldRevealIntro,
  type LoadingVisualShellProps
} from './ActivityIntroOverlay'
import {
  predictLoadExpectation,
  resolveLoadingStateMachine,
  type LoadingStatusMessage
} from '../../../shared/loadingProtocol'

describe('ActivityIntroOverlay: Build 904 zero-video, zero-blur & 4-stage state machine', () => {
  it('DefaultLoadingVisualShell renders zero <video>, uses scaleX progress, and shows 15s minimal escape hatch', () => {
    const status: LoadingStatusMessage = {
      type: 'loading_status',
      generation: 1,
      stage: 'pipeline_compile',
      stageProgress: 0.5,
      overallProgress: 0.68,
      labelZh: '正在预编译沿途光影 · 50%',
      elapsedMs: 15_200
    }
    const expectation = predictLoadExpectation({
      sceneComplexity: 'heavy',
      cacheWarmth: 'cold',
      isMobile: false,
      hasHeavyVisuals: true
    })
    const html = renderToStaticMarkup(
      createElement(DefaultLoadingVisualShell, {
        variant: 'default',
        phase: 'phase3_briefing',
        expectedLoadTier: expectation.expectedLoadTier,
        expectation,
        loadingStatus: status,
        displayProgress: 0.68,
        elapsedMs: 15_200,
        revealing: false,
        showProgressBar: true,
        showRouteBriefing: true,
        showMinimalEscape: true,
        mode: 'outdoor',
        badge: 'OUTDOOR SEGMENT · 虚拟赛道',
        title: '短坡测试',
        subtitle: '正在准备场景',
        posterUrl: '/still.webp',
        routeBrief: { distanceText: '2.4 km', elevationGainText: '140 m', avgGradeText: '5.8%' },
        onSwitchToMinimal: vi.fn()
      })
    )

    expect(html).not.toContain('<video')
    expect(html).toContain('activity-intro__still')
    expect(html).toContain('scaleX(0.6800)')
    expect(html).toContain('正在预编译沿途光影')
    expect(html).not.toContain('正在预编译沿途光影 · 50%')
    expect(html).toContain('68%')
    expect(html).toContain('loading-route-briefing')
    expect(html).toContain('loading-minimal-escape')
    expect(html).toContain('切换极简视图')
  })

  it('never force-reveals at 8.5s or 20s when sceneReady is false, and only reveals once sceneReady && activityMounted', () => {
    expect(shouldRevealIntro(8_500, 'standard', true, false)).toBe(false)
    expect(shouldRevealIntro(12_000, 'cold_heavy', true, false)).toBe(false)
    expect(shouldRevealIntro(20_000, 'standard', true, false)).toBe(false)
    expect(shouldRevealIntro(400, 'fast', true, true)).toBe(false)
    expect(shouldRevealIntro(700, 'fast', true, true)).toBe(true)
    expect(shouldRevealIntro(5_000, 'standard', false, true)).toBe(false)

    const coldEarlyBriefing = resolveLoadingStateMachine({
      elapsedMs: 3_600,
      expectedLoadTier: 'cold_heavy',
      activityMounted: true,
      sceneReady: false
    })
    expect(coldEarlyBriefing.phase).toBe('phase3_briefing')
    expect(coldEarlyBriefing.showRouteBriefing).toBe(true)
    expect(coldEarlyBriefing.showMinimalEscape).toBe(false)
    expect(coldEarlyBriefing.canRevealNow).toBe(false)
  })

  it('supports pluggable visualShell and variant slot for Diana A/B/C skins', () => {
    const captured: LoadingVisualShellProps[] = []
    function VariantCShell(props: LoadingVisualShellProps) {
      captured.push(props)
      return createElement('div', {
        'data-testid': 'variant-c-shell',
        'data-variant': props.variant,
        'data-tier': props.expectedLoadTier
      })
    }

    const html = renderToStaticMarkup(
      createElement(ActivityIntroOverlay, {
        segment: null,
        title: '阈值课程',
        subtitle: 'ERG',
        activityMounted: true,
        sceneReady: false,
        visualVariant: 'variant_c',
        visualShell: VariantCShell,
        expectation: predictLoadExpectation({ sceneComplexity: 'light', cacheWarmth: 'warm', isMobile: false }),
        onDismiss: vi.fn()
      })
    )

    expect(html).toContain('data-testid="variant-c-shell"')
    expect(html).toContain('data-variant="variant_c"')
    expect(html).toContain('data-tier="fast"')
    expect(captured).toHaveLength(1)
    expect(captured[0].revealing).toBe(false)
  })

  it('ActivityIntroOverlay.css disables backdrop-filter blur and animates compositor transform only', () => {
    const cssPath = resolve(import.meta.dirname, 'ActivityIntroOverlay.css')
    const css = readFileSync(cssPath, 'utf8')
    expect(css).toContain('backdrop-filter: none')
    expect(css).toContain('-webkit-backdrop-filter: none')
    expect(css).toContain('scale3d(1.035')
    expect(css).toContain('scaleY(0)')
    expect(css).not.toContain('backdrop-filter: blur(')
    const keyframeBlocks = css.match(/@keyframes\s+[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g) ?? []
    expect(keyframeBlocks.length).toBeGreaterThanOrEqual(3)
    for (const block of keyframeBlocks) {
      expect(block).not.toMatch(/\b(?:width|height|top|left)\s*:/i)
    }
  })

  it('Option A Cinema Letterbox separates Official single-still track and Public procedural ink-mountain track with settings coexistence', () => {
    const expectation = predictLoadExpectation({ sceneComplexity: 'medium', cacheWarmth: 'warm', isMobile: false })
    const publicHtml = renderToStaticMarkup(
      createElement(DefaultLoadingVisualShell, {
        variant: 'variant_a',
        phase: 'phase2_progress',
        expectedLoadTier: expectation.expectedLoadTier,
        expectation,
        loadingStatus: {
          type: 'loading_status',
          generation: 1,
          stage: 'materials_and_batch',
          stageProgress: 0.4,
          overallProgress: 0.45,
          labelZh: '正在装配沿途植被与静态场景',
          elapsedMs: 3_200
        },
        displayProgress: 0.45,
        elapsedMs: 3_200,
        revealing: false,
        showProgressBar: true,
        showRouteBriefing: false,
        showMinimalEscape: false,
        mode: 'outdoor',
        packMode: 'demo',
        settingsOpen: true,
        badge: 'OUTDOOR SEGMENT · 虚拟赛道',
        title: '示范爬坡',
        subtitle: '公开开源轨纯程序化东方水墨层峦',
        posterUrl: '/should-not-load-in-demo.webp',
        routeBrief: { distanceText: '2.4 km', elevationGainText: '+140 m' }
      })
    )
    expect(publicHtml).toContain('data-loading-track="public"')
    expect(publicHtml).toContain('loading-public-ink-backdrop')
    expect(publicHtml).toContain('loading-cinema-bar-top')
    expect(publicHtml).toContain('loading-cinema-bar-bottom')
    expect(publicHtml).toContain('data-settings-open="true"')
    expect(publicHtml).not.toContain('<img')
    expect(publicHtml).not.toContain('<video')
  })
})
