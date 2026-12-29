import { sessionSource } from '../shared/buildIdentity'
import { voiceTrace } from './voiceTrace'
import type { DesktopSessionList } from '../shared/desktopSessions'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { CsVoiceOptions } from '../shared/agentVoice'
import type { DesktopAgentChannel } from './desktopAgentService'
type Detail = { session: { sessionId: string; historyRevision: string; source: string }; messages: Array<Record<string, unknown>>; turns?: Array<{runId:string;status:string;settlementPending?:boolean}> }
type Options = { baseUrl: string; authorize(): Promise<string>; readTool(name: 'training_read_state' | 'training_read_course'): Promise<unknown>; onDisconnected(): void; fetch?: typeof fetch }
export class DesktopChannel implements DesktopAgentChannel {
 private connectionId: string | undefined
 private socket: WebSocket | null = null
 private voiceChannelId: string | null = null
 private mediaListeners = new Set<(event: Record<string, unknown> | Buffer) => void>()
 private authPending: {resolve():void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>} | null = null
 private refreshing: Promise<void> | null = null
 private detail: Detail | null = null
 private bindingId: string | null = null
 private active: { runId: string; output: string; resolve(value:string):void; reject(error:Error):void; timer:ReturnType<typeof setTimeout> } | null = null
 private readonly base: URL
 private readonly instanceId = randomUUID()
 constructor(private readonly options: Options) {
  this.base = new URL(options.baseUrl)
  if(this.base.username || this.base.password || this.base.search || this.base.hash || !(this.base.protocol==='https:' || this.base.protocol==='http:' && ['localhost','127.0.0.1'].includes(this.base.hostname))) throw new Error('INVALID_AGENT_URL')
 }
 private async request(path:string,signal?:AbortSignal,isolatedAuthorization?:string):Promise<any> {
  const authorization=isolatedAuthorization??await this.options.authorize()
  signal?.throwIfAborted()
  const r=await (this.options.fetch??fetch)(new URL(path,this.base),{method:'POST',body:'{}',headers:{authorization,'content-type':'application/json','x-cs-session-source':sessionSource},redirect:'error',signal:signal??AbortSignal.timeout(10000)})
  if(!r.ok)throw new Error(`AGENT_HTTP_${r.status}`)
  return r.json()
 }
 async list(cursor?:string):Promise<DesktopSessionList> {
  if(cursor!==undefined&&(typeof cursor!=='string'||!cursor.length||cursor.length>512||!/^[A-Za-z0-9_-]+$/.test(cursor)))throw new Error('INVALID_CURSOR')
  const url=new URL('/agent/sessions',this.base);url.searchParams.set('limit','20');if(cursor)url.searchParams.set('cursor',cursor)
  const authorization=await this.options.authorize()
  const response=await (this.options.fetch??fetch)(url,{method:'GET',headers:{authorization,'x-cs-session-source':sessionSource},redirect:'error',signal:AbortSignal.timeout(10000)})
  if(!response.ok)throw new Error(`AGENT_HTTP_${response.status}`)
  const data=await response.json() as DesktopSessionList
  if(!data||!Array.isArray(data.items)||data.items.length>20||typeof data.hasMore!=='boolean'||!(data.nextCursor===null||typeof data.nextCursor==='string')||data.items.some(item=>!item||item.source!==sessionSource||typeof item.sessionId!=='string'||!['active','closed','expired'].includes(item.status)||!['idle','running','quarantined'].includes(item.executionGuard)||typeof item.createdAt!=='string'||typeof item.lastActiveAt!=='string'||!(item.expiresAt===null||typeof item.expiresAt==='string')||!(item.closedAt===null||typeof item.closedAt==='string')||!(item.firstUserInputPreview===null||typeof item.firstUserInputPreview==='string')))throw new Error('INVALID_SESSION_LIST')
  return data
 }
 async create(signal:AbortSignal):Promise<string> {
  signal.throwIfAborted()
  // Once sent, retain the response even if stop is clicked. Timeout stays uncertain.
  const detail=await this.request('/agent/sessions')
  if(typeof detail.sessionId!=='string')throw new Error('INVALID_SESSION')
  return detail.sessionId
 }
 async bind(sessionId:string,activationId:string,signal:AbortSignal):Promise<void> {
  const authorization=await this.options.authorize();signal.throwIfAborted()
  const url=new URL('/agent/desktop/ws',this.base);url.protocol=url.protocol==='https:'?'wss:':'ws:'
  const socket=new WebSocket(url,{headers:{authorization,'x-cs-session-source':sessionSource},maxPayload:262144});this.socket=socket
  const connectionId=randomUUID();this.connectionId=connectionId
  const diagnostic=(stage:string,code?:string)=>voiceTrace('channel.connection',{connectionId,stage,...(code?{code}:{})})
  diagnostic('connecting')
  socket.on('ping',()=>diagnostic('ping.received'))
  await new Promise<void>((resolve,reject)=>{
   let ready=false
   const timer=setTimeout(()=>{diagnostic('bind.timeout');socket.terminate();reject(new Error('BIND_TIMEOUT'))},10000)
   const abort=()=>{diagnostic('bind.aborted');socket.terminate();reject(new Error('CANCELLED'))};signal.addEventListener('abort',abort,{once:true})
   const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort)}
   socket.once('open',()=>{diagnostic('open');socket.send(JSON.stringify({type:'bind',protocolVersion:'1',sessionId,desktopInstanceId:this.instanceId,activationId}))})
   socket.on('message',(raw,binary)=>{if(this.socket!==socket)return;try{
    if(binary){if(ready&&this.voiceChannelId)this.emitMedia(Buffer.from(raw as Buffer));return}
    const value=JSON.parse(raw.toString())
    if(value.type==='bound'&&!ready){
     if(value.session?.session?.sessionId!==sessionId||value.session?.session?.source!==sessionSource||typeof value.bindingId!=='string')throw new Error('INVALID_BINDING')
     ready=true;this.bindingId=value.bindingId;this.detail=value.session;finish();diagnostic('bound');resolve();return
    }
    if(ready)void this.receive(value).catch(()=>{diagnostic('receive.rejected');socket.terminate()})
    else if(value.type==='error'){diagnostic('bind.rejected');finish();reject(new Error('BIND_REJECTED'));socket.close()}
   }catch{diagnostic('frame.invalid');socket.terminate()}})
   socket.once('error',()=>{diagnostic('socket.error');finish();if(!ready)reject(new Error('CONNECTION_FAILED'))})
   socket.once('close',(code,reason)=>{const value=reason.toString();voiceTrace('channel.connection',{connectionId,stage:'closed',closeCode:code,code:['AUTH_REVOKED','BIND_TIMEOUT'].includes(value)?value:value?'REDACTED_REMOTE_REASON':'NO_REASON'});finish();if(!ready)reject(new Error('CONNECTION_LOST'));if(this.socket===socket){this.socket=null;this.bindingId=null;this.voiceChannelId=null;this.emitMedia({type:'voice.disconnected'});this.failAuth('CONNECTION_LOST');this.failRun('CONNECTION_LOST');this.options.onDisconnected()}})
  })
 }
 onMedia(listener:(event:Record<string,unknown>|Buffer)=>void):()=>void {this.mediaListeners.add(listener);return()=>{this.mediaListeners.delete(listener)}}
 getVoiceChannelId():string|null{return this.voiceChannelId}
 private emitMedia(event:Record<string,unknown>|Buffer){for(const listener of this.mediaListeners){try{listener(event)}catch{}}}
 sendMedia(data:Record<string,unknown>|Uint8Array):void{
  if(!this.voiceChannelId||!this.socket||this.socket.readyState!==WebSocket.OPEN)throw new Error('VOICE_CHANNEL_UNAVAILABLE')
  if(data instanceof Uint8Array){if(data.byteLength>262144)throw new Error('MEDIA_LIMIT');this.socket.send(data);return}
  if(!['audio.start','audio.commit','audio.cancel','tts.stop'].includes(String(data.type)))throw new Error('INVALID_MEDIA_MESSAGE')
  this.send(data)
 }
 private failAuth(code:string){const pending=this.authPending;if(pending){this.authPending=null;clearTimeout(pending.timer);pending.reject(new Error(code))}}
 updateAuthorization():Promise<void>{
  if(this.refreshing)return this.refreshing
  const socket=this.socket
  const task=(async()=>{
   const authorization=await this.options.authorize()
   if(!socket||this.socket!==socket||!this.bindingId)throw new Error('DISCONNECTED')
   await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>{voiceTrace('channel.connection',{connectionId:this.connectionId,stage:'auth.timeout'});this.failAuth('AUTH_TIMEOUT');this.disconnect()},10000)
    this.authPending={resolve,reject,timer}
    try{this.send({type:'auth.update',bindingId:this.bindingId,authorization})}catch{this.failAuth('DISCONNECTED')}
   })
  })()
  this.refreshing=task.catch(error=>{voiceTrace('channel.connection',{connectionId:this.connectionId,stage:'auth.failed'});this.disconnect();throw error}).finally(()=>{this.refreshing=null})
  return this.refreshing
 }
 private send(value:unknown){if(!this.socket||this.socket.readyState!==WebSocket.OPEN)throw new Error('DISCONNECTED');this.socket.send(JSON.stringify(value))}
 private failRun(code:string){const run=this.active;if(run){this.active=null;clearTimeout(run.timer);run.reject(new Error(code))}}
 private async receive(value:Record<string,any>):Promise<void>{
  if(['tool.request','agent.event','session.updated'].includes(value.type) && value.bindingId!==this.bindingId)return
  if(value.bindingId!==undefined&&value.bindingId!==this.bindingId)return
  if(value.type==='auth.updated'){
   if(value.bindingId!==this.bindingId)return
   const pending=this.authPending;if(pending){this.authPending=null;clearTimeout(pending.timer);pending.resolve()}return
  }
  if(value.type==='voice.ready'){
   if(typeof value.channelId!=='string')throw new Error('INVALID_VOICE_CHANNEL')
   this.voiceChannelId=value.channelId;this.emitMedia(value);return
  }
  if(value.type?.startsWith('audio.')||value.type?.startsWith('asr.')||value.type?.startsWith('tts.')){
   if(value.type.startsWith('tts.')||value.type==='asr.error')voiceTrace('channel.media', {type:value.type,provider:value.provider,code:value.code,runId:value.runId,streamId:value.audioStreamId})
   this.emitMedia(value);return
  }
  const run=this.active
  if(value.type==='tool.request'){
   if(!run||value.runId!==run.runId||!['training_read_state','training_read_course'].includes(value.name)||Object.keys(value.args??{}).length)throw new Error('INVALID_TOOL_REQUEST')
   const identity={bindingId:this.bindingId,requestId:value.requestId,runId:run.runId}
   try{const result=await this.options.readTool(value.name);if(this.active!==run||this.bindingId!==identity.bindingId)return;if(Buffer.byteLength(JSON.stringify(result))>16384)throw new Error('TOOL_OUTPUT_LIMIT');this.send({type:'tool.result',...identity,result})}
   catch{if(this.active===run&&this.bindingId===identity.bindingId)this.send({type:'tool.error',...identity,code:'TOOL_EXECUTION_FAILED'})}
  }else if(value.type==='agent.event'&&run&&value.runId===run.runId){
   if(value.event?.type==='TEXT_MESSAGE_CONTENT'&&typeof value.event.delta==='string')run.output+=value.event.delta
   if(value.event?.type==='RUN_ERROR')this.failRun('TURN_FAILED')
  }else if(value.type==='session.updated'){
   const detail=value.session as Detail
   if(!detail?.session || detail.session.sessionId!==this.detail?.session.sessionId || detail.session.source!==sessionSource || !Array.isArray(detail.messages))throw new Error('INVALID_SESSION')
   this.detail=detail
   if(run){
    const settled=detail.turns?.find(turn=>turn.runId===run.runId)
    if(!settled || settled.settlementPending || settled.status==='running')return
    if(settled.status==='completed' && !settled.settlementPending){this.active=null;clearTimeout(run.timer);run.resolve(run.output)}
    else this.failRun('TURN_RESULT_UNCONFIRMED')
   }
  }else if(value.type==='turn.error'||value.type==='error'){voiceTrace('channel.connection',{connectionId:this.connectionId,stage:value.type==='turn.error'?'turn.rejected':'protocol.error'});this.failRun('TURN_FAILED')}
 }
 async turn(text:string,context:unknown,signal:AbortSignal,voice?:CsVoiceOptions|(()=>CsVoiceOptions|undefined),onDispatch?:(runId:string)=>void):Promise<string>{
  await this.updateAuthorization()
  signal.throwIfAborted()
  if(!this.detail||!this.bindingId||this.active)throw new Error('NOT_READY')
  const voiceOptions=typeof voice==='function'?voice():voice
  const runId=randomUUID()
  return new Promise<string>((resolve,reject)=>{
   const timer=setTimeout(()=>{this.cancel(runId);this.failRun('TURN_RESULT_UNCONFIRMED')},40000)
   const abort=()=>{this.cancel(runId);this.failRun('CANCELLED')}
   this.active={runId,output:'',resolve:v=>{signal.removeEventListener('abort',abort);resolve(v)},reject:e=>{signal.removeEventListener('abort',abort);reject(e)},timer}
   signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return}
   try{if(voiceOptions?.tts.enabled)onDispatch?.(runId);this.send({type:'turn.submit',messageId:randomUUID(),bindingId:this.bindingId,historyRevision:this.detail!.session.historyRevision,input:{threadId:this.detail!.session.sessionId,runId,messages:[...this.detail!.messages,{id:randomUUID(),role:'user',content:text}],tools:[],...(voiceOptions?{forwardedProps:{csVoice:{...voiceOptions,channelId:this.voiceChannelId}}}:{}),context:[{description:'cyclestop.training-state.v1',value:JSON.stringify(context)}],state:{}}})}catch{this.failRun('CONNECTION_LOST')}
  })
 }
 private cancel(runId:string){try{this.send({type:'turn.cancel',bindingId:this.bindingId,runId})}catch{}}
 async closeSession(sessionId:string):Promise<void>{await this.request(`/agent/sessions/${encodeURIComponent(sessionId)}/close`)}
 async closeRevokedSession(sessionId:string, authorization:Promise<string>, signal:AbortSignal):Promise<void>{
  await this.request(`/agent/sessions/${encodeURIComponent(sessionId)}/close`, signal, await authorization)
 }
 disconnect():void{const socket=this.socket;if(socket)voiceTrace('channel.connection',{connectionId:this.connectionId,stage:'local.disconnect'});this.socket=null;this.bindingId=null;this.detail=null;this.voiceChannelId=null;if(socket)this.emitMedia({type:'voice.disconnected'});this.failAuth('DISCONNECTED');this.failRun('DISCONNECTED');socket?.close()}
}
