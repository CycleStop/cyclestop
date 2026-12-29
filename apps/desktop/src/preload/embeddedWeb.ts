import { contextBridge, ipcRenderer } from 'electron'

export type EmbeddedTheme = 'light' | 'dark'
export type EmbeddedDataChangeKind =
  | 'activity_uploaded'
  | 'profile_updated'
  | 'plan_changed'
  | 'wellness_updated'
  | 'account'
export type EmbeddedTopSheetTab = 'pulse' | 'devices'
export type EmbeddedOverlayChannel = 'calendar' | 'activities' | 'performance' | 'me'
export type EmbeddedOverlayStatePayload = {
  channel: EmbeddedOverlayChannel
  open: boolean
}
export type EmbeddedShellChannel =
  | 'today'
  | 'courses'
  | 'segments'
  | 'calendar'
  | 'activities'
  | 'performance'
  | 'me'
export type EmbeddedNavigateChannelPayload = {
  channel: EmbeddedShellChannel
  subRoute?: string
  params?: Record<string, string>
}
export type EmbeddedLocalRideActionPayload = {
  action: 'upload' | 'export' | 'delete'
  activityId: string
}

export type EmbeddedLaunchWorkoutPayload = {
  plannedWorkoutId?: string
  workoutId?: string
  workoutSlug?: string
  sceneId?: string
  title?: string
}

export interface CyclestopDesktopBridgeCapabilities {
  readonly topSheetHandoff: true
  readonly overlayStateSync: true
  readonly channelNavigation: true
  readonly localRideBridge: true
}

export interface CyclestopDesktopEmbedBridge {
  readonly bridgeVersion: 2
  readonly capabilities: CyclestopDesktopBridgeCapabilities
  launchWorkout(payload: EmbeddedLaunchWorkoutPayload): Promise<void>
  openActivityReview(activityId: string): Promise<void>
  syncTheme(theme: EmbeddedTheme): Promise<void>
  notifyDataChanged(kind: EmbeddedDataChangeKind): Promise<void>
  openTopSheet(tab: EmbeddedTopSheetTab): Promise<void>
  notifyOverlayState(payload: EmbeddedOverlayStatePayload): Promise<void>
  navigateChannel(payload: EmbeddedNavigateChannelPayload): Promise<void>
  localRideAction(payload: EmbeddedLocalRideActionPayload): Promise<unknown>
  openExternal(url: string): Promise<void>
  requestReauth(): Promise<void>
  requestLogout(): Promise<void>
}

export const EMBED_IPC_CHANNELS = {
  launchWorkout: 'embed:launch-workout',
  openActivityReview: 'embed:open-activity-review',
  syncTheme: 'embed:sync-theme',
  notifyDataChanged: 'embed:notify-data-changed',
  openTopSheet: 'embed:open-top-sheet',
  notifyOverlayState: 'embed:notify-overlay-state',
  navigateChannel: 'embed:navigate-channel',
  localRideAction: 'embed:local-ride-action',
  openExternal: 'embed:open-external',
  requestReauth: 'embed:request-reauth',
  requestLogout: 'embed:request-logout'
} as const

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const PROTOCOL_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const ALLOWED_THEMES = new Set<string>(['light', 'dark'])
const ALLOWED_DATA_CHANGE_KINDS = new Set<string>([
  'activity_uploaded',
  'profile_updated',
  'plan_changed',
  'wellness_updated',
  'account'
])
const ALLOWED_TOP_SHEET_TABS = new Set<string>(['pulse', 'devices'])
const ALLOWED_OVERLAY_CHANNELS = new Set<string>(['calendar', 'activities', 'performance', 'me'])
const ALLOWED_SHELL_CHANNELS = new Set<string>([
  'today',
  'courses',
  'segments',
  'calendar',
  'activities',
  'performance',
  'me'
])
const ALLOWED_LOCAL_RIDE_ACTIONS = new Set<string>(['upload', 'export', 'delete'])
const ALLOWED_LAUNCH_KEYS = new Set<string>(['plannedWorkoutId', 'workoutId', 'workoutSlug', 'sceneId', 'title'])
const ALLOWED_OVERLAY_KEYS = new Set<string>(['channel', 'open'])
const ALLOWED_NAVIGATE_KEYS = new Set<string>(['channel', 'subRoute', 'params'])
const ALLOWED_LOCAL_RIDE_KEYS = new Set<string>(['action', 'activityId'])
const MAX_EXTERNAL_URL_LENGTH = 2048
const MAX_SUBROUTE_LENGTH = 1024
const MAX_TITLE_LENGTH = 120
const MAX_NAV_PARAMS = 16
const MAX_NAV_PARAM_KEY_LEN = 64
const MAX_NAV_PARAM_VAL_LEN = 256

