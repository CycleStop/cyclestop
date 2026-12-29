import { describe, expect, it, vi } from 'vitest'

import {
  isValidPcmBase64Chunk,
  VOICE_CAPTURE_MAX_BASE64_BYTES,
  type VoicePttCaptureSubmission
} from '../../shared/voiceCapture'
import { resolveActivityShortcutAction, shouldPreventActivitySpaceDefault } from './ActivityPage'
import {
  downsampleTo16kS16lePcm,
  encodePcmBase64,
  LocalPttMicController,
  shouldSuppressPttShortcut,
  splitPcmToBase64Chunks
} from './localPttMic'

describe('localPttMic DSP & PCM base64 encoding', () => {
  it('downsamples 48kHz Float32 audio to 16kHz mono s16le PCM and clamps extreme amplitudes', () => {
    // 480 samples at 48kHz = 10ms -> 160 samples at 16kHz
    const input = new Float32Array(480)
    for (let i = 0; i < 480; i += 1) {
      input[i] = i < 240 ? 0.5 : -0.5
    }
    const pcm = downsampleTo16kS16lePcm(input, 48_000)
    expect(pcm.length).toBe(160)
    expect(pcm[0]).toBe(Math.round(0.5 * 0x7fff))
    expect(pcm[159]).toBe(Math.round(-0.5 * 0x8000))

    // Clamping & NaN handling at native 16kHz
    const extreme = new Float32Array([1.5, -1.8, 0, Number.NaN, 1.0, -1.0])
    const clamped = downsampleTo16kS16lePcm(extreme, 16_000)
    expect(Array.from(clamped)).toEqual([32767, -32768, 0, 0, 32767, -32768])

    expect(() => downsampleTo16kS16lePcm(new Float32Array(4), 0)).toThrow(RangeError)
  })

  it('encodes Int16Array explicitly as little-endian s16le base64 and chunks strictly <= 90_000 bytes', () => {
    const samples = new Int16Array([0x0102, -1, 0, 32767, -32768])
    const b64 = encodePcmBase64(samples)
    const raw = Buffer.from(b64, 'base64')
    expect(raw.byteLength).toBe(10)
    expect(raw.readInt16LE(0)).toBe(0x0102)
    expect(raw[0]).toBe(0x02)
    expect(raw[1]).toBe(0x01)
    expect(raw.readInt16LE(2)).toBe(-1)
    expect(raw.readInt16LE(6)).toBe(32767)
    expect(raw.readInt16LE(8)).toBe(-32768)

    // 5 seconds at 16kHz = 80,000 samples (160,000 raw bytes -> > 213,000 base64 chars)
    const longPcm = new Int16Array(80_000)
    for (let i = 0; i < longPcm.length; i += 1) {
      longPcm[i] = ((i * 37) % 65536) - 32768
    }
    const chunks = splitPcmToBase64Chunks(longPcm)
    expect(chunks.length).toBeGreaterThanOrEqual(3)

    const reconstructed: number[] = []
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(VOICE_CAPTURE_MAX_BASE64_BYTES)
      expect(isValidPcmBase64Chunk(chunk)).toBe(true)
      const buf = Buffer.from(chunk, 'base64')
      for (let off = 0; off < buf.byteLength; off += 2) {
        reconstructed.push(buf.readInt16LE(off))
      }
    }
    expect(reconstructed.length).toBe(longPcm.length)
    expect(reconstructed[0]).toBe(longPcm[0])
    expect(reconstructed[79_999]).toBe(longPcm[79_999])
  })

  it('captures microphone via ScriptProcessor fallback, submits <= 90_000 base64 chunks, and releases tracks on stop/blur', async () => {
    const submissions: VoicePttCaptureSubmission[] = []
    const trackStop = vi.fn()
    const ctxClose = vi.fn(async () => {})
    let audioProcessCb: ((e: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null

    const controller = new LocalPttMicController({
      onSubmit: (sub) => { submissions.push(sub) },
      generateId: () => 'req-mic-1',
      getUserMedia: async () => ({
        getTracks: () => [{ stop: trackStop }]
      }) as unknown as MediaStream,
      createAudioContext: () => ({
        sampleRate: 48_000,
        destination: {},
        createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
        createScriptProcessor: () => {
          const node = {
            connect: vi.fn(),
            disconnect: vi.fn(),
            set onaudioprocess(fn: typeof audioProcessCb) { audioProcessCb = fn }
          }
          return node
        },
        close: ctxClose
      }) as unknown as AudioContext
    })

    await controller.start()
    expect(controller.getState()).toBe('listening')

    // Simulate incoming 48kHz audio frame
    const frame48k = new Float32Array(4800).fill(0.25)
    audioProcessCb!({ inputBuffer: { getChannelData: () => frame48k } })

    await controller.stop()
    expect(controller.getState()).toBe('idle')
    expect(trackStop).toHaveBeenCalledOnce()
    expect(ctxClose).toHaveBeenCalledOnce()
    expect(submissions).toHaveLength(1)
    expect(submissions[0]).toMatchObject({
      sampleRateHz: 16_000,
      channels: 1,
      requestId: 'req-mic-1',
      sequence: 0,
      isFinal: true
    })
    expect(isValidPcmBase64Chunk(submissions[0].pcmBase64)).toBe(true)
    expect(Buffer.from(submissions[0].pcmBase64, 'base64').byteLength).toBe(1600 * 2)
  })

  it('reports MIC_PERMISSION_DENIED when getUserMedia rejects', async () => {
    const states: Array<{ state: string; code?: string }> = []
    const controller = new LocalPttMicController({
      onSubmit: vi.fn(),
      onStateChange: (state, err) => states.push({ state, code: err?.code }),
      getUserMedia: async () => { throw new Error('NotAllowedError') }
    })

    await expect(controller.start()).rejects.toMatchObject({
      name: 'VoiceCaptureError',
      stage: 'device',
      code: 'MIC_PERMISSION_DENIED'
    })
    expect(states.at(-1)).toEqual({ state: 'error', code: 'MIC_PERMISSION_DENIED' })
  })

  it('P0-8: cancels in-flight getUserMedia via sessionEpoch if stop() or cancel() happens before mic resolves', async () => {
    const trackStop = vi.fn()
    const onCancel = vi.fn()
    const onSubmit = vi.fn()
    let resolveStream!: (stream: MediaStream) => void

    const controller = new LocalPttMicController({
      onSubmit,
      onCancel,
      getUserMedia: () => new Promise<MediaStream>((resolve) => { resolveStream = resolve }),
      createAudioContext: vi.fn() as unknown as () => AudioContext
    })

    const startPromise = controller.start()
    // User releases Space before getUserMedia resolves
    const submitted = await controller.stop()
    expect(submitted).toBe(false)
    expect(onCancel).toHaveBeenCalledOnce()

    // Now getUserMedia finally resolves -> tracks MUST be stopped immediately and state stays idle!
    resolveStream({ getTracks: () => [{ stop: trackStop }] } as unknown as MediaStream)
    await startPromise
    expect(trackStop).toHaveBeenCalledOnce()
    expect(controller.getState()).toBe('idle')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('P0-8: stop() with zero captured samples triggers onCancel and returns false', async () => {
    const onCancel = vi.fn()
    const onSubmit = vi.fn()
    const controller = new LocalPttMicController({
      onSubmit,
      onCancel,
      getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      createAudioContext: () => ({
        sampleRate: 16_000,
        destination: {},
        createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
        createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
        close: async () => {}
      }) as unknown as AudioContext
    })

    await controller.start()
    expect(controller.getState()).toBe('listening')
    const submitted = await controller.stop()
    expect(submitted).toBe(false)
    expect(controller.getState()).toBe('idle')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('P1-9: attachSpacebarPtt cancels (discards audio) on document visibilitychange when hidden', async () => {
    const listeners = new Map<string, Set<(event: Event) => void>>()
    const docListeners = new Map<string, Set<(event: Event) => void>>()
    const mockWin = {
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        const set = listeners.get(type) ?? new Set()
        set.add(fn as (event: Event) => void)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(fn as (event: Event) => void)
      }
    }
    const mockDoc = {
      hidden: false,
      addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        const set = docListeners.get(type) ?? new Set()
        set.add(fn as (event: Event) => void)
        docListeners.set(type, set)
      },
      removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
        docListeners.get(type)?.delete(fn as (event: Event) => void)
      }
    }
    const onSubmit = vi.fn()
    const onCancel = vi.fn()
    let audioProcessCb: ((e: { inputBuffer: { getChannelData: (ch: number) => Float32Array } }) => void) | null = null
    const controller = new LocalPttMicController({
      onSubmit,
      onCancel,
      getUserMedia: async () => ({ getTracks: () => [{ stop: vi.fn() }] }) as unknown as MediaStream,
      createAudioContext: () => ({
        sampleRate: 16_000,
        destination: {},
        createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
        createScriptProcessor: () => ({
          connect: vi.fn(),
          disconnect: vi.fn(),
          set onaudioprocess(fn: typeof audioProcessCb) { audioProcessCb = fn }
        }),
        close: async () => {}
      }) as unknown as AudioContext
    })

    const detach = controller.attachSpacebarPtt(mockWin, () => true, mockDoc)
    const keydownPrevent = vi.fn()
    for (const fn of listeners.get('keydown') ?? []) {
      fn({ code: 'Space', key: ' ', defaultPrevented: false, repeat: false, metaKey: false, ctrlKey: false, altKey: false, target: null, preventDefault: keydownPrevent } as unknown as Event)
    }
    await vi.waitFor(() => expect(controller.getState()).toBe('listening'))
    audioProcessCb!({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(0.2) } })

    mockDoc.hidden = true
    for (const fn of docListeners.get('visibilitychange') ?? []) {
      fn({} as Event)
    }
    await vi.waitFor(() => expect(controller.getState()).toBe('idle'))
    expect(onCancel).toHaveBeenCalledOnce()
    expect(onSubmit).not.toHaveBeenCalled()
    detach()
  })

  it.each(['resolve', 'reject'] as const)(
    'AUD-06: late %s of cancelled session A addModule tears down ONLY session A and leaves active session B completely intact',
    async (settlement) => {
      const originalWorkletNode = (globalThis as Record<string, unknown>).AudioWorkletNode
      class MockAudioWorkletNode {
        port = { onmessage: null as ((event: MessageEvent) => void) | null }
        connect = vi.fn()
        disconnect = vi.fn()
      }
      ;(globalThis as Record<string, unknown>).AudioWorkletNode = MockAudioWorkletNode

      try {
        let resolveA!: () => void
        let rejectA!: (err: Error) => void
        const trackStopA = vi.fn()
        const ctxCloseA = vi.fn(async () => {})
        const trackStopB = vi.fn()
        const ctxCloseB = vi.fn(async () => {})

        let streamCall = 0
        let ctxCall = 0
        const controller = new LocalPttMicController({
          onSubmit: vi.fn(),
          onCancel: vi.fn(),
          getUserMedia: async () => {
            streamCall += 1
            const stopFn = streamCall === 1 ? trackStopA : trackStopB
            return {
              getTracks: () => [{ stop: stopFn }]
            } as unknown as MediaStream
          },
          createAudioContext: () => {
            ctxCall += 1
            if (ctxCall === 1) {
              return {
                sampleRate: 16_000,
                destination: {},
                createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
                audioWorklet: {
                  addModule: () =>
                    new Promise<void>((resolve, reject) => {
                      resolveA = resolve
                      rejectA = reject
                    })
                },
                close: ctxCloseA
              } as unknown as AudioContext
            }
            return {
              sampleRate: 16_000,
              destination: {},
              createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
              audioWorklet: {
                addModule: async () => {}
              },
              close: ctxCloseB
            } as unknown as AudioContext
          }
        })

        // 1. Start session A (stalls inside addModule)
        const startA = controller.start()
        await vi.waitFor(() => expect(ctxCall).toBe(1))

        // 2. Cancel session A, then start session B to 'listening'
        await controller.cancel()
        // R2-05: session A tracks & AudioContext MUST ALREADY be torn down before addModule settles!
        expect(controller.getState()).toBe('idle')
        expect(trackStopA).toHaveBeenCalledOnce()
        expect(ctxCloseA).toHaveBeenCalledOnce()

        await controller.start()
        expect(controller.getState()).toBe('listening')
        expect(trackStopB).not.toHaveBeenCalled()
        expect(ctxCloseB).not.toHaveBeenCalled()

        // 3. Now settle stale session A's delayed addModule (resolve OR reject)
        if (settlement === 'resolve') resolveA()
        else rejectA(new Error('late worklet load error'))
        await startA

        // Session A's teardown MUST stay idempotent (still 1x), while active session B remains 100% intact!
        expect(trackStopA).toHaveBeenCalledOnce()
        expect(ctxCloseA).toHaveBeenCalledOnce()
        expect(trackStopB).not.toHaveBeenCalled()
        expect(ctxCloseB).not.toHaveBeenCalled()
        expect(controller.getState()).toBe('listening')

        // Clean up session B
        await controller.cancel()
        expect(trackStopB).toHaveBeenCalledOnce()
        expect(ctxCloseB).toHaveBeenCalledOnce()
      } finally {
        if (originalWorkletNode === undefined) {
          delete (globalThis as Record<string, unknown>).AudioWorkletNode
        } else {
          ;(globalThis as Record<string, unknown>).AudioWorkletNode = originalWorkletNode
        }
      }
    }
  )

  it.each(['cancel', 'stop', 'blur', 'dispose'] as const)(
    'R2-05: %s immediately tears down pending stream & AudioContext BEFORE addModule settles',
    async (trigger) => {
      const originalWorkletNode = (globalThis as Record<string, unknown>).AudioWorkletNode
      class MockAudioWorkletNode {
        port = { onmessage: null as ((event: MessageEvent) => void) | null }
        connect = vi.fn()
        disconnect = vi.fn()
      }
      ;(globalThis as Record<string, unknown>).AudioWorkletNode = MockAudioWorkletNode

      try {
        let resolveA!: () => void
        const trackStopA = vi.fn()
        const ctxCloseA = vi.fn(async () => {})
        const trackStopB = vi.fn()
        const ctxCloseB = vi.fn(async () => {})
        let streamCall = 0
        let ctxCall = 0

        const controller = new LocalPttMicController({
          onSubmit: vi.fn(),
          onCancel: vi.fn(),
          getUserMedia: async () => {
            streamCall += 1
            const stopFn = streamCall === 1 ? trackStopA : trackStopB
            return { getTracks: () => [{ stop: stopFn }] } as unknown as MediaStream
          },
          createAudioContext: () => {
            ctxCall += 1
            if (ctxCall === 1) {
              return {
                sampleRate: 16_000,
                destination: {},
                createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
                audioWorklet: {
                  addModule: () => new Promise<void>((resolve) => { resolveA = resolve })
                },
                close: ctxCloseA
              } as unknown as AudioContext
            }
            return {
              sampleRate: 16_000,
              destination: {},
              createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
              audioWorklet: { addModule: async () => {} },
              close: ctxCloseB
            } as unknown as AudioContext
          }
        })

        const listeners = new Map<string, Set<(event: Event) => void>>()
        const mockWin = {
          addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
            const set = listeners.get(type) ?? new Set()
            set.add(fn as (event: Event) => void)
            listeners.set(type, set)
          },
          removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
            listeners.get(type)?.delete(fn as (event: Event) => void)
          }
        }
        const detach = trigger === 'blur' ? controller.attachSpacebarPtt(mockWin, () => true) : null

        const startA = controller.start()
        await vi.waitFor(() => expect(ctxCall).toBe(1))

        // Trigger teardown while addModule is STILL pending (never resolved yet!)
        if (trigger === 'cancel') {
          await controller.cancel()
        } else if (trigger === 'stop') {
          expect(await controller.stop()).toBe(false)
        } else if (trigger === 'blur') {
          for (const fn of listeners.get('blur') ?? []) fn({} as Event)
          await vi.waitFor(() => expect(ctxCloseA).toHaveBeenCalledOnce())
        } else {
          controller.dispose()
        }

        // IMMEDIATELY (before resolveA is ever called): tracks stopped and AudioContext closed!
        expect(controller.getState()).toBe('idle')
        expect([trackStopA.mock.calls.length, trackStopB.mock.calls.length]).toEqual([1, 0])
        expect([ctxCloseA.mock.calls.length, ctxCloseB.mock.calls.length]).toEqual([1, 0])

        if (trigger !== 'dispose') {
          // Start session B to 'listening', then resolve A's delayed addModule -> B stays intact!
          await controller.start()
          expect(controller.getState()).toBe('listening')
          resolveA()
          await startA
          expect(controller.getState()).toBe('listening')
          expect([trackStopA.mock.calls.length, trackStopB.mock.calls.length]).toEqual([1, 0])
          expect([ctxCloseA.mock.calls.length, ctxCloseB.mock.calls.length]).toEqual([1, 0])
          await controller.cancel()
        } else {
          resolveA()
          await startA
          expect(trackStopA).toHaveBeenCalledOnce()
          expect(ctxCloseA).toHaveBeenCalledOnce()
        }
        detach?.()
      } finally {
        if (originalWorkletNode === undefined) {
          delete (globalThis as Record<string, unknown>).AudioWorkletNode
        } else {
          ;(globalThis as Record<string, unknown>).AudioWorkletNode = originalWorkletNode
        }
      }
    }
  )

  it('R2-05: cancel() immediately tears down pending stream & AudioContext BEFORE ctx.resume() settles and protects session B', async () => {
    let resolveResumeA!: () => void
    const trackStopA = vi.fn()
    const ctxCloseA = vi.fn(async () => {})
    const trackStopB = vi.fn()
    const ctxCloseB = vi.fn(async () => {})
    let streamCall = 0
    let ctxCall = 0

    const controller = new LocalPttMicController({
      onSubmit: vi.fn(),
      onCancel: vi.fn(),
      getUserMedia: async () => {
        streamCall += 1
        const stopFn = streamCall === 1 ? trackStopA : trackStopB
        return { getTracks: () => [{ stop: stopFn }] } as unknown as MediaStream
      },
      createAudioContext: () => {
        ctxCall += 1
        if (ctxCall === 1) {
          return {
            sampleRate: 16_000,
            state: 'suspended',
            destination: {},
            createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
            createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
            resume: () => new Promise<void>((resolve) => { resolveResumeA = resolve }),
            close: ctxCloseA
          } as unknown as AudioContext
        }
        return {
          sampleRate: 16_000,
          state: 'running',
          destination: {},
          createMediaStreamSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
          createScriptProcessor: () => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null }),
          resume: async () => {},
          close: ctxCloseB
        } as unknown as AudioContext
      }
    })

    const startA = controller.start()
    await vi.waitFor(() => expect(ctxCall).toBe(1))

    // Cancel while ctx.resume() is still pending
    await controller.cancel()
    expect(controller.getState()).toBe('idle')
    expect([trackStopA.mock.calls.length, trackStopB.mock.calls.length]).toEqual([1, 0])
    expect([ctxCloseA.mock.calls.length, ctxCloseB.mock.calls.length]).toEqual([1, 0])

    // Start session B to 'listening', then resolve A's stale resume
    await controller.start()
    expect(controller.getState()).toBe('listening')
    resolveResumeA()
    await startA

    expect(controller.getState()).toBe('listening')
    expect([trackStopA.mock.calls.length, trackStopB.mock.calls.length]).toEqual([1, 0])
    expect([ctxCloseA.mock.calls.length, ctxCloseB.mock.calls.length]).toEqual([1, 0])

    await controller.cancel()
    expect(trackStopB).toHaveBeenCalledOnce()
    expect(ctxCloseB).toHaveBeenCalledOnce()
  })
})

