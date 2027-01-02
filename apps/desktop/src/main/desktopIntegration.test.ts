import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import type { ActivityState } from '../shared/contracts'
import { userScope } from './ownerScope'
import { resolveEffectiveFtp } from '../shared/effectiveFtp'
import { isActivityStateActive } from './hostRuntime'
import { createHistoryIpcHandlers } from './ipcHandlers'
const captured = vi.hoisted(() => ({
  channel: null as any, service: null as any, host: null as any, root: '', windows: [] as any[],
  restore: vi.fn(async (_refresh: boolean) => false), logout: vi.fn(async () => {}),
  bootstrapNickname: '初始车手',
  bootstrapVersion: 2,
  updateAccountNickname: vi.fn(async (input: { nickname: string; expectedVersion?: number }) => ({
    ok: true as const,
    user: { id: '42', nickname: input.nickname, version: (input.expectedVersion ?? 0) + 1 },
    changed: true
  })) as ReturnType<typeof vi.fn>,
  closeRevokedSession: vi.fn(async (_id: string, _auth: Promise<string>, _signal: AbortSignal) => {}),
  closeSession: vi.fn(async (_id: string) => {}), openExternal: vi.fn(async (_url: string) => {})
}))
vi.mock('electron', () => ({
  app: { getPath: () => captured.root }, ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  shell: { openExternal: captured.openExternal },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
    dead = false
    constructor() { super(); captured.windows.push(this) }
    isDestroyed() { return this.dead }
    destroy() { if (!this.dead) { this.dead = true; this.emit('closed') } }
    async loadURL(url: string) { this.webContents.emit('did-navigate', {}, url) }
    show() {}
    focus() {}
  }
}))
vi.mock('./identityBrowserHost', () => ({ IdentityBrowserHost: class {
  constructor(options: unknown) { captured.host = options }
  restore = captured.restore
  logout = captured.logout
  async bootstrap() { return { session: { status: 'READY' }, user: { userId: '42', nickname: captured.bootstrapNickname, version: captured.bootstrapVersion, status: 'ACTIVE' }, sites: { main: { access: true } } } }
  async authorization() { return 'Bearer synthetic' }
  updateAccountNickname = captured.updateAccountNickname
  dispose() {}
} }))
vi.mock('./desktopVoice', () => ({ DesktopVoice: class { dispose() {} disable() {} handleAgentState() {} snapshot() { return { enabled: false } } } }))
vi.mock('./desktopChannel', () => ({ DesktopChannel: class {
  constructor(options: unknown) { captured.channel = options }
  async create() { return 'active-session' }
  bind() {}
  closeSession = captured.closeSession
  closeRevokedSession = captured.closeRevokedSession
  disconnect() {}
  turn() {}
} }))
vi.mock('./desktopAgentService', async importOriginal => {
  const real = await importOriginal<typeof import('./desktopAgentService')>()
  return { ...real, DesktopAgentService: class extends real.DesktopAgentService {
    constructor(options: ConstructorParameters<typeof real.DesktopAgentService>[0]) { super(options); captured.service = options }
  } }
})
import { installDesktopAgent } from './desktopIntegration'
beforeEach(async () => {
  captured.root = await mkdtemp(join(tmpdir(), 'cyclekit-batch4-integration-'))
  captured.windows.length = 0
  vi.clearAllMocks()
  captured.restore.mockResolvedValue(false)
  captured.bootstrapNickname = '初始车手'
  captured.bootstrapVersion = 2
  captured.updateAccountNickname.mockReset()
  captured.updateAccountNickname.mockImplementation(async (input: { nickname: string; expectedVersion?: number }) => ({
    ok: true as const,
    user: { id: '42', nickname: input.nickname, version: (input.expectedVersion ?? 0) + 1 },
    changed: true
  }))
  vi.stubEnv('CYCLESTOP_PLATFORM_ORIGIN', 'https://example.org')
  vi.stubEnv('CYCLESTOP_CORE_ORIGIN', 'https://example.org')
})
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(captured.root, { recursive: true, force: true })
})
function invoke(name: string, event?: unknown, ...args: unknown[]) {
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(call => call[0] === name)?.[1]
  if (!handler) throw new Error('MISSING_HANDLER')
  return handler(event as Electron.IpcMainInvokeEvent, ...args)
}
it('does not read prior App cache when Runtime has not become ready',async()=>{
 const readTrainingState=vi.fn()
 const integration=installDesktopAgent({validate(){},publish(){},runtime:{} as any,runtimeReadBridge:()=>null,stopIo(){},isActivityActive:()=>false})
 await expect(captured.channel.readTool('training_read_state')).rejects.toThrow('STATE_UNAVAILABLE')
 expect(readTrainingState).not.toHaveBeenCalled()
 await integration.stop()
})
it('reads current Runtime cache endpoint for both context and state tool',async()=>{
 const value={version:1,status:'not_started',snapshot:null}
 const readTrainingState=vi.fn(async()=>value)
 const bridge={readTrainingState,readWorkoutDetails:vi.fn()}
 const integration=installDesktopAgent({validate(){},publish(){},runtime:{} as any,runtimeReadBridge:()=>bridge,stopIo(){},isActivityActive:()=>false})
 expect(await captured.channel.readTool('training_read_state')).toEqual(value)
 expect(await captured.service.readContext()).toEqual(value)
 expect(readTrainingState).toHaveBeenCalledTimes(2)
 await integration.stop()
})
it('rejects response from a superseded Runtime',async()=>{
 let bridge: { readTrainingState(): Promise<unknown>; readWorkoutDetails(): Promise<unknown> } | null = {
   readTrainingState: vi.fn(async () => { bridge = null; return { version: 1, status: 'active' } }),
   readWorkoutDetails: vi.fn()
 }
 const integration=installDesktopAgent({validate(){},publish(){},runtime:{} as any,runtimeReadBridge:()=>bridge,stopIo(){},isActivityActive:()=>false})
 await expect(captured.service.readContext()).rejects.toThrow('STATE_UNAVAILABLE')
 await integration.stop()
})

