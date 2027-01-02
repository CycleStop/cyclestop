import { oauthClientIdDefault, platformOriginDefault, sessionSource } from '../shared/buildIdentity'
import { app, BrowserWindow, ipcMain, net, safeStorage, shell, type IpcMainInvokeEvent } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicRenameWithRetry } from './platformPaths'
import { IdentityBrowserHost } from './identityBrowserHost'
import { IdentityService, type IdentityBrowserPort } from './identityService'
import { DEFAULT_OAUTH_API_ORIGIN, OAuthAuthService } from './oauthAuthService'
import { OAuthIdentityPort } from './oauthIdentityPort'
import { OAuthLoginWindowController } from './oauthLoginWindow'
import { OAuthTokenStore, type SecretStorage } from './oauthTokenStore'
import { DesktopAgentService, type AgentSessionJournal } from './desktopAgentService'
import { DesktopVoice, type DesktopVoiceCloudMilestone } from './desktopVoice'
import type { DesktopVoiceState } from '../shared/desktopVoice'
import type { VoiceCaptureRuntime } from '../shared/voiceCapture'
import { DesktopChannel } from './desktopChannel'
import type { UtilityRuntimeClient } from './utilityRuntimeClient'

export type DesktopAuthMode = 'oauth' | 'legacy-window'

export function resolveDesktopAuthMode(envValue: string | undefined = process.env.CYCLESTOP_CYCLEKIT_AUTH_MODE): DesktopAuthMode {
  return envValue === 'legacy-window' ? 'legacy-window' : 'oauth'
}

function defaultSecretStorage(): SecretStorage {
  if (
    safeStorage &&
    typeof safeStorage.isEncryptionAvailable === 'function' &&
    typeof safeStorage.encryptString === 'function' &&
    typeof safeStorage.decryptString === 'function'
  ) {
    return safeStorage
  }
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => { throw new Error('SAFE_STORAGE_UNAVAILABLE') },
    decryptString: () => { throw new Error('SAFE_STORAGE_UNAVAILABLE') }
  }
}

export type RuntimeAgentReadBridge = {
  readTrainingState(): Promise<unknown>
  readWorkoutDetails(): Promise<unknown>
}

const utilityAgentReadBridgeCache = new WeakMap<object, RuntimeAgentReadBridge>()

export function createUtilityRuntimeAgentReadBridge(
  client: Pick<UtilityRuntimeClient, 'command'>
): RuntimeAgentReadBridge {
  const existing = utilityAgentReadBridgeCache.get(client)
  if (existing) return existing
  const bridge: RuntimeAgentReadBridge = {
    readTrainingState: () => client.command('agent.read_training_state', undefined, { timeoutMs: 5_000 }),
    readWorkoutDetails: () => client.command('agent.read_workout_details', undefined, { timeoutMs: 5_000 })
  }
  utilityAgentReadBridgeCache.set(client, bridge)
  return bridge
}

export function createDesktopAgentReadTools(options: {
  runtimeReadBridge?: () => RuntimeAgentReadBridge | null
}) {
  const validateTrainingState = (value: unknown) => {
    const record = value as { version?: unknown; status?: unknown } | null | undefined
    if (
      record?.version !== 1 ||
      typeof record.status !== 'string' ||
      !['not_started', 'active', 'ended', 'unavailable'].includes(record.status)
    ) {
      throw new Error('STATE_UNAVAILABLE')
    }
    return value
  }

  const readState = async () => {
    // The current Runtime owns the cache. Its read endpoint cannot return a prior
    // process's file when startup/reset failed or the Runtime is not ready.
    const bridge = options.runtimeReadBridge?.()
    if (!bridge) throw new Error('STATE_UNAVAILABLE')
    let value: unknown
    try {
      value = await bridge.readTrainingState()
    } catch {
      throw new Error('STATE_UNAVAILABLE')
    }
    if (options.runtimeReadBridge?.() !== bridge) throw new Error('STATE_UNAVAILABLE')
    const serialized = JSON.stringify(value)
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 8192) {
      throw new Error('STATE_UNAVAILABLE')
    }
    return validateTrainingState(value)
  }

  const readCourse = async () => {
    const bridge = options.runtimeReadBridge?.()
    if (!bridge) throw new Error('RUNTIME_UNAVAILABLE')
    let value: unknown
    try {
      value = await bridge.readWorkoutDetails()
    } catch {
      throw new Error('COURSE_UNAVAILABLE')
    }
    if (options.runtimeReadBridge?.() !== bridge) throw new Error('RUNTIME_UNAVAILABLE')
    const serialized = JSON.stringify(value)
    if (typeof serialized !== 'string') throw new Error('COURSE_UNAVAILABLE')
    if (Buffer.byteLength(serialized) > 16384) throw new Error('COURSE_TOO_LARGE')
    return value
  }

  return { readState, readCourse }
}

