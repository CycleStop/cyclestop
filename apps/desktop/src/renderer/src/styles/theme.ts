export type DesktopTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'cyclestop.theme'
const THEME_ATTR = 'data-cs-theme'
const DEFAULT_THEME: DesktopTheme = 'light'

function isDesktopTheme(value: unknown): value is DesktopTheme {
  return value === 'light' || value === 'dark'
}

function readStoredTheme(): DesktopTheme | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    return isDesktopTheme(stored) ? stored : null
  } catch {
    return null
  }
}

function writeStoredTheme(theme: DesktopTheme): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, theme)
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

function applyThemeAttribute(theme: DesktopTheme): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute(THEME_ATTR, theme)
  }
}

export function getDesktopTheme(): DesktopTheme {
  if (typeof document !== 'undefined' && document.documentElement) {
    const attr = document.documentElement.getAttribute(THEME_ATTR)
    if (isDesktopTheme(attr)) return attr
  }
  return readStoredTheme() ?? DEFAULT_THEME
}

export function setDesktopTheme(theme: DesktopTheme): DesktopTheme {
  applyThemeAttribute(theme)
  writeStoredTheme(theme)
  return theme
}

export function initDesktopTheme(): DesktopTheme {
  const theme = readStoredTheme() ?? DEFAULT_THEME
  applyThemeAttribute(theme)
  return theme
}