it('invalidates canonical identity when dedicated SDK host becomes unavailable', async () => {
  const integration = installDesktopAgent({ validate() {}, publish() {}, runtime: {} as any,
    runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => false })
  await vi.waitFor(() => expect(invoke('identity:state')).toMatchObject({ status: 'signed-out' }))
  captured.host.onUnavailable()
  expect(invoke('identity:state')).toMatchObject({ status: 'unavailable', authOrigin: null })
  await integration.stop()
})

it.each<ActivityState>(['created', 'waiting_for_motion', 'running', 'paused', 'error', 'ending'])(
  'hard-locks login, logout and hint clearing in %s', async state => {
    const integration = installDesktopAgent({ validate() {}, publish() {}, runtime: {} as any,
      runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => isActivityStateActive(state) })
    for (const name of ['identity:login', 'identity:logout', 'identity:clear-offline-hint']) {
      await expect(Promise.resolve().then(() => invoke(name))).rejects.toMatchObject({
        code: 'ACTIVITY_IN_PROGRESS', message: 'ACTIVITY_IN_PROGRESS'
      })
    }
    expect(captured.windows).toHaveLength(0)
    expect(captured.logout).not.toHaveBeenCalled()
    await integration.stop()
  }
)

it.each<ActivityState | null>([null, 'ended'])('allows account changes in %s', async state => {
  const integration = installDesktopAgent({ validate() {}, publish() {}, runtime: {} as any,
    runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => isActivityStateActive(state) })
  await vi.waitFor(() => expect(invoke('identity:state')).toMatchObject({ status: 'signed-out' }))
  await invoke('identity:login')
  expect(captured.windows).toHaveLength(1)
  const before = invoke('identity:state')
  captured.windows[0].destroy()
  expect(invoke('identity:state')).toEqual(before)
  expect(captured.restore).toHaveBeenCalledOnce()
  expect(() => invoke('identity:clear-offline-hint')).not.toThrow()
  await invoke('identity:logout')
  expect(captured.logout).toHaveBeenCalledOnce()
  await integration.stop()
})