describe('ActivityPage Option A shortcuts (Space = Voice PTT, P = Pause/Resume)', () => {
  const baseContext = {
    modalOrSettingsOpen: false,
    canDifficulty: false,
    canIntensity: true,
    canPause: true,
    viewMode: '3d' as const,
    voicePttEnabled: false
  }

  const keyEvent = (overrides: Partial<{
    key: string
    code: string
    defaultPrevented: boolean
    repeat: boolean
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    target: EventTarget | null
  }>) => ({
    key: '',
    code: '',
    defaultPrevented: false,
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null,
    ...overrides
  })

  it('NEVER triggers ride pause or free_ride when Space is pressed during ERG/SIM', () => {
    // Even with voicePttEnabled=false and canPause=true, Space MUST NOT pause the ride!
    const spaceWhileVoiceOff = resolveActivityShortcutAction(
      keyEvent({ key: ' ', code: 'Space' }),
      { ...baseContext, voicePttEnabled: false, canPause: true }
    )
    expect(spaceWhileVoiceOff).toBeNull()

    // With voicePttEnabled=true, Space triggers voice_ptt_start (NEVER toggle_pause)
    const spaceWhileVoiceOn = resolveActivityShortcutAction(
      keyEvent({ key: ' ', code: 'Space' }),
      { ...baseContext, voicePttEnabled: true, canPause: true }
    )
    expect(spaceWhileVoiceOn).toEqual({ type: 'voice_ptt_start' })

    // Key repeat on Space is ignored
    const spaceRepeat = resolveActivityShortcutAction(
      keyEvent({ key: ' ', code: 'Space', repeat: true }),
      { ...baseContext, voicePttEnabled: true }
    )
    expect(spaceRepeat).toBeNull()
  })

  it('binds P / KeyP strictly to ride pause/resume', () => {
    expect(
      resolveActivityShortcutAction(keyEvent({ key: 'p', code: 'KeyP' }), baseContext)
    ).toEqual({ type: 'toggle_pause' })
    expect(
      resolveActivityShortcutAction(keyEvent({ key: 'P', code: 'KeyP' }), baseContext)
    ).toEqual({ type: 'toggle_pause' })
    expect(
      resolveActivityShortcutAction(keyEvent({ key: 'p', code: 'KeyP' }), { ...baseContext, canPause: false })
    ).toBeNull()
  })

  it('suppresses both Space and P when focus is inside input, textarea, select, or contentEditable', () => {
    const editableTargets = [
      { tagName: 'INPUT', closest: (s: string) => (s.includes('input') ? {} : null) },
      { tagName: 'TEXTAREA', closest: (s: string) => (s.includes('textarea') ? {} : null) },
      { tagName: 'SELECT', closest: (s: string) => (s.includes('select') ? {} : null) },
      { tagName: 'DIV', isContentEditable: true, closest: (s: string) => (s.includes('[contenteditable]') ? {} : null) }
    ] as unknown as EventTarget[]

    for (const target of editableTargets) {
      expect(shouldSuppressPttShortcut(target)).toBe(true)
      expect(
        resolveActivityShortcutAction(keyEvent({ key: ' ', code: 'Space', target }), { ...baseContext, voicePttEnabled: true })
      ).toBeNull()
      expect(
        resolveActivityShortcutAction(keyEvent({ key: 'p', code: 'KeyP', target }), baseContext)
      ).toBeNull()
    }

    // Modal/settings open suppresses both as well
    expect(
      resolveActivityShortcutAction(keyEvent({ key: ' ', code: 'Space' }), { ...baseContext, voicePttEnabled: true, modalOrSettingsOpen: true })
    ).toBeNull()
    expect(
      resolveActivityShortcutAction(keyEvent({ key: 'p', code: 'KeyP' }), { ...baseContext, modalOrSettingsOpen: true })
    ).toBeNull()

    // P0-8: Space on a focused <button> (e.g. Pause or Free Ride) MUST still preventDefault so Chromium never synthesizes button click on keyup!
    const focusedButton = { tagName: 'BUTTON', closest: (s: string) => (s.includes('button') ? {} : null) } as unknown as EventTarget
    expect(shouldPreventActivitySpaceDefault(keyEvent({ key: ' ', code: 'Space', target: focusedButton }), false)).toBe(true)
    expect(shouldPreventActivitySpaceDefault(keyEvent({ key: ' ', code: 'Space', target: editableTargets[0] }), false)).toBe(false)
    expect(shouldPreventActivitySpaceDefault(keyEvent({ key: ' ', code: 'Space', target: focusedButton }), true)).toBe(false)
  })
})
