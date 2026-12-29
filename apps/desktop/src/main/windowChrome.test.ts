import { describe, expect, it } from 'vitest'
import {
  TOP_CHROME_HEIGHT,
  TRAINING_WINDOW_TRAFFIC_LIGHT_POSITION,
  windowsTitleBarOverlay,
  windowsTrainingChrome
} from './windowChrome'

describe('Windows and macOS training window chrome (Batch D1 32px top strip)', () => {
  it('uses 32px theme-aware lobby overlay on Windows and restores after immersion', () => {
    const darkLobby = { color: '#0F1218', symbolColor: '#F3F2ED', height: TOP_CHROME_HEIGHT }
    const lightLobby = { color: '#F6F5F0', symbolColor: '#12151B', height: TOP_CHROME_HEIGHT }
    expect(TOP_CHROME_HEIGHT).toBe(32)
    expect(TRAINING_WINDOW_TRAFFIC_LIGHT_POSITION).toEqual({ x: 14, y: 10 })
    expect(windowsTrainingChrome('win32', false)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: darkLobby })
    expect(windowsTrainingChrome('win32', false, 'light')).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: lightLobby })
    expect(windowsTitleBarOverlay(true)).toEqual({ color: '#00000000', symbolColor: '#edf7f5', height: 32 })
    expect(windowsTitleBarOverlay('minimal')).toEqual({ color: '#00000000', symbolColor: '#9db8bc', height: 28 })
    expect(windowsTitleBarOverlay(false, 'dark')).toEqual(darkLobby)
    expect(windowsTitleBarOverlay(false, 'light')).toEqual(lightLobby)
  })

  it('does not apply the Windows overlay to the assistant demo or other platforms', () => {
    expect(windowsTrainingChrome('win32', true)).toEqual({})
    expect(windowsTrainingChrome('darwin', false)).toEqual({})
    expect(windowsTrainingChrome('linux', false)).toEqual({})
  })
})