it('authenticates only after same-origin post-auth navigation and canonical bootstrap', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ athlete: null })))
  const integration = installDesktopAgent({ validate() {}, publish() {}, runtime: {} as any,
    runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => false })
  await vi.waitFor(() => expect(invoke('identity:state')).toMatchObject({ status: 'signed-out' }))
  await invoke('identity:login')
  const login = captured.windows[0]
  captured.restore.mockResolvedValue(true)
  login.webContents.emit('did-navigate', {}, 'https://example.org/')
  expect(invoke('identity:state')).toMatchObject({ status: 'signed-out' })
  login.webContents.emit('did-navigate-in-page', {}, 'https://example.org/', true)
  await vi.waitFor(() => expect(invoke('identity:state')).toMatchObject({ status: 'ready', authOrigin: 'interactive' }))
  expect(login.isDestroyed()).toBe(true)
  await invoke('identity:refresh')
  expect(invoke('identity:state')).toMatchObject({ authOrigin: 'interactive' })
  await integration.stop()
})

it('discovers and reconciles a v0.1.0 pending journal on canonical restore without migration', async () => {
  const journalRoot = join(captured.root, 'agent-pending')
  const legacyPath = join(journalRoot, createHash('sha256').update('42').digest('hex') + '.json')
  await mkdir(journalRoot)
  await writeFile(legacyPath, JSON.stringify({ version: 1, source: 'cyclekit', generation: 'v010', sessionId: 'old-session' }))
  captured.restore.mockResolvedValue(true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ athlete: null })))
  const integration = installDesktopAgent({ validate() {}, publish() {}, runtime: {} as any,
    runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => false })
  await vi.waitFor(async () => {
    expect(captured.closeSession).toHaveBeenCalledExactlyOnceWith('old-session')
    await expect(readFile(legacyPath)).rejects.toMatchObject({ code: 'ENOENT' })
  }, { timeout: 5000 })
  expect(invoke('identity:state')).toMatchObject({ authOrigin: 'restored' })
  await integration.stop()
})

it('checks the training sender before all identity, preferences, profile and external-link work', async () => {
  const allowed = {}
  const integration = installDesktopAgent({ validate(event) { if (event !== allowed) throw Error('TRAINING_ONLY') },
    publish() {}, runtime: {} as any, runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => false })
  for (const [name] of vi.mocked(ipcMain.handle).mock.calls.filter(([key]) => /^(identity|preferences|profile|desktop):/.test(key))) {
    expect(() => invoke(name, {})).toThrow('TRAINING_ONLY')
  }
  await invoke('desktop:open-external-target', allowed, 'main_calendar')
  expect(captured.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.org/calendar')
  await integration.stop()
})

it('revokes the entire account projection before an already-open Agent session finishes closing', async () => {
  captured.restore.mockResolvedValue(true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ athlete: { powerState: { ftpWatts: 270 } } })))
  const publish = vi.fn()
  const integration = installDesktopAgent({ validate() {}, publish, runtime: {} as any,
    runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => false })
  try {
    await vi.waitFor(async () => expect(await invoke('profile:get')).toMatchObject({ effectiveCloudFtpWatts: 270 }))
    await invoke('preferences:update', undefined, { manualFtpWatts: 310 })
    await integration.service.start()
    expect(integration.service.snapshot().sessionId).toBe('active-session')
    let finishClose!: () => void
    captured.closeRevokedSession.mockImplementationOnce(() => new Promise(resolve => { finishClose = resolve }))
    const historyStoreList = vi.fn(async (_scope: string) => ({ items: [], nextCursor: null, lastPersistError: null }))
    const history = createHistoryIpcHandlers({ currentOwner: integration.currentOwner, list: historyStoreList, get: vi.fn() })
    const logout = invoke('identity:logout')
    const identity = invoke('identity:state')
    expect(identity).toMatchObject({ status: 'signed-out', user: null, offlineAccountHint: null })
    expect(publish).toHaveBeenCalledWith('identity:state', identity)
    expect(publish).toHaveBeenCalledWith('profile:state', expect.objectContaining({ athlete: null }))
    expect(integration.currentOwner()).toBe('guest')
    expect(() => invoke('agent:start')).toThrow('IDENTITY_UNAVAILABLE')
    await expect(captured.channel.authorize()).rejects.toThrow('IDENTITY_UNAVAILABLE')
    await history.list(undefined)
    expect(historyStoreList.mock.calls[0]?.[0]).toBe('guest')
    const profile = await invoke('profile:get')
    const preferences = await invoke('preferences:get')
    expect(profile).toMatchObject({ athlete: null, effectiveCloudFtpWatts: null })
    expect(resolveEffectiveFtp({ identity, profile, preferences, workout: {} })).toEqual({ watts: 200, source: 'workout_default' })
    await logout
    expect(captured.logout).toHaveBeenCalledOnce()
    expect(captured.closeRevokedSession).toHaveBeenCalledExactlyOnceWith('active-session', expect.any(Promise), expect.any(AbortSignal))
    expect(integration.service.snapshot().sessionId).toBeNull()
    finishClose()
  } finally { await integration.stop() }
})

