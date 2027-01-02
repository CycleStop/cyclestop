import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  applyDesktopTheme,
  getDesktopTheme,
  getDesktopThemeMode,
  initDesktopTheme,
  resolveDesktopTheme,
  setDesktopTheme,
  setDesktopThemeMode,
  THEME_MODE_STORAGE_KEY,
  THEME_STORAGE_KEY
} from './theme'

function createMockEnvironment() {
  const attrs = new Map<string, string>()
  const storage = new Map<string, string>()
  const documentElement = {
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      attrs.set(name, value)
    },
  }
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value)
    },
    removeItem: (key: string) => {
      storage.delete(key)
    },
  }
  return { attrs, storage, documentElement, localStorage }
}

describe('desktop Kinetic Editorial theme helper', () => {
  let env: ReturnType<typeof createMockEnvironment>

  beforeEach(() => {
    env = createMockEnvironment()
    vi.stubGlobal('document', { documentElement: env.documentElement })
    vi.stubGlobal('localStorage', env.localStorage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('defaults to light theme and sets data-cs-theme attribute on init', () => {
    expect(THEME_STORAGE_KEY).toBe('cyclestop.theme')
    expect(initDesktopTheme()).toBe('light')
    expect(env.attrs.get('data-cs-theme')).toBe('light')
    expect(getDesktopTheme()).toBe('light')
  })

  test('persists and restores dark theme across setDesktopTheme and initDesktopTheme', () => {
    expect(setDesktopTheme('dark')).toBe('dark')
    expect(env.attrs.get('data-cs-theme')).toBe('dark')
    expect(env.storage.get(THEME_STORAGE_KEY)).toBe('dark')
    expect(getDesktopTheme()).toBe('dark')

    env.attrs.clear()
    expect(initDesktopTheme()).toBe('dark')
    expect(env.attrs.get('data-cs-theme')).toBe('dark')
  })

  test('falls back to light when stored theme is invalid or storage throws', () => {
    env.storage.set(THEME_STORAGE_KEY, 'sepia')
    expect(initDesktopTheme()).toBe('light')
    expect(env.attrs.get('data-cs-theme')).toBe('light')

    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    })
    expect(() => setDesktopTheme('dark')).not.toThrow()
    expect(getDesktopTheme()).toBe('dark')
  })

  test('handles non-DOM environments safely', () => {
    vi.stubGlobal('document', undefined)
    vi.stubGlobal('localStorage', undefined)
    expect(initDesktopTheme()).toBe('light')
    expect(getDesktopTheme()).toBe('light')
    expect(setDesktopTheme('dark')).toBe('dark')
  })
})

describe('designV2Tokens.css isolation invariants', () => {
  test('declares only custom properties and color-scheme under :root and [data-cs-theme] with no global element selectors', () => {
    const cssPath = resolve(import.meta.dirname, 'designV2Tokens.css')
    const raw = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n')
    const withoutComments = raw.replace(/\/\*[\s\S]*?\*\//g, '')

    // Extract selectors before each '{'
    const selectors = [...withoutComments.matchAll(/([^{}]+)\{/g)].map(match => match[1].trim())
    expect(selectors).toEqual([
      ':root,\n[data-cs-theme="light"]',
      '[data-cs-theme="dark"]',
    ])

    // Ensure light/dark blocks declare matching color-scheme and only --cs-* custom properties otherwise
    const blocks = [...withoutComments.matchAll(/\{([^{}]*)\}/g)].map(match => match[1])
    expect(blocks.length).toBe(2)
    const expectedSchemes = ['color-scheme: light', 'color-scheme: dark']
    blocks.forEach((block, index) => {
      const declarations = block
        .split(';')
        .map(line => line.trim())
        .filter(Boolean)
      expect(declarations.length).toBeGreaterThan(20)
      expect(declarations).toContain(expectedSchemes[index])
      for (const decl of declarations) {
        expect(decl === expectedSchemes[index] || decl.startsWith('--cs-')).toBe(true)
      }
    })

    // Verify native UI color-scheme alignment (ISS-09)
    expect(raw).toContain('color-scheme: light;')
    expect(raw).toContain('color-scheme: dark;')

    // Spot-check key Light/Dark/Zone/HR tokens
    expect(raw).toContain('--cs-bg: #F6F5F0;')
    expect(raw).toContain('--cs-bg: #0F1218;')
    expect(raw).toContain('--cs-anchor: #14181F;')
    expect(raw).toContain('--cs-red: #E03A2D;')
    expect(raw).toContain('--cs-red: #E84538;')
    expect(raw).toContain('--cs-zone-1: #8C98A4;')
    expect(raw).toContain('--cs-zone-2: #2B90D9;')
    expect(raw).toContain('--cs-zone-7: #8A56C2;')
    expect(raw).toContain('--cs-hr-0: #9AA5B1;')
    expect(raw).toContain('--cs-hr-5: #E03A2D;')
    expect(raw).toContain('--cs-cockpit-bg: #0A0E14;')
  })
})

describe('native <select> popup contrast and dark-theme selector invariants (Item 314)', () => {
  test('styles.css declares solid themed option/optgroup fallback and dark scheme for legacy filter selects', () => {
    const cssPath = resolve(import.meta.dirname, '../styles.css')
    const raw = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n')

    expect(raw).toMatch(/select option,\s*select optgroup\s*\{[^}]*background-color:\s*var\(--cs-card,\s*#ffffff\);[^}]*color:\s*var\(--cs-ink,\s*#12151b\);/s)
    expect(raw).toMatch(/\.workout-filters select,\s*\.device-status__actions select\s*\{[^}]*color-scheme:\s*dark;/s)
    expect(raw).toMatch(/\.workout-filters select option,\s*\.workout-filters select optgroup,\s*\.device-status__actions select option,\s*\.device-status__actions select optgroup\s*\{[^}]*background-color:\s*#062c27;[^}]*color:\s*#e5b85f;/s)
  })

  test('SceneDebugWalkthrough.css locks dark color-scheme and charcoal option contrast on .scene-debug', () => {
    const cssPath = resolve(import.meta.dirname, '../SceneDebugWalkthrough.css')
    const raw = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n')

    expect(raw).toMatch(/\.scene-debug\s*\{[^}]*color-scheme:\s*dark;/s)
    expect(raw).toMatch(/\.scene-debug select\s*\{[^}]*color-scheme:\s*dark;/s)
    expect(raw).toMatch(/\.scene-debug select option,\s*\.scene-debug select optgroup\s*\{[^}]*background-color:\s*#141923;[^}]*color:\s*#f4f6f9;/s)
  })

  test('shell6ch.css has zero [data-theme="dark"] typos and uses [data-cs-theme="dark"]', () => {
    const cssPath = resolve(import.meta.dirname, '../components/workbench/shell6ch.css')
    const raw = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n')

    expect(raw).not.toContain('[data-theme="dark"]')
    expect(raw).not.toMatch(/\[data-theme\s*=/)
    expect(raw).toContain('[data-cs-theme="dark"] .cs-seg-dock__atmo-pill.is-tone-sky')
    expect(raw).toContain('[data-cs-theme="dark"] .cs-atmo-picker__opt.is-active.is-tone-amber .cs-atmo-picker__icon')
    expect(raw).toContain('[data-cs-theme="dark"] .cs-atmo-picker__highlight')
    expect(raw).toContain('[data-cs-theme="dark"] .cs-atmo-badge.is-tone-amber')
  })
})

describe('desktop 3-way appearance mode (system | light | dark)', () => {
  let env: ReturnType<typeof createMockEnvironment>

  beforeEach(() => {
    env = createMockEnvironment()
    vi.stubGlobal('document', { documentElement: env.documentElement })
    vi.stubGlobal('localStorage', env.localStorage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('defaults to system mode when no theme or mode is stored and resolves against OS polarity', () => {
    expect(getDesktopThemeMode()).toBe('system')
    expect(resolveDesktopTheme('system', false)).toBe('light')
    expect(resolveDesktopTheme('system', true)).toBe('dark')
    expect(resolveDesktopTheme('light', true)).toBe('light')
    expect(resolveDesktopTheme('dark', false)).toBe('dark')
  })

  test('persists themeMode separately and syncs resolved data-cs-theme attribute', () => {
    const res1 = setDesktopThemeMode('dark', false)
    expect(res1).toEqual({ mode: 'dark', theme: 'dark' })
    expect(env.storage.get(THEME_MODE_STORAGE_KEY)).toBe('dark')
    expect(env.attrs.get('data-cs-theme')).toBe('dark')

    const res2 = setDesktopThemeMode('system', true)
    expect(res2).toEqual({ mode: 'system', theme: 'dark' })
    expect(getDesktopThemeMode()).toBe('system')

    applyDesktopTheme('light')
    expect(env.attrs.get('data-cs-theme')).toBe('light')
  })

  test('falls back to legacy cyclestop.theme when cyclestop.themeMode is absent', () => {
    env.storage.set(THEME_STORAGE_KEY, 'dark')
    expect(getDesktopThemeMode()).toBe('dark')
  })
})