function validateSafeId(value: unknown, errorCode: string): string {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value)) {
    throw new Error(errorCode)
  }
  return value
}

function validateOptionalSafeId(value: unknown, errorCode: string): string | undefined {
  if (value === undefined) return undefined
  return validateSafeId(value, errorCode)
}

function validateOptionalUuid(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new Error('INVALID_PLANNED_WORKOUT_ID')
  }
  return value.toLowerCase()
}

function validateOptionalTitle(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    throw new Error('INVALID_WORKOUT_TITLE')
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_TITLE_LENGTH) {
    throw new Error('INVALID_WORKOUT_TITLE')
  }
  return trimmed
}

function validateLaunchWorkoutPayload(payload: unknown): EmbeddedLaunchWorkoutPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('INVALID_LAUNCH_WORKOUT_PAYLOAD')
  }
  const raw = payload as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_LAUNCH_KEYS.has(key)) {
      throw new Error('INVALID_LAUNCH_WORKOUT_PAYLOAD')
    }
  }
  const plannedWorkoutId = validateOptionalUuid(raw.plannedWorkoutId)
  const workoutId = validateOptionalSafeId(raw.workoutId, 'INVALID_WORKOUT_ID')
  const workoutSlug = validateOptionalSafeId(raw.workoutSlug, 'INVALID_WORKOUT_SLUG')
  const sceneId = validateOptionalSafeId(raw.sceneId, 'INVALID_SCENE_ID')
  const title = validateOptionalTitle(raw.title)

  if (plannedWorkoutId === undefined && workoutId === undefined && workoutSlug === undefined) {
    throw new Error('INVALID_LAUNCH_WORKOUT_PAYLOAD')
  }

  return {
    ...(plannedWorkoutId !== undefined ? { plannedWorkoutId } : {}),
    ...(workoutId !== undefined ? { workoutId } : {}),
    ...(workoutSlug !== undefined ? { workoutSlug } : {}),
    ...(sceneId !== undefined ? { sceneId } : {}),
    ...(title !== undefined ? { title } : {})
  }
}

function validateOverlayStatePayload(payload: unknown): EmbeddedOverlayStatePayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('INVALID_OVERLAY_STATE_PAYLOAD')
  }
  const raw = payload as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_OVERLAY_KEYS.has(key)) {
      throw new Error('INVALID_OVERLAY_STATE_PAYLOAD')
    }
  }
  if (typeof raw.channel !== 'string' || !ALLOWED_OVERLAY_CHANNELS.has(raw.channel)) {
    throw new Error('INVALID_OVERLAY_CHANNEL')
  }
  if (typeof raw.open !== 'boolean') {
    throw new Error('INVALID_OVERLAY_OPEN')
  }
  return {
    channel: raw.channel as EmbeddedOverlayChannel,
    open: raw.open
  }
}

function validateOptionalSubRoute(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_SUBROUTE_LENGTH ||
    !value.startsWith('/') ||
    value.includes('//') ||
    value.includes('\\') ||
    CONTROL_CHAR_RE.test(value) ||
    PROTOCOL_PREFIX_RE.test(value) ||
    value.includes('://')
  ) {
    throw new Error('INVALID_EMBEDDED_SUBPATH')
  }
  return value
}

function validateOptionalNavParams(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('INVALID_NAVIGATE_PARAMS')
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > MAX_NAV_PARAMS) {
    throw new Error('INVALID_NAVIGATE_PARAMS')
  }
  const clean: Record<string, string> = {}
  for (const [key, val] of entries) {
    if (
      key.length === 0 ||
      key.length > MAX_NAV_PARAM_KEY_LEN ||
      !/^[A-Za-z0-9_.-]+$/.test(key) ||
      typeof val !== 'string' ||
      val.length > MAX_NAV_PARAM_VAL_LEN ||
      CONTROL_CHAR_RE.test(val)
    ) {
      throw new Error('INVALID_NAVIGATE_PARAMS')
    }
    clean[key] = val
  }
  return clean
}

function validateNavigateChannelPayload(payload: unknown): EmbeddedNavigateChannelPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('INVALID_NAVIGATE_CHANNEL_PAYLOAD')
  }
  const raw = payload as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_NAVIGATE_KEYS.has(key)) {
      throw new Error('INVALID_NAVIGATE_CHANNEL_PAYLOAD')
    }
  }
  if (typeof raw.channel !== 'string' || !ALLOWED_SHELL_CHANNELS.has(raw.channel)) {
    throw new Error('INVALID_SHELL_CHANNEL')
  }
  const subRoute = validateOptionalSubRoute(raw.subRoute)
  const params = validateOptionalNavParams(raw.params)
  return {
    channel: raw.channel as EmbeddedShellChannel,
    ...(subRoute !== undefined ? { subRoute } : {}),
    ...(params !== undefined ? { params } : {})
  }
}