it('supplies the active athlete effective weight to Main without changing profile IPC', async () => {
  captured.restore.mockResolvedValue(true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    athlete: { basicState: { weightKg: 76.4 }, powerState: { ftpWatts: 250 } }
  })))
  const integration = installDesktopAgent({ validate() {}, publish() {}, runtime: {} as any,
    runtimeReadBridge: () => null, stopIo() {}, isActivityActive: () => false })
  try {
    await vi.waitFor(async () => expect(await integration.getEffectiveRiderWeightKg()).toBe(76.4))
    await invoke('identity:logout')
    expect(await integration.getEffectiveRiderWeightKg()).toBe(70)
  } finally { await integration.stop() }
})

it('handles account:update-nickname IPC with expectedVersion, zero-RTT state broadcast, and background refresh on 409 CONFLICT', async () => {
  captured.restore.mockResolvedValue(true)
  const publish = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ athlete: null })))
  const integration = installDesktopAgent({
    validate() {},
    publish,
    runtime: {} as any,
    runtimeReadBridge: () => null,
    stopIo() {},
    isActivityActive: () => false
  })
  try {
    await vi.waitFor(() => expect(invoke('identity:state')).toMatchObject({
      status: 'ready',
      user: { id: '42', nickname: '初始车手', version: 2 }
    }))

    // 1. Invalid nickname returns structured INVALID_REQUEST without calling port
    expect(await invoke('account:update-nickname', undefined, 'bad<name>')).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
      reason: 'NICKNAME_FORBIDDEN_CHARS'
    })
    expect(captured.updateAccountNickname).not.toHaveBeenCalled()

    // 2. Valid nickname sends normalized text + expectedVersion and updates IdentityService zero-RTT
    const updated = await invoke('account:update-nickname', undefined, '  追风   车手  ')
    expect(captured.updateAccountNickname).toHaveBeenCalledWith({
      nickname: '追风 车手',
      expectedVersion: 2
    })
    expect(updated).toEqual({
      ok: true,
      user: { id: '42', nickname: '追风 车手', version: 3 },
      changed: true
    })
    expect(invoke('identity:state')).toMatchObject({
      status: 'ready',
      user: { id: '42', nickname: '追风 车手', version: 3 }
    })
    expect(publish).toHaveBeenCalledWith(
      'identity:state',
      expect.objectContaining({
        status: 'ready',
        user: { id: '42', nickname: '追风 车手', version: 3 }
      })
    )

    // 3. 409 CONFLICT returns CONFLICT and triggers background identity refresh to align version
    captured.bootstrapNickname = '别端改名'
    captured.bootstrapVersion = 7
    captured.updateAccountNickname.mockResolvedValueOnce({ ok: false, code: 'CONFLICT' })
    expect(await invoke('account:update-nickname', undefined, '再次改名')).toEqual({
      ok: false,
      code: 'CONFLICT'
    })
    await vi.waitFor(() => expect(invoke('identity:state')).toMatchObject({
      status: 'ready',
      user: { id: '42', nickname: '别端改名', version: 7 }
    }))
  } finally {
    await integration.stop()
  }
})