import { AccountHintStore } from './accountHintStore'
import { AthleteProfileService } from './athleteProfileService'
import { openExternalTarget, validatePlatformOrigin } from './externalLinks'
import { createAccountProfileIpcHandlers } from './ipcHandlers'
import { resolveLocalOwner } from './ownerScope'
import { isInRideSafeOpenPackSelectionsPatch, PreferencesStore } from './preferencesStore'
import { validateAccountNickname, type AccountNicknameUpdateResult } from '../shared/accountProfile'

export function installDesktopAgent(options: {
  validate(event: IpcMainInvokeEvent): void
  publish(channel:string,value:unknown):void
  runtimeReadBridge?: () => RuntimeAgentReadBridge | null
  runtime: VoiceCaptureRuntime
  stopIo():void
  isActivityActive(): boolean
  authMode?: DesktopAuthMode
  secretStorage?: SecretStorage
  platformOrigin?: string
  webOrigin?: string
  apiOrigin?: string
  oauthResource?: string
  oauthClientId?: string
  oauthScopes?: readonly string[]
  disableOAuthDcr?: boolean
  getParentWindow?: () => BrowserWindow | null
  getWindowAppearance?: () => { readonly theme: 'light' | 'dark'; readonly backgroundColor?: string | null }
  authModalPreloadPath?: string
  onBeforeOAuthLogin?: () => Promise<void> | void
  onOAuthLoginSuccess?: () => Promise<void> | void
  onOAuthLogout?: () => Promise<void> | void
  onVoiceCloudEvent?(event: DesktopVoiceCloudMilestone): void
  onVoiceState?(state: DesktopVoiceState): void
  preferencesStore?: PreferencesStore
}) {
 const partition='persist:cyclestop-platform'
 const authMode: DesktopAuthMode = options.authMode ?? 'legacy-window'
 const platformOrigin=options.platformOrigin ?? process.env.CYCLESTOP_PLATFORM_ORIGIN ?? platformOriginDefault
 const allowLoopback = !app.isPackaged && (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development'
   || Boolean(process.env.ELECTRON_RENDERER_URL) || process.env.CYCLESTOP_E2E_SMOKE === '1')
 const platform = validatePlatformOrigin(platformOrigin, allowLoopback)
 const isLoopbackPlatform =
   platform.hostname === '127.0.0.1' ||
   platform.hostname === 'localhost' ||
   platform.hostname === '[::1]' ||
   platform.hostname === '::1'
 const coreOrigin = options.platformOrigin ?? process.env.CYCLESTOP_CORE_ORIGIN ?? platformOrigin
 const oauthPlatformOrigin = options.platformOrigin ?? process.env.CYCLESTOP_OAUTH_ORIGIN ?? coreOrigin
 // Interactive /oauth/authorize MUST target the Web origin (e.g. dev/prod Web host), never the API host,
 // unless platformOrigin itself is a local Vite loopback preview.
 const oauthWebOrigin =
   options.webOrigin ?? (!isLoopbackPlatform ? platformOrigin : oauthPlatformOrigin)
 const apiOrigin = options.apiOrigin ?? process.env.CYCLESTOP_API_ORIGIN ?? DEFAULT_OAUTH_API_ORIGIN
 const resolvedOAuthClientId =
   options.oauthClientId?.trim() ||
   process.env.CYCLESTOP_OAUTH_CLIENT_ID?.trim() ||
   oauthClientIdDefault
 const userData = app.getPath('userData')
 const agentOrigin=process.env.CYCLESTOP_AGENT_ORIGIN??platformOrigin
 let login:BrowserWindow|null=null
 let loggingOut=false
 let identity:IdentityService
 let service:DesktopAgentService
 let voice:DesktopVoice | undefined
 let legacyHost: IdentityBrowserHost | null = null
 let oauthAuth: OAuthAuthService | null = null
 let oauthPort: OAuthIdentityPort | null = null
 let oauthLoginWindow: OAuthLoginWindowController | null = null
 let port: IdentityBrowserPort & { authorization(signal?: AbortSignal): Promise<string>; dispose(): void }
 if (authMode === 'oauth') {
   const electronFetch: typeof fetch = (input, init) =>
     typeof net?.fetch === 'function'
       ? net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1])
       : fetch(input, init)
   const tokenStore = new OAuthTokenStore(userData, options.secretStorage ?? defaultSecretStorage())
   oauthLoginWindow = new OAuthLoginWindowController({
     platformOrigin: oauthWebOrigin,
     allowedOrigins: [oauthWebOrigin, oauthPlatformOrigin, apiOrigin],
     preloadPath: options.authModalPreloadPath ?? join(__dirname, '../preload/authModal.cjs'),
     openExternal: url => shell.openExternal(url),
     getParentWindow: options.getParentWindow,
     getWindowAppearance: options.getWindowAppearance
   })
   oauthAuth = new OAuthAuthService({
     tokenStore,
     fetch: electronFetch,
     openExternal: (url, ctx) =>
       oauthLoginWindow!.open(url, {
         callbackUrl: ctx?.callbackUrl ?? '',
         onUserCancel: () => {
           if (ctx) ctx.cancel()
           else oauthAuth?.cancelActiveLogin()
         }
       }),
     platformOrigin: oauthPlatformOrigin,
     webOrigin: oauthWebOrigin,
     apiOrigin,
     ...(options.oauthResource ? { resource: options.oauthResource } : {}),
     ...(resolvedOAuthClientId ? { clientId: resolvedOAuthClientId } : {}),
     ...(options.oauthScopes ? { scopes: options.oauthScopes } : {}),
     ...(options.disableOAuthDcr ? { disableDcr: true } : {}),
     allowLoopback
   })
   oauthPort = new OAuthIdentityPort({
     oauth: oauthAuth,
     fetch: electronFetch,
     platformOrigin: oauthPlatformOrigin,
     allowLoopback,
     onLogout: options.onOAuthLogout
   })
   port = oauthPort
 } else {
   legacyHost = new IdentityBrowserHost({platformOrigin,allowLoopback,partition,preload:join(__dirname,'../preload/identity.cjs'),onUnavailable:()=>{identity?.hostUnavailable()}})
   port = legacyHost
 }
 let closeRevoked: Parameters<DesktopAgentService['stop']>[0]
 identity=new IdentityService(port,()=>{
   service?.revokeIdentity()
   void service?.stop(closeRevoked).catch(() => {})
   channel.disconnect()
 }, new AccountHintStore(userData))
 const profile = new AthleteProfileService({ userData, identity, allowLoopback,
   coreOrigin, publish: value => options.publish('profile:state', value) })
 const preferences = options.preferencesStore ?? new PreferencesStore(userData)
 const currentOwner = () => resolveLocalOwner(identity.snapshot())
 const preferenceOperation = async (operation: (owner: ReturnType<typeof currentOwner>) => Promise<unknown>) => {
   const owner = currentOwner()
   const result = await operation(owner)
   if (currentOwner() !== owner) throw new Error('LOCAL_OWNER_CHANGED')
   return result
 }
 const requireInactive = () => {
   if (options.isActivityActive()) throw Object.assign(new Error('ACTIVITY_IN_PROGRESS'), { code: 'ACTIVITY_IN_PROGRESS' })
 }
 const journalRoot=join(app.getPath('userData'),'agent-pending')
 const journalPath=(owner:string)=>join(journalRoot,createHash('sha256').update(owner).digest('hex')+'.json')
 const journal:AgentSessionJournal={
  async owner(){const state=identity.snapshot();if(state.status!=='ready'||!state.user)throw new Error('IDENTITY_UNAVAILABLE');return state.user.id},
  async read(owner){
   let text:string
   try{text=await readFile(journalPath(owner),'utf8')}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error}
   const value=JSON.parse(text)
   if(value?.version!==1||value.source!==sessionSource||typeof value.generation!=='string'||!(value.sessionId===null||typeof value.sessionId==='string'))throw new Error('SESSION_JOURNAL_INVALID')
   return value
  },
  async write(owner,value){
   await mkdir(journalRoot,{recursive:true})
   const path=journalPath(owner)
   if(value===null){await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error});return}
   const temporary=path+'.'+randomUUID()+'.tmp'
   await writeFile(temporary,JSON.stringify(value),{mode:0o600})
   await atomicRenameWithRetry(temporary,path)
  }
 }
 const { readState, readCourse } = createDesktopAgentReadTools({
  runtimeReadBridge: options.runtimeReadBridge
 })
 const channel=new DesktopChannel({baseUrl:agentOrigin,authorize:()=>identity.withAuthorization(async authorization=>authorization),
  readTool:name=>name==='training_read_state'?readState():readCourse(),onDisconnected:()=>service.disconnected()})
 const serviceChannel = {create:channel.create.bind(channel),bind:channel.bind.bind(channel),closeSession:channel.closeSession.bind(channel),disconnect:channel.disconnect.bind(channel),turn:(text:string,context:unknown,signal:AbortSignal)=>channel.turn(text,context,signal,()=>voice?.snapshot().outputEnabled?{tts:{enabled:true}}:undefined,runId=>voice?.expectReply(runId))}
 service=new DesktopAgentService({channel:serviceChannel,journal,authorized:async()=>{try{return identity.snapshot().status==='ready' && (await identity.check()).status==='ready'}catch{return false}},readContext:readState,onState:value=>{options.publish('agent:state',value);voice?.handleAgentState(value)},stopIo:()=>{voice?.disable(false);options.stopIo()}})
 voice=new DesktopVoice({runtime:options.runtime,channel,service:()=>service,publish:value=>{options.publish('agent:voice-state',value);options.onVoiceState?.(value)},onCloudEvent:options.onVoiceCloudEvent})
 let profileScope = ''
 let profileUpdate = 0
 identity.subscribe(value => {
   options.publish('identity:state', value)
   if (value.status === 'ready') void service.recover().catch(() => {})
   const scope = JSON.stringify([value.status, value.epoch, value.user?.id, value.offlineAccountHint?.userId])
   if (scope === profileScope) return
   profileScope = scope
   const update = ++profileUpdate
   const cleared = profile.clearProjection()
   if (value.status !== 'ready' && !value.offlineAccountHint) {
     options.publish('profile:state', cleared)
     return
   }
   void Promise.resolve().then(async () => {
     if (update !== profileUpdate) return
     const snapshot = await profile.get()
     if (update !== profileUpdate) return
     options.publish('profile:state', snapshot)
     if (value.status === 'ready') await profile.refresh()
   }).catch(() => {})
 })
 const accountProfileHandlers = createAccountProfileIpcHandlers({
  updateNickname: async (rawNickname: string): Promise<AccountNicknameUpdateResult> => {
   const validated = validateAccountNickname(rawNickname)
   if (!validated.ok) {
    return { ok: false, code: 'INVALID_REQUEST', reason: validated.reason }
   }
   const current = identity.snapshot()
   if (loggingOut || current.status !== 'ready' || !current.user) {
    return { ok: false, code: 'UNAUTHENTICATED' }
   }
   if (!port.updateAccountNickname) {
    return { ok: false, code: 'UNAVAILABLE' }
   }
   const expectedVersion = current.user.version
   const result = await port.updateAccountNickname({
    nickname: validated.normalized,
    ...(expectedVersion !== undefined ? { expectedVersion } : {})
   })
   if (result.ok) {
    identity.applyUpdatedProfile(result.user)
    return result
   }
   if (result.code === 'CONFLICT') {
    void identity.check(true).catch(() => {})
   }
   return result
  }
 })
 const handlers:{[key:string]:(...args:any[])=>unknown}={
  'account:update-nickname': (nickname: unknown) => accountProfileHandlers.updateNickname(nickname),
  'agent:voice-edit':(id:unknown,text:unknown)=>{if(typeof id!=='string'||(text!==undefined&&typeof text!=='string'))throw Error('INVALID_INPUT');return voice!.editDraft(id,text)},
  'agent:voice-drop':(id:unknown)=>{if(typeof id!=='string')throw Error('INVALID_INPUT');return voice!.dropDraft(id)},
  'agent:voice-state':()=>voice!.snapshot(), 'agent:voice-enable':()=>voice!.enable(), 'agent:voice-disable':()=>voice!.disableInput(),
  'agent:voice-output-enable':()=>voice!.enableOutput(), 'agent:voice-output-disable':()=>voice!.disableOutput(), 'agent:voice-stop-playback':()=>voice!.stopPlayback(),
  'agent:list':(cursor:unknown)=>{if(cursor!==undefined&&typeof cursor!=='string')throw new Error('INVALID_CURSOR');return channel.list(cursor)},
  'agent:state':()=>service.snapshot(), 'agent:start':()=>service.start(), 'agent:stop':()=>service.stop(),
  'agent:send':(text:unknown)=>{if(typeof text!=='string')throw new Error('INVALID_INPUT');return voice!.enqueueText(text)},
  'identity:state':()=>identity.snapshot(), 'identity:refresh':()=>identity.check(true),
  'profile:get': () => profile.get(),
  'profile:refresh': () => profile.refresh(),
  'preferences:get': () => preferenceOperation(owner => preferences.get(owner)),
  'preferences:update': async (patch: unknown) => {
    if (patch && typeof patch === 'object' && Object.hasOwn(patch, 'openPackSelections') && options.isActivityActive()) {
      const current = await preferences.get(currentOwner())
      const rawSelections = (patch as Record<string, unknown>).openPackSelections
      if (!isInRideSafeOpenPackSelectionsPatch(current.openPackSelections, rawSelections)) {
        requireInactive()
      }
    }
    return preferenceOperation(owner => preferences.update(owner, patch))
  },
  'desktop:open-external-target': (target: unknown) => openExternalTarget(target, platformOrigin, allowLoopback, url => shell.openExternal(url)),
  'identity:clear-offline-hint': () => { requireInactive(); identity.clearOfflineHint() },
  'identity:logout':async()=>{
   requireInactive()
   if (loggingOut) throw new Error('IDENTITY_LOGOUT_IN_PROGRESS')
   loggingOut=true
   try {
     const agent = service.snapshot()
     if (identity.snapshot().status === 'ready' && agent.sessionId && agent.state !== 'stopping') {
       const signal = AbortSignal.timeout(1_500)
       // This capability is single-purpose and expires independently of local identity.
       const authorization = port.authorization(signal)
       closeRevoked = { sessionId: agent.sessionId,
         done: channel.closeRevokedSession(agent.sessionId, authorization, signal).then(() => true, () => false) }
     }
     const logout = identity.logout()
     login?.destroy(); login = null
     oauthLoginWindow?.close()
     await logout
     if (!oauthPort) {
       await options.onOAuthLogout?.()
     }
   } finally { closeRevoked = undefined; loggingOut = false }
  },
  'identity:login':async()=>{
   requireInactive()
   if(loggingOut)throw new Error('IDENTITY_LOGOUT_IN_PROGRESS')
   if (oauthPort) {
     await options.onBeforeOAuthLogin?.()
     try {
       await oauthPort.login()
     } finally {
       oauthLoginWindow?.close()
     }
     await identity.completeInteractiveLogin(() => !loggingOut && !options.isActivityActive())
     await options.onOAuthLoginSuccess?.()
     return
   }
   if(login&&!login.isDestroyed()){login.show();login.focus();return}
   const window=new BrowserWindow({width:560,height:760,webPreferences:{partition,nodeIntegration:false,contextIsolation:true,sandbox:true}});login=window
   const allowed=(url:string)=>{try{return new URL(url).origin===platform.origin}catch{return false}}
   window.webContents.setWindowOpenHandler(()=>({action:'deny'}))
   window.webContents.on('will-navigate',(event,url)=>{if(!allowed(url))event.preventDefault()})
   window.webContents.on('will-redirect',(event,url)=>{if(!allowed(url))event.preventDefault()})
   let completing = false
   const complete = (url: string) => {
     if (login !== window || loggingOut || completing || !allowed(url) || /^\/auth(?:\/|$)/.test(new URL(url).pathname)) return
     completing = true
     const canCommit = () => login === window && !loggingOut && !options.isActivityActive()
     void identity.completeInteractiveLogin(canCommit).then(state => {
       if (state.status === 'ready' && login === window && !window.isDestroyed()) window.destroy()
     }).catch(() => {}).finally(() => { completing = false })
   }
   window.webContents.on('did-navigate', (_event, url) => complete(url))
   window.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => { if (isMainFrame) complete(url) })
   window.once('closed', () => { if (login === window) login = null })
   try { await window.loadURL(new URL('/auth', platform).href) }
   catch (error) {
     if (login === window && !window.isDestroyed()) { window.destroy(); throw error }
   }
  }
 }
 for(const [name,handler]of Object.entries(handlers))ipcMain.handle(name,(event,...args)=>{options.validate(event)
   if (name.startsWith('agent:') && !['agent:state', 'agent:voice-state', 'agent:stop', 'agent:voice-disable',
     'agent:voice-output-disable', 'agent:voice-stop-playback', 'agent:voice-drop'].includes(name) &&
     (loggingOut || identity.snapshot().status !== 'ready')) throw new Error('IDENTITY_UNAVAILABLE')
   return handler(...args)})
 void identity.check().catch(()=>{})
 return { service, voice, identity, coreOrigin, oauthOrigin: oauthPlatformOrigin, oauthWebOrigin, platformOrigin, apiOrigin, allowLoopback, authMode, currentOwner,
  login: () => handlers['identity:login']() as Promise<void>,
  logout: () => handlers['identity:logout']() as Promise<void>,
  refreshIdentity: () => identity.check(true),
  refreshProfile: () => profile.refresh(),
  currentUserId: () => {
    const state = identity.snapshot()
    return state.status === 'ready' ? (state.user?.id ?? null)
      : state.status === 'unavailable' ? (state.offlineAccountHint?.userId ?? null) : null
  },
  getAccessToken: () => oauthAuth ? oauthAuth.getValidAccessToken(false) : Promise.resolve(null),
  currentAccountScopeEpoch: () => identity.snapshot().epoch,
  getEffectiveRiderWeightKg: async () => (await profile.get()).effectiveWeightKg, async stop(){profileUpdate++;await service.stop();voice?.dispose();oauthLoginWindow?.close();port.dispose();login?.destroy();for(const name of Object.keys(handlers))ipcMain.removeHandler(name)} }
}
