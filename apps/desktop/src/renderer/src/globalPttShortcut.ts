import { ASSISTANT_CLIENT_ENABLED } from '../../shared/featureFlags'
import { LOCAL_VOICE_PTT_DEFAULTS } from '../../shared/runtimeBridge'
import { shouldSuppressPttShortcut } from './localPttMic'

export type GlobalPttShortcutContext = {
  agentVoiceEnabled: boolean
  modalOpen: boolean
  debugSceneOpen: boolean
}

export type GlobalPttKeyEventLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'defaultPrevented' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'target' | 'preventDefault'
>

export type GlobalPttKeydownResult = 'voice_ptt_start' | 'voice_ptt_repeat' | null

export function isSpaceKeyEvent(event: Pick<KeyboardEvent, 'key' | 'code'>): boolean {
  return event.code === 'Space' || event.key === LOCAL_VOICE_PTT_DEFAULTS.triggerKey
}

/**
 * Returns true when the global Spacebar PTT shortcut must NOT activate (and must NOT
 * call `event.preventDefault()`, leaving native Space typing/scrolling/3D cruise intact).
 */
export function shouldSuppressGlobalPttShortcut(
  event: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'target'
  >,
  context: GlobalPttShortcutContext,
  assistantEnabled: boolean = ASSISTANT_CLIENT_ENABLED
): boolean {
  if (!assistantEnabled) return true
  if (!context.agentVoiceEnabled) return true
  if (context.modalOpen) return true
  if (context.debugSceneOpen) return true
  if (event.defaultPrevented) return true
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return true
  return shouldSuppressPttShortcut(event.target)
}

/**
 * Pure global Spacebar PTT `keydown` dispatcher.
 *
 * Evaluates suppression & resolves the PTT action BEFORE calling `event.preventDefault()`,
 * ensuring `event.defaultPrevented` is never mutated prematurely while preventing focused
 * `<button>` clicks and page scroll while holding Space to talk.
 */
export function dispatchGlobalPttKeydown(
  event: GlobalPttKeyEventLike,
  context: GlobalPttShortcutContext,
  assistantEnabled: boolean = ASSISTANT_CLIENT_ENABLED
): GlobalPttKeydownResult {
  if (!assistantEnabled) return null
  if (!isSpaceKeyEvent(event)) return null
  if (shouldSuppressGlobalPttShortcut(event, context, assistantEnabled)) return null
  const result: GlobalPttKeydownResult = event.repeat ? 'voice_ptt_repeat' : 'voice_ptt_start'
  event.preventDefault()
  return result
}

/**
 * Pure global Spacebar PTT `keyup` dispatcher.
 * Returns `true` when an active Spacebar PTT hold should stop & submit audio.
 */
export function dispatchGlobalPttKeyup(
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'defaultPrevented' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'target' | 'preventDefault'
  >,
  isHolding: boolean,
  context: GlobalPttShortcutContext,
  assistantEnabled: boolean = ASSISTANT_CLIENT_ENABLED
): boolean {
  if (!assistantEnabled) return false
  if (!isSpaceKeyEvent(event)) return false
  if (isHolding) {
    if (!shouldSuppressPttShortcut(event.target)) {
      event.preventDefault()
    }
    return true
  }
  if (!shouldSuppressGlobalPttShortcut(event, context, assistantEnabled)) {
    event.preventDefault()
  }
  return false
}

export type GlobalPttShortcutHandle = {
  isHolding(): boolean
  cancelIfHolding(): void
  dispose(): void
}

/**
 * Attaches root-level global Spacebar Push-to-Talk listeners (`keydown`, `keyup`,
 * `blur`, `visibilitychange`) active across every page in the desktop app.
 */
export function attachGlobalPttShortcuts(options: {
  targetWindow: Pick<Window, 'addEventListener' | 'removeEventListener'>
  targetDocument?: Pick<Document, 'addEventListener' | 'removeEventListener' | 'hidden'>
  getContext: () => GlobalPttShortcutContext
  onStart: () => void
  onStop: () => void
  onCancel: () => void
  assistantEnabled?: boolean
}): GlobalPttShortcutHandle {
  const {
    targetWindow,
    targetDocument,
    getContext,
    onStart,
    onStop,
    onCancel,
    assistantEnabled = ASSISTANT_CLIENT_ENABLED
  } = options
  if (!assistantEnabled) {
    return {
      isHolding: () => false,
      cancelIfHolding: () => {},
      dispose: () => {}
    }
  }
  let holding = false

  const cancelIfHolding = (): void => {
    if (!holding) return
    holding = false
    onCancel()
  }

  const onKeyDown = (rawEvent: Event): void => {
    const event = rawEvent as KeyboardEvent
    const result = dispatchGlobalPttKeydown(event, getContext(), assistantEnabled)
    if (result === 'voice_ptt_start' && !holding) {
      holding = true
      onStart()
    }
  }

  const onKeyUp = (rawEvent: Event): void => {
    const event = rawEvent as KeyboardEvent
    if (dispatchGlobalPttKeyup(event, holding, getContext(), assistantEnabled)) {
      holding = false
      onStop()
    }
  }

  const onBlur = (): void => {
    cancelIfHolding()
  }

  const onVisibilityChange = (): void => {
    if (targetDocument?.hidden) {
      cancelIfHolding()
    }
  }

  targetWindow.addEventListener('keydown', onKeyDown)
  targetWindow.addEventListener('keyup', onKeyUp)
  targetWindow.addEventListener('blur', onBlur)
  targetDocument?.addEventListener('visibilitychange', onVisibilityChange)

  return {
    isHolding: () => holding,
    cancelIfHolding,
    dispose: () => {
      targetWindow.removeEventListener('keydown', onKeyDown)
      targetWindow.removeEventListener('keyup', onKeyUp)
      targetWindow.removeEventListener('blur', onBlur)
      targetDocument?.removeEventListener('visibilitychange', onVisibilityChange)
      cancelIfHolding()
    }
  }
}
