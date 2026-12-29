import type { BrowserWindowConstructorOptions } from 'electron'
import type { EmbeddedWebTheme } from '../shared/contracts'

export const WINDOWS_MINIMAL_CHROME_HEIGHT = 28
export const TOP_CHROME_HEIGHT = 32
export const TRAINING_WINDOW_TRAFFIC_LIGHT_POSITION = { x: 14, y: 10 } as const

export function windowsTitleBarOverlay(
  mode: boolean | 'minimal',
  theme: EmbeddedWebTheme = 'dark'
) {
  if (mode === 'minimal') {
    return { color: '#00000000', symbolColor: '#9db8bc', height: WINDOWS_MINIMAL_CHROME_HEIGHT }
  }
  if (mode) {
    return { color: '#00000000', symbolColor: '#edf7f5', height: TOP_CHROME_HEIGHT }
  }
  return theme === 'light'
    ? { color: '#F6F5F0', symbolColor: '#12151B', height: TOP_CHROME_HEIGHT }
    : { color: '#0F1218', symbolColor: '#F3F2ED', height: TOP_CHROME_HEIGHT }
}

export function windowsTrainingChrome(
  platform: string,
  isCsAgentDemo: boolean,
  theme: EmbeddedWebTheme = 'dark'
): BrowserWindowConstructorOptions {
  return platform === 'win32' && !isCsAgentDemo
    ? { titleBarStyle: 'hidden', titleBarOverlay: windowsTitleBarOverlay(false, theme) }
    : {}
}