it('uses CYCLESTOP_CORE_ORIGIN for OAuth login origin when CYCLESTOP_PLATFORM_ORIGIN points to local loopback Vite preview', async () => {
  const prevPlatform = process.env.CYCLESTOP_PLATFORM_ORIGIN
  const prevCore = process.env.CYCLESTOP_CORE_ORIGIN
  const prevOAuth = process.env.CYCLESTOP_OAUTH_ORIGIN
  process.env.CYCLESTOP_PLATFORM_ORIGIN = 'http://127.0.0.1:5173'
  process.env.CYCLESTOP_CORE_ORIGIN = 'https://example.invalid'
  delete process.env.CYCLESTOP_OAUTH_ORIGIN
  const beforeLogin = vi.fn()
  const integration = installDesktopAgent({
    authMode: 'oauth',
    secretStorage: {
      isEncryptionAvailable: () => false,
      encryptString: s => Buffer.from(s, 'utf8'),
      decryptString: b => b.toString('utf8')
    },
    onBeforeOAuthLogin: beforeLogin,
    validate() {},
    publish() {},
    runtime: {} as any,
    runtimeReadBridge: () => null,
    stopIo() {},
    isActivityActive: () => false
  })
  try {
    expect(integration.platformOrigin).toBe('http://127.0.0.1:5173')
    expect(integration.coreOrigin).toBe('https://example.invalid')
    expect(integration.oauthOrigin).toBe('https://example.invalid')
  } finally {
    await integration.stop()
    if (prevPlatform === undefined) delete process.env.CYCLESTOP_PLATFORM_ORIGIN
    else process.env.CYCLESTOP_PLATFORM_ORIGIN = prevPlatform
    if (prevCore === undefined) delete process.env.CYCLESTOP_CORE_ORIGIN
    else process.env.CYCLESTOP_CORE_ORIGIN = prevCore
    if (prevOAuth === undefined) delete process.env.CYCLESTOP_OAUTH_ORIGIN
    else process.env.CYCLESTOP_OAUTH_ORIGIN = prevOAuth
  }
})

