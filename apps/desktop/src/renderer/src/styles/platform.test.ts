import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  initDesktopPlatform,
  isWindowsDesktopPlatform,
  resolveDesktopPlatform
} from './platform'

describe('desktop platform detection and root data-platform attribute', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('resolves platform from bridge first and falls back to navigator.platform', () => {
    expect(resolveDesktopPlatform('win32', 'MacIntel')).toBe('win32')
    expect(resolveDesktopPlatform('darwin', 'Win32')).toBe('darwin')
    expect(resolveDesktopPlatform(undefined, 'Win32')).toBe('win32')
    expect(resolveDesktopPlatform(undefined, 'MacIntel')).toBe('darwin')
  })

  it('writes document.documentElement.dataset.platform on initDesktopPlatform and exposes isWindowsDesktopPlatform', () => {
    const dataset: Record<string, string> = {}
    vi.stubGlobal('document', { documentElement: { dataset } })

    expect(initDesktopPlatform('win32')).toBe('win32')
    expect(dataset.platform).toBe('win32')
    expect(isWindowsDesktopPlatform()).toBe(true)

    expect(initDesktopPlatform('darwin')).toBe('darwin')
    expect(dataset.platform).toBe('darwin')
    expect(isWindowsDesktopPlatform()).toBe(false)
  })

  it('handles non-DOM environments safely', () => {
    vi.stubGlobal('document', undefined)
    vi.stubGlobal('window', undefined)
    vi.stubGlobal('navigator', { platform: 'Win32' })
    expect(initDesktopPlatform()).toBe('win32')
    expect(isWindowsDesktopPlatform()).toBe(true)
  })
})

describe('Windows ClearType typography and glass-degradation CSS invariants', () => {
  const rendererRoot = resolve(import.meta.dirname, '..')

  it('scopes ClearType font overrides and font-synthesis-weight: none strictly under :root[data-platform="win32"]', () => {
    const stylesCss = readFileSync(resolve(rendererRoot, 'styles.css'), 'utf8')
    const winBlockMatch = stylesCss.match(/:root\[data-platform="win32"\]\s*\{([^}]+)\}/)
    expect(winBlockMatch).toBeTruthy()
    const winBlock = winBlockMatch![1]
    expect(winBlock).toContain('--cs-font-sans: "Segoe UI", "Microsoft YaHei UI"')
    expect(winBlock).toContain('--cs-font-body: "Microsoft YaHei UI", "Segoe UI"')
    expect(winBlock).toContain('--cs-font-metric: "CycleStop Shell Inter", "Segoe UI"')
    expect(winBlock).toContain('font-synthesis-weight: none;')
  })

  it('degrades static text glass cards to solid var(--cs-card) under :root[data-platform="win32"] without altering macOS defaults', () => {
    const workbenchCss = readFileSync(resolve(rendererRoot, 'components/workbench/workbench.css'), 'utf8')
    const shellCss = readFileSync(resolve(rendererRoot, 'components/workbench/shell6ch.css'), 'utf8')
    const plazaCss = readFileSync(resolve(rendererRoot, 'components/workbench/coursePlaza.css'), 'utf8')
    const minimalCss = readFileSync(resolve(rendererRoot, 'activity/MinimalBikeComputer.css'), 'utf8')

    expect(workbenchCss).toContain(':root[data-platform="win32"] .wb-glass-card')
    expect(workbenchCss).toContain(':root[data-platform="win32"] .wb-assistant-card')
    expect(shellCss).toContain(':root[data-platform="win32"] .cs-today-slide')
    expect(shellCss).toContain(':root[data-platform="win32"] .cs-week-strip')
    expect(plazaCss).toContain(':root[data-platform="win32"] .cp-wing-card')
    expect(plazaCss).toContain(':root[data-platform="win32"] .cp-focus-dock')
    expect(minimalCss).toContain(':root[data-platform="win32"] .minimal-quick-bar')
  })

  it('eliminates unsupported synthetic bold weights and fractional pixel font sizes across desktop renderer CSS', () => {
    const cssFiles = [
      'styles.css',
      'ActivityPage.css',
      'activity/MinimalBikeComputer.css',
      'components/workbench/workbench.css',
      'components/workbench/shell6ch.css',
      'components/workbench/coursePlaza.css'
    ]
    for (const rel of cssFiles) {
      const css = readFileSync(resolve(rendererRoot, rel), 'utf8')
      expect(css, `${rel} should not use unsupported synthetic bold weights`).not.toMatch(
        /font-weight:\s*(550|650|750|760|780|800|850|900)\b/
      )
      expect(css, `${rel} should not use fractional px font sizes`).not.toMatch(
        /font-size:\s*\d+\.\d+px\b/
      )
    }
  })
})