function validateLocalRideActionPayload(payload: unknown): EmbeddedLocalRideActionPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('INVALID_LOCAL_RIDE_ACTION_PAYLOAD')
  }
  const raw = payload as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_LOCAL_RIDE_KEYS.has(key)) {
      throw new Error('INVALID_LOCAL_RIDE_ACTION_PAYLOAD')
    }
  }
  if (typeof raw.action !== 'string' || !ALLOWED_LOCAL_RIDE_ACTIONS.has(raw.action)) {
    throw new Error('INVALID_LOCAL_RIDE_ACTION')
  }
  const activityId = validateSafeId(raw.activityId, 'INVALID_ACTIVITY_ID')
  return {
    action: raw.action as EmbeddedLocalRideActionPayload['action'],
    activityId
  }
}

function validateHttpsExternalUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_EXTERNAL_URL_LENGTH) {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('INVALID_EXTERNAL_URL')
  }
  return parsed.href
}

export function createEmbeddedWebBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
): CyclestopDesktopEmbedBridge {
  const capabilities: CyclestopDesktopBridgeCapabilities = Object.freeze({
    topSheetHandoff: true,
    overlayStateSync: true,
    channelNavigation: true,
    localRideBridge: true
  })
  return Object.freeze({
    bridgeVersion: 2 as const,
    capabilities,
    launchWorkout: async (payload: EmbeddedLaunchWorkoutPayload): Promise<void> => {
      const validated = validateLaunchWorkoutPayload(payload)
      await invoke(EMBED_IPC_CHANNELS.launchWorkout, validated)
    },
    openActivityReview: async (activityId: string): Promise<void> => {
      const validActivityId = validateSafeId(activityId, 'INVALID_ACTIVITY_ID')
      await invoke(EMBED_IPC_CHANNELS.openActivityReview, validActivityId)
    },
    syncTheme: async (theme: EmbeddedTheme): Promise<void> => {
      if (typeof theme !== 'string' || !ALLOWED_THEMES.has(theme)) {
        throw new Error('INVALID_THEME')
      }
      await invoke(EMBED_IPC_CHANNELS.syncTheme, theme)
    },
    notifyDataChanged: async (kind: EmbeddedDataChangeKind): Promise<void> => {
      if (typeof kind !== 'string' || !ALLOWED_DATA_CHANGE_KINDS.has(kind)) {
        throw new Error('INVALID_DATA_CHANGE_KIND')
      }
      await invoke(EMBED_IPC_CHANNELS.notifyDataChanged, kind)
    },
    openTopSheet: async (tab: EmbeddedTopSheetTab): Promise<void> => {
      if (typeof tab !== 'string' || !ALLOWED_TOP_SHEET_TABS.has(tab)) {
        throw new Error('INVALID_TOP_SHEET_TAB')
      }
      await invoke(EMBED_IPC_CHANNELS.openTopSheet, tab)
    },
    notifyOverlayState: async (payload: EmbeddedOverlayStatePayload): Promise<void> => {
      const validated = validateOverlayStatePayload(payload)
      await invoke(EMBED_IPC_CHANNELS.notifyOverlayState, validated)
    },
    navigateChannel: async (payload: EmbeddedNavigateChannelPayload): Promise<void> => {
      const validated = validateNavigateChannelPayload(payload)
      await invoke(EMBED_IPC_CHANNELS.navigateChannel, validated)
    },
    localRideAction: async (payload: EmbeddedLocalRideActionPayload): Promise<unknown> => {
      const validated = validateLocalRideActionPayload(payload)
      return await invoke(EMBED_IPC_CHANNELS.localRideAction, validated)
    },
    openExternal: async (url: string): Promise<void> => {
      const safeUrl = validateHttpsExternalUrl(url)
      await invoke(EMBED_IPC_CHANNELS.openExternal, safeUrl)
    },
    requestReauth: async (): Promise<void> => {
      await invoke(EMBED_IPC_CHANNELS.requestReauth)
    },
    requestLogout: async (): Promise<void> => {
      await invoke(EMBED_IPC_CHANNELS.requestLogout)
    }
  })
}

if (typeof contextBridge?.exposeInMainWorld === 'function' && typeof ipcRenderer?.invoke === 'function') {
  contextBridge.exposeInMainWorld(
    'cyclestopDesktop',
    createEmbeddedWebBridge((channel, ...args) => ipcRenderer.invoke(channel, ...args))
  )
}
