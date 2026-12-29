export const PLATFORM_ATTR = 'data-platform'

export function resolveDesktopPlatform(
  bridgePlatform = typeof window === 'undefined' ? undefined : window.cycleStopDesktop?.platform,
  browserPlatform = typeof navigator === 'undefined' ? '' : navigator.platform
): string {
  return bridgePlatform ?? (browserPlatform.toLowerCase().includes('win') ? 'win32' : 'darwin')
}

export function initDesktopPlatform(
  platform = resolveDesktopPlatform()
): string {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.platform = platform
  }
  return platform
}

export function isWindowsDesktopPlatform(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.platform) {
    return document.documentElement.dataset.platform === 'win32'
  }
  return resolveDesktopPlatform() === 'win32'
}
