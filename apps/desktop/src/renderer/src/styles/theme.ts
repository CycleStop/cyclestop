export type DesktopTheme = 'light' | 'dark'
export type DesktopThemeMode = 'system' | 'light' | 'dark'

export const THEME_STORAGE_KEY = 'cyclestop.theme'
export const THEME_MODE_STORAGE_KEY = 'cyclestop.themeMode'
const THEME_ATTR = 'data-cs-theme'
const DEFAULT_THEME: DesktopTheme = 'light'

function isDesktopTheme(value: unknown): value is DesktopTheme {
  return value === 'light' || value === 'dark'
}

function isDesktopThemeMode(value: unknown): value is DesktopThemeMode {
  return value === 'system' || value === 'light' || value === 'dark'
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

function readStoredThemeMode(): DesktopThemeMode | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const stored = localStorage.getItem(THEME_MODE_STORAGE_KEY)
    return isDesktopThemeMode(stored) ? stored : null
  } catch {
    return null
  }
}

function writeStoredThemeMode(mode: DesktopThemeMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_MODE_STORAGE_KEY, mode)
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

export function applyDesktopTheme(theme: DesktopTheme): void {
  applyThemeAttribute(theme)
}

export function getSystemPrefersDark(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
    }
  } catch {
    // Ignore non-browser environments.
  }
  return false
}

export function resolveDesktopTheme(
  mode: DesktopThemeMode,
  systemPrefersDark: boolean = getSystemPrefersDark()
): DesktopTheme {
  if (mode === 'system') return systemPrefersDark ? 'dark' : 'light'
  return mode
}

export function getDesktopThemeMode(): DesktopThemeMode {
  const storedMode = readStoredThemeMode()
  if (storedMode) return storedMode
  const legacy = readStoredTheme()
  if (legacy) return legacy
  return 'system'
}

export function setDesktopThemeMode(
  mode: DesktopThemeMode,
  systemPrefersDark: boolean = getSystemPrefersDark()
): { mode: DesktopThemeMode; theme: DesktopTheme } {
  const safeMode: DesktopThemeMode = isDesktopThemeMode(mode) ? mode : 'system'
  const resolved = resolveDesktopTheme(safeMode, systemPrefersDark)
  writeStoredThemeMode(safeMode)
  writeStoredTheme(resolved)
  applyThemeAttribute(resolved)
  return { mode: safeMode, theme: resolved }
}

export function subscribeSystemTheme(listener: (prefersDark: boolean) => void): () => void {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return () => {}
    }
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (event: MediaQueryListEvent) => listener(Boolean(event.matches))
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(onChange)
      return () => mql.removeListener(onChange)
    }
  } catch {
    // Ignore restricted environments.
  }
  return () => {}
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
  const storedMode = readStoredThemeMode()
  const theme = storedMode ? resolveDesktopTheme(storedMode) : (readStoredTheme() ?? DEFAULT_THEME)
  applyThemeAttribute(theme)
  return theme
}