it('allows live HUD hot-switch preferences:update during active ride while locking skin/lightSkin/darkSkin/scene', async () => {
  let activityActive = false
  const integration = installDesktopAgent({
    validate() {},
    publish() {},
    runtime: {} as any,
    runtimeReadBridge: () => null,
    stopIo() {},
    isActivityActive: () => activityActive
  })
  const lightSkinKey = {
    source: 'demo' as const,
    type: 'skin' as const,
    id: 'cn.cyclestop.demo.skin.slate',
    version: '1.0.0',
    digest: `sha256:${'1'.repeat(64)}`
  }
  const darkSkinKey = {
    source: 'demo' as const,
    type: 'skin' as const,
    id: 'cn.cyclestop.demo.skin.slate',
    version: '1.0.1',
    digest: `sha256:${'2'.repeat(64)}`
  }
  const hudKeyA = {
    source: 'demo' as const,
    type: 'hud' as const,
    id: 'cn.cyclestop.demo.hud.minimal',
    version: '1.0.0',
    digest: `sha256:${'3'.repeat(64)}`
  }
  const hudKeyB = {
    source: 'demo' as const,
    type: 'hud' as const,
    id: 'cn.cyclestop.demo.hud.minimal',
    version: '1.0.1',
    digest: `sha256:${'4'.repeat(64)}`
  }
  try {
    // Before ride: save dual-slot skins + initial HUD
    const before = await invoke('preferences:update', undefined, {
      openPackSelections: {
        lightSkin: lightSkinKey,
        darkSkin: darkSkinKey,
        hud: hudKeyA
      }
    })
    expect(before.openPackSelections?.lightSkin?.digest).toBe(lightSkinKey.digest)
    expect(before.openPackSelections?.hud?.digest).toBe(hudKeyA.digest)

    // During active ride: HUD-only hot-switch SUCCEEDS with 0 ACTIVITY_IN_PROGRESS errors and preserves skins
    activityActive = true
    const afterHudSwitch = await invoke('preferences:update', undefined, {
      openPackSelections: { hud: hudKeyB }
    })
    expect(afterHudSwitch.openPackSelections?.hud?.digest).toBe(hudKeyB.digest)
    expect(afterHudSwitch.openPackSelections?.lightSkin?.digest).toBe(lightSkinKey.digest)
    expect(afterHudSwitch.openPackSelections?.darkSkin?.digest).toBe(darkSkinKey.digest)

    // During active ride: mutating skin / lightSkin / darkSkin / scene MUST still throw ACTIVITY_IN_PROGRESS
    await expect(
      invoke('preferences:update', undefined, {
        openPackSelections: { lightSkin: darkSkinKey }
      })
    ).rejects.toThrow('ACTIVITY_IN_PROGRESS')
    await expect(
      invoke('preferences:update', undefined, {
        openPackSelections: { darkSkin: lightSkinKey }
      })
    ).rejects.toThrow('ACTIVITY_IN_PROGRESS')
  } finally {
    await integration.stop()
  }
})

it('routes OAuth authorize webOrigin to non-loopback CYCLESTOP_PLATFORM_ORIGIN even when CYCLESTOP_CORE_ORIGIN / CYCLESTOP_OAUTH_ORIGIN point to API origin', async () => {
  const prevPlatform = process.env.CYCLESTOP_PLATFORM_ORIGIN
  const prevCore = process.env.CYCLESTOP_CORE_ORIGIN
  const prevOAuth = process.env.CYCLESTOP_OAUTH_ORIGIN
  const prevApi = process.env.CYCLESTOP_API_ORIGIN
  process.env.CYCLESTOP_PLATFORM_ORIGIN = 'https://web.example.invalid'
  process.env.CYCLESTOP_CORE_ORIGIN = 'https://api.example.invalid'
  process.env.CYCLESTOP_OAUTH_ORIGIN = 'https://api.example.invalid'
  process.env.CYCLESTOP_API_ORIGIN = 'https://api.example.invalid'
  const integration = installDesktopAgent({
    authMode: 'oauth',
    secretStorage: {
      isEncryptionAvailable: () => false,
      encryptString: s => Buffer.from(s, 'utf8'),
      decryptString: b => b.toString('utf8')
    },
    validate() {},
    publish() {},
    runtime: {} as any,
    runtimeReadBridge: () => null,
    stopIo() {},
    isActivityActive: () => false
  })
  try {
    expect(integration.platformOrigin).toBe('https://web.example.invalid')
    expect(integration.oauthWebOrigin).toBe('https://web.example.invalid')
    expect(integration.apiOrigin).toBe('https://api.example.invalid')
  } finally {
    await integration.stop()
    if (prevPlatform === undefined) delete process.env.CYCLESTOP_PLATFORM_ORIGIN
    else process.env.CYCLESTOP_PLATFORM_ORIGIN = prevPlatform
    if (prevCore === undefined) delete process.env.CYCLESTOP_CORE_ORIGIN
    else process.env.CYCLESTOP_CORE_ORIGIN = prevCore
    if (prevOAuth === undefined) delete process.env.CYCLESTOP_OAUTH_ORIGIN
    else process.env.CYCLESTOP_OAUTH_ORIGIN = prevOAuth
    if (prevApi === undefined) delete process.env.CYCLESTOP_API_ORIGIN
    else process.env.CYCLESTOP_API_ORIGIN = prevApi
  }
})
