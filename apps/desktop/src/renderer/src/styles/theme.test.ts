import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { getDesktopTheme, initDesktopTheme, setDesktopTheme, THEME_STORAGE_KEY } from './theme'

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
