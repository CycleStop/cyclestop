import { voiceTrace } from './voiceTrace'
import { VoiceDraftQueue } from './voiceDraftQueue'
import type { DesktopVoiceState } from '../shared/desktopVoice'
import type { AgentView } from './desktopAgentService'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { CloudVoice } from './cloudVoice'
import { SiteVoice } from './siteVoice'
import { HostAudioSink } from './audioSink'
import type { CaptureEvent, VoiceCaptureRuntime } from '../shared/voiceCapture'
import type { AssistantDeviceState } from '../shared/assistant'
import type { DesktopChannel } from './desktopChannel'
import type { DesktopAgentService } from './desktopAgentService'

export type DesktopVoiceCloudMilestone = {
 type: string
 utteranceId?: string
 runId?: string
 provider?: string
 model?: string
 code?: string
 textLength?: number
}

/** Capture and playback belong to Host, not the assistant panel. */
export class DesktopVoice {
 private captureState:DesktopVoiceState['capture']=null
 private readonly queue:VoiceDraftQueue
 private id: string | null = null
 private enabled = false
 private outputEnabled=false
 private outputEpoch=0
 private inputEpoch=0
 private playback:DesktopVoiceState['playback']='idle'
 private playbackError:string|undefined
 private expectedRuns=new Set<string>()
 private playbackStreams=new Set<string>()
 private attaching:Promise<string>|null=null
 private enabling: Promise<{enabled:boolean;error?:string}> | null = null
 private disabling = false
 private acceptedUtterances = new Set<string>()
 private error: string | undefined
 private readonly sink: HostAudioSink
 private readonly voice: CloudVoice
 private readonly capture: SiteVoice
 constructor(private readonly options: { runtime: VoiceCaptureRuntime; channel: DesktopChannel; service(): DesktopAgentService; publish(value: DesktopVoiceState):void; onCloudEvent?(event: DesktopVoiceCloudMilestone): void }) {
  this.queue=new VoiceDraftQueue({ready:()=>options.service().snapshot().state==='ready',send:text=>options.service().send(text),confirmed:()=>options.service().snapshot().state==='ready',changed:()=>this.publish()})
  this.sink = new HostAudioSink(join(__dirname,'../preload/audioSink.cjs'), (runId,code)=>{
   this.stopRemoteSpeech(runId)
   this.playbackError=code;this.playback='error';this.publish()
  }, state=>{this.playback=state.state;this.publish()})
  this.voice = new CloudVoice({url:undefined,acknowledge:(capture,result)=>options.runtime.acknowledgeCapture(capture,result),send:event=>{
   if(event.subscriptionId!==this.id)return
   if(event.type==='audio.ready'){
    this.options.onCloudEvent?.({type:event.type,utteranceId:event.utteranceId,provider:event.provider,model:event.model})
    return
   }
   if(event.type==='capture.audio-first'||event.type==='capture.input-ended'){
    this.options.onCloudEvent?.({type:event.type,utteranceId:event.utteranceId})
   } else if(event.type==='capture.failed'||event.type==='asr.error'){
    this.options.onCloudEvent?.({type:event.type,utteranceId:event.utteranceId,code:event.code})
   } else if(event.type==='asr.final'){
    this.options.onCloudEvent?.({type:event.type,utteranceId:event.utteranceId,textLength:event.text.length})
   } else if(event.type==='request.error'){
    this.options.onCloudEvent?.({type:event.type,code:event.code})
   } else if(event.type==='tts.started'||event.type==='tts.ended'||event.type==='tts.stopped'){
    this.options.onCloudEvent?.({type:event.type,runId:event.runId})
   } else if(event.type==='tts.error'){
    this.options.onCloudEvent?.({type:event.type,runId:event.runId,code:event.code})
   } else if(event.type==='disabled'){
    this.options.onCloudEvent?.({type:event.type,code:event.code})
   }
   if(event.type==='tts.started'){
    if(!this.outputEnabled||!this.expectedRuns.has(event.runId)){this.stopRemoteSpeech(event.runId);return}
    this.playbackStreams.add(event.audioStreamId);this.sink.send(event);return
   }
   if(event.type==='audio.pcm'){if(this.outputEnabled&&this.playbackStreams.has(event.audioStreamId))this.sink.send(event);return}
   if(event.type==='tts.ended'){if(this.playbackStreams.has(event.audioStreamId))this.sink.send(event);return}
   if(event.type==='tts.stopped'||event.type==='tts.error'){
    if(this.expectedRuns.has(event.runId)){this.expectedRuns.delete(event.runId);this.sink.send(event);if(event.type==='tts.error'){this.playbackError=event.code;this.playback='error'}this.publish()}return
   }
   if(event.type==='disabled'){this.disable(false);return}
   if(event.type==='capture.audio-first'){this.stopPlayback();this.captureState={id:event.utteranceId,state:'recording',startedAt:Date.now(),text:''};this.error=undefined;this.publish()}
   if(event.type==='capture.input-ended'&&this.captureState?.id===event.utteranceId){this.captureState.state='recognizing';this.publish()}
   if(event.type==='asr.partial'&&this.captureState?.id===event.utteranceId){this.captureState.text=event.text;this.publish()}
   if(event.type==='capture.failed'||event.type==='asr.error'){if(this.captureState?.id===event.utteranceId)this.captureState=null;this.error=event.code;this.publish()}
   if(event.type==='request.error'){this.error=event.code;this.publish()}
   if(event.type==='asr.final'&&this.enabled&&!this.acceptedUtterances.has(event.utteranceId)) {
    this.acceptedUtterances.add(event.utteranceId)
    if(this.captureState?.id===event.utteranceId)this.captureState=null
    try{this.queue.enqueue(event.utteranceId,event.text)}catch(error){this.error=error instanceof Error?error.message:'VOICE_QUEUE_FAILED'}
    this.publish()
   }
  }})
  this.capture = new SiteVoice(event=>{if(event.type==='disabled'&&event.subscriptionId===this.id){this.disableInput();this.error='VOICE_DEVICE_DISCONNECTED';this.publish()}},
   (runtimeId,id)=>{options.runtime.revokeVoice(runtimeId);this.voice.cancelCapture(id)},
   (event,id)=>this.voice.handleCapture(event,id))
 }
 snapshot():DesktopVoiceState{return {enabled:this.enabled,outputEnabled:this.outputEnabled,playback:this.playback,...(this.playbackError?{playbackError:this.playbackError}:{}),capture:this.captureState?{...this.captureState}:null,queue:this.queue.snapshot(),...(this.error?{error:this.error}:{})}}
 enqueueText(text:string){if(!['ready','running'].includes(this.options.service().snapshot().state))throw Error('AGENT_NOT_READY');this.queue.enqueue(randomUUID(),text)}
 editDraft(id:string,text?:string){this.queue.edit(id,text)}
 dropDraft(id:string){this.queue.drop(id)}
 handleAgentState(view:AgentView){if(['stopping','off','close_pending','error'].includes(view.state)){this.queue.clear();this.captureState=null;this.publish()}else if(view.state==='disconnected'){this.queue.pause()}else if(view.state==='ready'){this.queue.drain()}}
 private publish(){this.options.publish(this.snapshot())}
 enable():Promise<{enabled:boolean;error?:string}>{
  if(this.enabling)return this.enabling
  const work=this.enableOnce()
  this.enabling=work
  void work.finally(()=>{if(this.enabling===work)this.enabling=null}).catch(()=>{})
  return work
 }
 private async attach():Promise<string>{
  if(this.attaching)return this.attaching
  if(this.id)return this.id
  const view=this.options.service().snapshot()
  if(!['ready','running'].includes(view.state)||!view.sessionId)throw Error('AGENT_NOT_READY')
  const id=randomUUID();this.id=id
  const task=(async()=>{const result=await this.voice.attach({subscriptionId:id,sessionId:view.sessionId!,media:this.options.channel});if(this.id!==id)throw Error('VOICE_CANCELLED');if(!result.ok){this.id=null;throw Error(result.code??'VOICE_UNAVAILABLE')}return id})()
  this.attaching=task;void task.finally(()=>{if(this.attaching===task)this.attaching=null}).catch(()=>{});return task
 }
 private async enableOnce(){
  if(this.enabled)return this.snapshot()
  const attempt=++this.inputEpoch
  try{
   const id=await this.attach();if(attempt!==this.inputEpoch)return this.snapshot()
   const sessionId=this.options.service().snapshot().sessionId
   const result=await this.capture.enable(id,(runtimeId,current,accepted)=>this.options.runtime.probe(runtimeId,current,accepted),()=>this.id===id&&attempt===this.inputEpoch&&this.options.service().snapshot().sessionId===sessionId)
   if(attempt!==this.inputEpoch)return this.snapshot()
   if(!result.ok)throw Error('VOICE_DEVICE_UNAVAILABLE')
   this.enabled=true;this.error=undefined;this.publish()
  }catch(error){if(attempt===this.inputEpoch){this.enabled=false;this.error=error instanceof Error?error.message:'VOICE_UNAVAILABLE';this.publish()}}
  return this.snapshot()
 }
 disableInput(){this.inputEpoch++;this.enabling=null;this.enabled=false;this.captureState=null;this.capture.invalidate();this.publish();return this.snapshot()}
 async enableOutput(){
  if(this.outputEnabled)return this.snapshot()
  const attempt=++this.outputEpoch
  try{await this.sink.start();if(attempt!==this.outputEpoch)return this.snapshot();await this.attach();if(attempt!==this.outputEpoch)return this.snapshot();this.outputEnabled=true;this.playbackError=undefined;this.publish()}
  catch(error){if(attempt===this.outputEpoch){this.outputEnabled=false;this.playbackError=error instanceof Error?error.message:'PLAYBACK_UNAVAILABLE';this.publish()}}
  return this.snapshot()
 }
 disableOutput(){this.outputEpoch++;this.outputEnabled=false;this.stopPlayback();this.publish();return this.snapshot()}
 expectReply(runId:string){if(this.outputEnabled){this.expectedRuns.add(runId);this.playback='preparing';this.publish()}}
 private stopRemoteSpeech(runId:string){if(!this.id)return;try{this.voice.stopSpeech({subscriptionId:this.id,runId})}catch{voiceTrace('playback.stop-local-only',{code:'MEDIA_UNAVAILABLE',runId})}}
 stopPlayback(){for(const runId of this.expectedRuns){this.stopRemoteSpeech(runId)}this.expectedRuns.clear();this.playbackStreams.clear();this.sink.stop();this.playback='idle';this.publish()}

 disable(clearQueue=true){
  if(this.disabling)return this.snapshot()
  this.disabling=true
  try{this.disableOutput();this.inputEpoch++;this.attaching=null;this.id=null;this.enabled=false;this.enabling=null;this.acceptedUtterances.clear();this.captureState=null;if(clearQueue)this.queue.clear();else this.queue.pause()
  try{this.capture.invalidate()}finally{try{this.voice.disconnect()}finally{this.sink.stop();this.publish()}}}
  finally{this.disabling=false}
  return this.snapshot()
 }
 handleStatus(status:AssistantDeviceState){this.capture.handleStatus(status)}
 handleCapture(event:CaptureEvent){this.capture.handleCapture(event)}
 dispose(){this.disable();this.sink.dispose()}
}
