import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  formatCycleStopVersion,
  formatDiagnosticsAppVersion,
  normalizeCycleStopBuildNumber,
  resolveDesktopVersionPlatform
} from './buildIdentity'
import { buildSanitizedClientContext } from '../main/diagnosticsBundle'
import { AvatarSystemSheet } from '../renderer/src/components/workbench/AvatarSystemSheet'
import { AboutCreditsContent } from '../renderer/src/components/openPacks/AboutCreditsModal'

describe('formatCycleStopVersion & build number normalization (Diana CS-VERSION-BUILD-2026-12-31)', () => {
  it('formats full, compact, and copyable strings with a valid build number', () => {
    expect(formatCycleStopVersion('0.9.0', '903', { format: 'full' })).toBe('CycleStop v0.9.0 (903)')
    expect(formatCycleStopVersion('0.9.0', '903', { format: 'compact' })).toBe('v0.9.0 (903)')
    expect(formatCycleStopVersion('0.9.0', '903', { format: 'copyable', platform: 'darwin' })).toBe(
      'CycleStop v0.9.0 (903) · macOS'
    )
    expect(formatCycleStopVersion('0.9.0', 903, { format: 'copyable', platform: 'win32' })).toBe(
      'CycleStop v0.9.0 (903) · Windows'
    )
    expect(formatCycleStopVersion('v0.9.0', ' 903 ', { format: 'full' })).toBe('CycleStop v0.9.0 (903)')
  })

  it('gracefully degrades when build is empty, "0", 0, invalid, or showBuild is false (never empty parens)', () => {
    const invalidBuilds: Array<string | number | null | undefined> = [
      '',
      '   ',
      '0',
      0,
      -1,
      null,
      undefined,
      '903 bad space',
      'a'.repeat(33),
      '903/beta'
    ]
    for (const build of invalidBuilds) {
      expect(normalizeCycleStopBuildNumber(build)).toBeNull()
      const full = formatCycleStopVersion('0.9.0', build, { format: 'full' })
      const compact = formatCycleStopVersion('0.9.0', build, { format: 'compact' })
      const copyable = formatCycleStopVersion('0.9.0', build, { format: 'copyable', platform: 'darwin' })
      expect(full).toBe('CycleStop v0.9.0')
      expect(compact).toBe('v0.9.0')
      expect(copyable).toBe('CycleStop v0.9.0 · macOS')
      expect(full).not.toContain('()')
      expect(full).not.toContain('(0)')
    }

    expect(formatCycleStopVersion('0.9.0', '903', { format: 'full', showBuild: false })).toBe('CycleStop v0.9.0')
    expect(formatCycleStopVersion('0.9.0', '903', { format: 'compact', showBuild: false })).toBe('v0.9.0')
    expect(
      formatCycleStopVersion('0.9.0', '903', { format: 'copyable', platform: 'macOS', showBuild: false })
    ).toBe('CycleStop v0.9.0 · macOS')
  })

  it('maps desktop and mobile platform labels consistently', () => {
    expect(resolveDesktopVersionPlatform('darwin')).toBe('macOS')
    expect(resolveDesktopVersionPlatform('win32')).toBe('Windows')
    expect(resolveDesktopVersionPlatform('iPadOS')).toBe('iPadOS')
    expect(resolveDesktopVersionPlatform('Android')).toBe('Android')
    expect(resolveDesktopVersionPlatform('linux')).toBe('Linux')
  })

  it('formats diagnostics clientContext.appVersion and optional buildNumber cleanly', () => {
    expect(formatDiagnosticsAppVersion('0.9.0', '903')).toBe('0.9.0 (903)')
    expect(formatDiagnosticsAppVersion('0.9.0', '')).toBe('0.9.0')
    expect(formatDiagnosticsAppVersion('0.9.0', '0')).toBe('0.9.0')

    const withBuild = buildSanitizedClientContext({
      appVersion: '0.9.0',
      buildNumber: '903',
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '24.1.0',
      snapshot: null,
      bindings: null
    })
    expect(withBuild.appVersion).toBe('0.9.0 (903)')
    expect(withBuild.buildNumber).toBe('903')

    const withoutBuild = buildSanitizedClientContext({
      appVersion: '0.9.0',
      buildNumber: null,
      platform: 'win32',
      arch: 'x64',
      osRelease: '10.0.22631',
      snapshot: null,
      bindings: null
    })
    expect(withoutBuild.appVersion).toBe('0.9.0')
    expect('buildNumber' in withoutBuild).toBe(false)
  })

  it('renders build number in AvatarSystemSheet footer and AboutCreditsContent with accessible copy button', () => {
    const account = {
      scope: 'guest',
      identity: { status: 'signed_out', epoch: 1, user: null, offlineAccountHint: null },
      profile: { ftpWatts: 220, weightKg: 68, maxHrBpm: 190 },
      preferences: {}
    } as never

    const withBuildHtml = renderToStaticMarkup(
      createElement(AvatarSystemSheet, {
        open: true,
        account,
        online: true,
        rideOrCountdownLocked: false,
        pendingUploadCount: 0,
        updateState: null,
        appVersion: '0.9.0',
        buildNumber: '903',
        platform: 'darwin',
        onClose: () => undefined,
        onLogin: () => undefined,
        onRefreshIdentity: () => undefined,
        onLogout: () => undefined,
        onOpenNicknameEdit: () => undefined,
        onOpenRiderGarage: () => undefined,
        onOpenMeSubpage: () => undefined,
        onOpenLocalHistory: () => undefined,
        onOpenSettings: () => undefined,
        onOpenUpdateSettings: () => undefined,
        onOpenFeedback: () => undefined
      })
    )
    expect(withBuildHtml).toContain('aria-label="复制版本号 CycleStop v0.9.0 (903)"')
    expect(withBuildHtml).toContain('v0.9.0 (903)')

    const noBuildHtml = renderToStaticMarkup(
      createElement(AvatarSystemSheet, {
        open: true,
        account,
        online: true,
        rideOrCountdownLocked: false,
        pendingUploadCount: 0,
        updateState: null,
        appVersion: '0.9.0',
        buildNumber: null,
        platform: 'darwin',
        onClose: () => undefined,
        onLogin: () => undefined,
        onRefreshIdentity: () => undefined,
        onLogout: () => undefined,
        onOpenNicknameEdit: () => undefined,
        onOpenRiderGarage: () => undefined,
        onOpenMeSubpage: () => undefined,
        onOpenLocalHistory: () => undefined,
        onOpenSettings: () => undefined,
        onOpenUpdateSettings: () => undefined,
        onOpenFeedback: () => undefined
      })
    )
    expect(noBuildHtml).toContain('aria-label="复制版本号 CycleStop v0.9.0"')
    expect(noBuildHtml).not.toContain('()')

    const mockOpenPacks = {
      mode: 'demo',
      loaded: { allVerified: [] },
      thirdPartyNoticesText: 'CycleStop Open Core Notices',
      thirdPartyNoticesSource: 'open-packs/THIRD_PARTY_NOTICES.generated.txt'
    } as never
    const aboutHtml = renderToStaticMarkup(
      createElement(AboutCreditsContent, {
        openPacks: mockOpenPacks,
        appVersion: '0.9.0',
        buildNumber: '903',
        platform: 'darwin'
      })
    )
    expect(aboutHtml).toContain('CycleStop v0.9.0 (903)')
    expect(aboutHtml).toContain('data-testid="about-credits-version-btn"')
  })
})
