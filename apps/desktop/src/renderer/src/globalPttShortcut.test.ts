import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { ASSISTANT_CLIENT_ENABLED } from '../../shared/featureFlags'
import { dispatchActivityKeydown, shouldPreventActivitySpaceDefault } from './ActivityPage'
import { AgentDock } from './AgentPanel'
import {
  attachGlobalPttShortcuts,
  dispatchGlobalPttKeydown,
  dispatchGlobalPttKeyup,
  type GlobalPttShortcutContext
} from './globalPttShortcut'

function createMockEventTarget() {
  const listeners = new Map<string, Set<(event: Event) => void>>()
  return {
    addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      const set = listeners.get(type) ?? new Set()
      set.add(fn as (event: Event) => void)
      listeners.set(type, set)
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(fn as (event: Event) => void)
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event as unknown as Event)
      }
    }
  }
}

function makeKeyEvent(overrides?: Partial<{
  key: string
  code: string
  repeat: boolean
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  target: EventTarget | null
  defaultPrevented: boolean
}>) {
  const event = {
    key: ' ',
    code: 'Space',
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null as EventTarget | null,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    ...overrides
  }
  return event
}

describe('global Spacebar PTT shortcuts (all pages)', () => {
  it('is soft-disabled by default when ASSISTANT_CLIENT_ENABLED is false while preserving ActivityPage P pause and Space button guard', () => {
    expect(ASSISTANT_CLIENT_ENABLED).toBe(false)
    const win = createMockEventTarget()
    const doc = { ...createMockEventTarget(), hidden: false }
    const ctx: GlobalPttShortcutContext = {
      agentVoiceEnabled: true,
      modalOpen: false,
      debugSceneOpen: false
    }
    const onStart = vi.fn()
    const onStop = vi.fn()
    const onCancel = vi.fn()
    const onPauseToggle = vi.fn()

    // Default attachGlobalPttShortcuts uses ASSISTANT_CLIENT_ENABLED (false) -> no-op
    const handle = attachGlobalPttShortcuts({
      targetWindow: win,
      targetDocument: doc,
      getContext: () => ctx,
      onStart,
      onStop,
      onCancel
    })

    const downDefault = makeKeyEvent()
    expect(dispatchGlobalPttKeydown(downDefault, ctx)).toBeNull()
    expect(downDefault.defaultPrevented).toBe(false)

    const upDefault = makeKeyEvent()
    expect(dispatchGlobalPttKeyup(upDefault, true, ctx)).toBe(false)
    expect(upDefault.defaultPrevented).toBe(false)

    // Dispatching Space through window never starts/stops PTT
    const focusedBtn = { tagName: 'BUTTON', closest: (s: string) => (s.includes('button') ? {} : null) } as unknown as EventTarget
    const winSpace = makeKeyEvent({ target: focusedBtn })
    win.dispatch('keydown', winSpace)
    win.dispatch('keyup', makeKeyEvent({ target: focusedBtn }))
    expect(onStart).not.toHaveBeenCalled()
    expect(onStop).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(handle.isHolding()).toBe(false)

    // ActivityPage P pause & Space button-click prevention (P0-8) remain intact
    const activitySpace = makeKeyEvent({ target: focusedBtn })
    expect(
      dispatchActivityKeydown(activitySpace, {
        modalOrSettingsOpen: false,
        canDifficulty: false,
        canIntensity: true,
        canPause: true,
        viewMode: '3d',
        voicePttEnabled: false
      })
    ).toBeNull()
    expect(activitySpace.defaultPrevented).toBe(true)

    const activityP = makeKeyEvent({ key: 'p', code: 'KeyP' })
    const pAction = dispatchActivityKeydown(activityP, {
      modalOrSettingsOpen: false,
      canDifficulty: false,
      canIntensity: true,
      canPause: true,
      viewMode: '3d',
      voicePttEnabled: false
    })
    expect(pAction).toEqual({ type: 'toggle_pause' })
    if (pAction?.type === 'toggle_pause') onPauseToggle()
    expect(onPauseToggle).toHaveBeenCalledOnce()

    handle.dispose()
  })

  it('activates across non-activity & activity views when assistantEnabled=true and agentVoiceEnabled=true, resolves before preventDefault, ignores repeat, and stops on keyup', () => {
    const win = createMockEventTarget()
    const doc = { ...createMockEventTarget(), hidden: false }
    const ctx: GlobalPttShortcutContext = {
      agentVoiceEnabled: true,
      modalOpen: false,
      debugSceneOpen: false
    }
    const onStart = vi.fn()
    const onStop = vi.fn()
    const onCancel = vi.fn()

    const handle = attachGlobalPttShortcuts({
      targetWindow: win,
      targetDocument: doc,
      getContext: () => ctx,
      onStart,
      onStop,
      onCancel,
      assistantEnabled: true
    })

    // 1. Keydown triggers onStart ONCE and sets defaultPrevented (preventing page scroll & focused button click)
    const focusedButton = { tagName: 'BUTTON', closest: (s: string) => (s.includes('button') ? {} : null) } as unknown as EventTarget
    const down1 = makeKeyEvent({ target: focusedButton })
    win.dispatch('keydown', down1)
    expect(onStart).toHaveBeenCalledOnce()
    expect(down1.defaultPrevented).toBe(true)
    expect(handle.isHolding()).toBe(true)

    // 2. Repeated Space keydown while holding MUST NOT re-trigger onStart, yet still prevents default
    const repeatEvt = makeKeyEvent({ repeat: true, target: focusedButton })
    win.dispatch('keydown', repeatEvt)
    expect(onStart).toHaveBeenCalledOnce()
    expect(repeatEvt.defaultPrevented).toBe(true)

    // 3. Keyup stops & submits audio and prevents button activation
    const up1 = makeKeyEvent({ target: focusedButton })
    win.dispatch('keyup', up1)
    expect(onStop).toHaveBeenCalledOnce()
    expect(up1.defaultPrevented).toBe(true)
    expect(handle.isHolding()).toBe(false)

    // 4. Blur while holding cancels cleanly
    win.dispatch('keydown', makeKeyEvent())
    expect(onStart).toHaveBeenCalledTimes(2)
    win.dispatch('blur', {})
    expect(onCancel).toHaveBeenCalledOnce()
    expect(handle.isHolding()).toBe(false)

    // 5. visibilitychange (hidden) while holding cancels cleanly
    win.dispatch('keydown', makeKeyEvent())
    expect(onStart).toHaveBeenCalledTimes(3)
    doc.hidden = true
    doc.dispatch('visibilitychange', {})
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(handle.isHolding()).toBe(false)

    // 6. cancelIfHolding (e.g., agentVoiceEnabled -> false) & dispose cancel an active hold
    doc.hidden = false
    win.dispatch('keydown', makeKeyEvent())
    expect(handle.isHolding()).toBe(true)
    handle.cancelIfHolding()
    expect(onCancel).toHaveBeenCalledTimes(3)
    expect(handle.isHolding()).toBe(false)

    win.dispatch('keydown', makeKeyEvent())
    handle.dispose()
    expect(onCancel).toHaveBeenCalledTimes(4)
    expect(handle.isHolding()).toBe(false)
  })

  it('suppresses PTT and leaves defaultPrevented untouched for editable inputs, modals, debugScene, modifiers, and voice-off', () => {
    const editableTargets = [
      { tagName: 'INPUT', closest: (s: string) => (s.includes('input') ? {} : null) },
      { tagName: 'TEXTAREA', closest: (s: string) => (s.includes('textarea') ? {} : null) },
      { tagName: 'SELECT', closest: (s: string) => (s.includes('select') ? {} : null) },
      { tagName: 'DIV', isContentEditable: true, closest: (s: string) => (s.includes('[contenteditable]') ? {} : null) }
    ] as unknown as EventTarget[]

    const enabledCtx: GlobalPttShortcutContext = {
      agentVoiceEnabled: true,
      modalOpen: false,
      debugSceneOpen: false
    }

    // Editable controls: suppressed & NOT preventDefault (user can type spaces in Agent textarea / filters)
    for (const target of editableTargets) {
      const evt = makeKeyEvent({ target })
      expect(dispatchGlobalPttKeydown(evt, enabledCtx, true)).toBeNull()
      expect(evt.defaultPrevented).toBe(false)
    }

    // Voice disabled: suppressed & NOT preventDefault on non-activity pages
    const voiceOffEvt = makeKeyEvent()
    expect(dispatchGlobalPttKeydown(voiceOffEvt, { ...enabledCtx, agentVoiceEnabled: false }, true)).toBeNull()
    expect(voiceOffEvt.defaultPrevented).toBe(false)

    // Modal open (deviceModalOpen || settingsOpen): suppressed & NOT preventDefault
    const modalEvt = makeKeyEvent()
    expect(dispatchGlobalPttKeydown(modalEvt, { ...enabledCtx, modalOpen: true }, true)).toBeNull()
    expect(modalEvt.defaultPrevented).toBe(false)

    // 3D debug walkthrough open (Space = cruise): suppressed & NOT preventDefault
    const debugEvt = makeKeyEvent()
    expect(dispatchGlobalPttKeydown(debugEvt, { ...enabledCtx, debugSceneOpen: true }, true)).toBeNull()
    expect(debugEvt.defaultPrevented).toBe(false)

    // Modifier keys (ctrl / alt / meta / shift): suppressed & NOT preventDefault
    for (const mod of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const) {
      const modEvt = makeKeyEvent({ [mod]: true })
      expect(dispatchGlobalPttKeydown(modEvt, enabledCtx, true)).toBeNull()
      expect(modEvt.defaultPrevented).toBe(false)
    }

    // Already defaultPrevented (e.g., focused HoldEnd button handled Space): suppressed
    const preventedEvt = makeKeyEvent({ defaultPrevented: true })
    expect(dispatchGlobalPttKeydown(preventedEvt, enabledCtx, true)).toBeNull()

    // Non-space key ignored
    const keyP = makeKeyEvent({ key: 'p', code: 'KeyP' })
    expect(dispatchGlobalPttKeydown(keyP, enabledCtx, true)).toBeNull()
    expect(dispatchGlobalPttKeyup(keyP, true, enabledCtx, true)).toBe(false)
    expect(keyP.defaultPrevented).toBe(false)
  })

  it('never double-triggers PTT on ActivityPage while preserving P pause/resume and ActivityPage Space safety when voice is off', () => {
    const win = createMockEventTarget()
    let agentVoiceEnabled = true
    const onVoicePttStart = vi.fn()
    const onVoicePttStop = vi.fn()
    const onVoicePttCancel = vi.fn()
    const onPauseToggle = vi.fn()

    // 1. Root App.tsx global PTT listener (tested with assistantEnabled=true to protect future re-enablement)
    const globalHandle = attachGlobalPttShortcuts({
      targetWindow: win,
      getContext: () => ({ agentVoiceEnabled, modalOpen: false, debugSceneOpen: false }),
      onStart: onVoicePttStart,
      onStop: onVoicePttStop,
      onCancel: onVoicePttCancel,
      assistantEnabled: true
    })

    // 2. ActivityPage listener (mirrors ActivityPage.tsx Execution useEffect: voicePttEnabled=false, keeps Space safety & P pause)
    const onActivityKeyDown = (raw: Event) => {
      const event = raw as unknown as ReturnType<typeof makeKeyEvent>
      const action = dispatchActivityKeydown(event, {
        modalOrSettingsOpen: false,
        canDifficulty: false,
        canIntensity: true,
        canPause: true,
        viewMode: '3d',
        voicePttEnabled: false
      })
      if (action?.type === 'toggle_pause') {
        event.preventDefault()
        onPauseToggle()
      }
    }
    const onActivityKeyUp = (raw: Event) => {
      const event = raw as unknown as ReturnType<typeof makeKeyEvent>
      const isSpace = event.code === 'Space' || event.key === ' '
      if (isSpace && shouldPreventActivitySpaceDefault(event, false)) {
        event.preventDefault()
      }
    }
    win.addEventListener('keydown', onActivityKeyDown)
    win.addEventListener('keyup', onActivityKeyUp)

    // With voice enabled on ActivityPage: Space triggers PTT EXACTLY ONCE (zero double-trigger!)
    const focusedPauseBtn = { tagName: 'BUTTON', closest: (s: string) => (s.includes('button') ? {} : null) } as unknown as EventTarget
    const downOn = makeKeyEvent({ target: focusedPauseBtn })
    win.dispatch('keydown', downOn)
    expect(onVoicePttStart).toHaveBeenCalledOnce()
    expect(onPauseToggle).not.toHaveBeenCalled()
    expect(downOn.defaultPrevented).toBe(true)

    const upOn = makeKeyEvent({ target: focusedPauseBtn })
    win.dispatch('keyup', upOn)
    expect(onVoicePttStop).toHaveBeenCalledOnce()
    expect(upOn.defaultPrevented).toBe(true)

    // P still toggles pause/resume cleanly
    const pEvt = makeKeyEvent({ key: 'p', code: 'KeyP' })
    win.dispatch('keydown', pEvt)
    expect(onPauseToggle).toHaveBeenCalledOnce()
    expect(pEvt.defaultPrevented).toBe(true)

    // With voice OFF on ActivityPage: Space NEVER starts PTT, NEVER pauses, AND STILL calls preventDefault on focused <button>!
    agentVoiceEnabled = false
    const downOff = makeKeyEvent({ target: focusedPauseBtn })
    win.dispatch('keydown', downOff)
    expect(onVoicePttStart).toHaveBeenCalledOnce() // unchanged
    expect(onPauseToggle).toHaveBeenCalledOnce() // unchanged
    expect(downOff.defaultPrevented).toBe(true)

    const upOff = makeKeyEvent({ target: focusedPauseBtn })
    win.dispatch('keyup', upOff)
    expect(upOff.defaultPrevented).toBe(true)

    globalHandle.dispose()
  })

  it('AgentDock renders immediate listening indicator when pttListening=true', () => {
    const prevWindow = (globalThis as Record<string, unknown>).window
    ;(globalThis as Record<string, unknown>).window = {
      cycleStopDesktop: {}
    }
    try {
      const identity = {
        status: 'ready' as const,
        epoch: 1,
        authOrigin: 'interactive' as const,
        offlineAccountHint: null,
        user: { id: 'u1', nickname: 'Rider' }
      }
      const listeningHtml = renderToStaticMarkup(createElement(AgentDock, { identity, pttListening: true }))
      expect(listeningHtml).toContain('data-ptt-listening="true"')
      expect(listeningHtml).toContain('聆听中')

      const idleHtml = renderToStaticMarkup(createElement(AgentDock, { identity, pttListening: false }))
      expect(idleHtml).toContain('data-ptt-listening="false"')
      expect(idleHtml).not.toContain('聆听中')
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window
      } else {
        ;(globalThis as Record<string, unknown>).window = prevWindow
      }
    }
  })
})
