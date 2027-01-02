/// <reference types="vite/client" />

declare module 'virtual:cyclestop-open-packs' {
  const openPacksIndex: import('../../open-packs').OpenPacksIndex
  export default openPacksIndex
}

interface ImportMetaEnv {
  readonly CYCLESTOP_PACK_MODE?: import('../../open-packs').CycleStopPackMode
}

interface Window {
  cyclekitApi?: {
    embeddedWeb: import('../../shared/contracts').EmbeddedWebApi
  }
  cycleStopDesktop: import('../../shared/contracts').DesktopLocalApi & {
    agentVoiceEdit(id: string, text?: string): Promise<void>
    agentVoiceDrop(id: string): Promise<void>
    agentVoiceOutputEnable(): Promise<void>
    agentVoiceOutputDisable(): Promise<void>
    agentVoiceStopPlayback(): Promise<void>
    agentVoiceState(): Promise<import('../../shared/desktopVoice').DesktopVoiceState>
    agentVoiceEnable(): Promise<void>
    agentVoiceDisable(): Promise<void>
    onAgentVoiceState(listener: (value: import('../../shared/desktopVoice').DesktopVoiceState) => void): () => void
    agentState(): Promise<import('../../main/desktopAgentService').AgentView>
    agentStart(): Promise<void>
    agentStop(): Promise<void>
    agentList(cursor?: string): Promise<import('../../shared/desktopSessions').DesktopSessionList>
    agentSend(text: string): Promise<void>
    onAgentState(listener: (value: import('../../main/desktopAgentService').AgentView) => void): () => void
    identityState(): Promise<import('../../shared/contracts').IdentityState>
    identityLogin(): Promise<void>
    identityRefresh(): Promise<import('../../shared/contracts').IdentityState>
    identityLogout(): Promise<void>
    onIdentityState(listener: (value: import('../../shared/contracts').IdentityState) => void): () => void
    voicePttStart?(): Promise<import('../../shared/voiceCapture').VoiceCaptureStatus>
    voicePttSubmit?(submission: import('../../shared/voiceCapture').VoicePttCaptureSubmission): Promise<import('../../shared/voiceCapture').Capture>
    voicePttCancel?(): Promise<import('../../shared/voiceCapture').VoiceCaptureStatus>
    voicePttStatus?(): Promise<import('../../shared/voiceCapture').VoiceCaptureStatus>
    assistantDiscover(timeoutMs: number): Promise<{ devices: import('../../shared/assistant').VoiceDevice[] }>
    assistantConnect(deviceId: string): Promise<import('../../shared/assistant').AssistantConnection & { bindingIssue: 'save_failed' | null }>
    assistantDisconnect(): Promise<void>
    assistantStatus(): Promise<import('../../shared/assistant').AssistantDeviceState>
    onAssistantStatus(listener: (status: import('../../shared/assistant').AssistantDeviceState) => void): () => void
    onAssistantDiscovery(listener: (devices: import('../../shared/assistant').VoiceDevice[]) => void): () => void
    openAssistant(): Promise<void>
    runtimeStatus(): Promise<import('./api').RuntimeStatus>
    runtimeHealth(): Promise<import('./api').RuntimeHealth>
    snapshot(): Promise<import('./api').Snapshot | null>
    catalogQuery(query: import('../../shared/contracts').CatalogQuery): Promise<import('../../shared/contracts').CatalogWorkout[]>
    catalogGet(id: string): Promise<import('../../shared/contracts').CatalogWorkout | null>
    catalogStatus(): Promise<import('./api').CatalogStatus>
    catalogSync(): Promise<import('./api').CatalogStatus>
    onCatalogStatus(listener: (status: import('./api').CatalogStatus) => void): () => void
    onCatalogUpdated(listener: (status: import('./api').CatalogStatus) => void): () => void
    activityWorkout(id: string): Promise<import('../../shared/contracts').CatalogWorkout | null>
    deviceBindings(): Promise<import('./api').DeviceBindings>
    deviceManagementState(): Promise<import('./api').DeviceManagementState>
    scanDevices(options?: { kind?: 'trainer' | 'heart_rate'; timeoutSeconds?: number }): Promise<import('./api').Snapshot>
    connectDevice(request: { kind: import('./api').DeviceKind; deviceId: string; generation: number }): Promise<import('./api').ConnectDeviceResult>
    reconnectDevice?(request: { kind: import('./api').DeviceKind; deviceId?: string }): Promise<import('./api').ReconnectDeviceResult>
    disconnectDevice(request: { kind: import('./api').DeviceKind }): Promise<import('./api').DisconnectDeviceResult>
    retryClearBinding(request: { kind: import('./api').DeviceKind }): Promise<import('./api').BindingRepairResult>
    retrySaveBinding(request: { kind: import('./api').DeviceKind }): Promise<import('./api').BindingRepairResult>
    createSegmentActivity(intent: import('../../shared/segmentContracts').CreateSegmentActivityIntent): Promise<import('./api').Snapshot>
    enterSegment(): Promise<import('./api').Snapshot>
    setTrainerDifficulty(percent: number): Promise<import('./api').Snapshot>
    createActivity(intent: import('../../shared/contracts').CreateActivityIntent): Promise<import('./api').CreateActivityResponse>
    setIntensity(percent: number, timing?: import('../../shared/controlTiming').ControlTiming): Promise<import('./api').Snapshot>
    setMode(mode: 'erg' | 'free_ride' | 'sim', timing?: import('../../shared/controlTiming').ControlTiming): Promise<import('./api').Snapshot>
    pause(): Promise<import('./api').Snapshot>
    resume(): Promise<import('./api').Snapshot>
    skip(): Promise<import('./api').Snapshot>
    end(requestId: string): Promise<import('./api').Snapshot>
    activityResult(): Promise<import('./api').ActivityResult>
    runtimeDiagnostics(sessionId: string): Promise<import('./api').DiagnosticReport>
    endFallback(request: unknown): Promise<import('./api').DesktopEndResult>
    desktopEnvelope(request: unknown): Promise<import('./api').DesktopDiagnosticEnvelope>
    onRuntimeStatus(listener: (status: import('./api').RuntimeStatus) => void): () => void
    onSnapshot(listener: (snapshot: import('./api').Snapshot) => void): () => void
    onTelemetryDelta?(listener: (delta: import('../../shared/runtimeBridge').TelemetryDelta) => void): () => void
    onCommandSettled?(listener: (event: import('../../shared/runtimeBridge').CommandSettledPush) => void): () => void
    onFatalCrash?(listener: (event: { reason: string; runtimeGenerationId: string; safe: false; message: string }) => void): () => void
  }
}
