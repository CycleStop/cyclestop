import {beforeEach,expect,it,vi} from 'vitest'
const f=vi.hoisted(()=>({cloud:null as any,site:null as any,sinkStart:vi.fn(async()=>{}),attach:vi.fn(async(_request:any)=>({ok:true})),captureEnable:vi.fn(async()=>({ok:true})),disconnect:vi.fn(),sinkStop:vi.fn(),sinkSend:vi.fn(),stopSpeech:vi.fn(),playback:null as any}))
vi.mock('./audioSink',()=>({HostAudioSink:class{constructor(_path:any,_error:any,playback:any){f.playback=playback}start=f.sinkStart;stop=f.sinkStop;send=f.sinkSend;dispose(){}}}))
vi.mock('./cloudVoice',()=>({CloudVoice:class{
 constructor(options:any){f.cloud=options}
 attach=f.attach
 disconnect(){f.disconnect();f.cloud.send({type:'disabled',subscriptionId:'old'})}
 cancelCapture(){}handleCapture(){}stopSpeech=f.stopSpeech
}}))
vi.mock('./siteVoice',()=>({SiteVoice:class{constructor(send:any){f.site=send}enable=f.captureEnable;invalidate(){}handleStatus(){}handleCapture(){}}}))
import {DesktopVoice} from './desktopVoice'
function fixture(){
 const send=vi.fn(async()=>{})
 const service={snapshot:()=>({state:'ready',sessionId:'session-1'}),send}
 const voice=new DesktopVoice({runtime:{acknowledgeCapture(){},revokeVoice(){}} as any,channel:{} as any,service:()=>service as any,publish:vi.fn()})
 return {voice,send}
}
beforeEach(()=>{vi.clearAllMocks();f.sinkStart.mockImplementation(async()=>{});f.attach.mockImplementation(async()=>({ok:true}));f.captureEnable.mockImplementation(async()=>({ok:true}))})
it('coalesces enable and ignores duplicate final utterances',async()=>{
 const {voice,send}=fixture()
 await Promise.all([voice.enable(),voice.enable()])
 expect(f.attach).toHaveBeenCalledTimes(1)
 const id=f.attach.mock.calls[0]?.[0]?.subscriptionId
 const event={type:'asr.final',subscriptionId:id,utteranceId:'utterance-1',text:'hello'}
 f.cloud.send(event);f.cloud.send(event)
 expect(send).toHaveBeenCalledTimes(1)
 voice.disable()
 expect(f.disconnect.mock.calls.length).toBeLessThan(5)
 f.cloud.send({...event,utteranceId:'late'});expect(send).toHaveBeenCalledTimes(1)
})
it('does not attach media after disable during sink startup',async()=>{
 let resolve!:()=>void
 f.sinkStart.mockImplementation(()=>new Promise<void>(r=>{resolve=r}))
 const {voice}=fixture();const work=voice.enableOutput();voice.disable();resolve()
 await work;expect(f.attach).not.toHaveBeenCalled();expect(voice.snapshot().enabled).toBe(false)
})
it('does not let a stale enable failure disable a new activation',async()=>{
 let resolve!:(v:{ok:boolean})=>void
 f.attach.mockImplementationOnce(()=>new Promise(r=>{resolve=r}))
 const {voice}=fixture();const old=voice.enable();await Promise.resolve()
 voice.disable();await voice.enable();expect(voice.snapshot().enabled).toBe(true)
 resolve({ok:false});await old;expect(voice.snapshot().enabled).toBe(true)
})
it('projects capture stages and partial text; queues final while agent busy',async()=>{
 let state='ready';const send=vi.fn(async()=>{})
 const voice=new DesktopVoice({runtime:{acknowledgeCapture(){},revokeVoice(){}} as any,channel:{} as any,service:()=>({snapshot:()=>({state,sessionId:'session-1'}),send}) as any,publish:vi.fn()})
 await voice.enable();const subscriptionId=f.attach.mock.calls[0]?.[0]?.subscriptionId
 f.cloud.send({type:'capture.audio-first',subscriptionId,utteranceId:'u1'})
 f.cloud.send({type:'asr.partial',subscriptionId,utteranceId:'u1',text:'实时文字'})
 expect(voice.snapshot().capture?.text).toBe('实时文字')
 f.cloud.send({type:'capture.input-ended',subscriptionId,utteranceId:'u1'});expect(voice.snapshot().capture?.state).toBe('recognizing')
 state='running';f.cloud.send({type:'asr.final',subscriptionId,utteranceId:'u1',text:'完整草稿'})
 expect(voice.snapshot().capture).toBeNull();expect(voice.snapshot().queue[0]?.text).toBe('完整草稿');expect(send).not.toHaveBeenCalled()
 state='ready';voice.handleAgentState({state:'ready',sessionId:'session-1',messages:[]});expect(send).toHaveBeenCalledExactlyOnceWith('完整草稿')
 voice.handleAgentState({state:'stopping',sessionId:'session-1',messages:[]});expect(voice.snapshot().queue).toEqual([])
})
it('input and reply default off and operate independently without closing the shared media',async()=>{
 const {voice}=fixture();expect(voice.snapshot().enabled).toBe(false);expect(voice.snapshot().outputEnabled).toBe(false)
 await voice.enableOutput();expect(f.captureEnable).not.toHaveBeenCalled();expect(voice.snapshot().enabled).toBe(false)
 await voice.enable();expect(f.attach).toHaveBeenCalledTimes(1)
 voice.disableOutput();expect(voice.snapshot().enabled).toBe(true);expect(f.disconnect).not.toHaveBeenCalled()
 await voice.enableOutput();voice.disableInput();expect(voice.snapshot().outputEnabled).toBe(true);expect(f.disconnect).not.toHaveBeenCalled()
 voice.disable();expect(voice.snapshot().outputEnabled).toBe(false)
})
it('stop reply cancels even pre-audio runs and rejects stale frames after re-enable',async()=>{
 const {voice}=fixture();await voice.enableOutput();const subscriptionId=f.attach.mock.calls[0]?.[0]?.subscriptionId
 voice.expectReply('run-1');expect(voice.snapshot().playback).toBe('preparing')
 voice.disableOutput();expect(f.stopSpeech).toHaveBeenCalledWith({subscriptionId,runId:'run-1'})
 await voice.enableOutput()
 f.cloud.send({type:'tts.started',subscriptionId,runId:'run-1',audioStreamId:'audio-1'})
 f.cloud.send({type:'audio.pcm',subscriptionId,audioStreamId:'audio-1'})
 expect(f.sinkSend).not.toHaveBeenCalled()
 voice.expectReply('run-2');f.cloud.send({type:'tts.started',subscriptionId,runId:'run-2',audioStreamId:'audio-2'})
 f.playback({state:'playing'});expect(voice.snapshot().playback).toBe('playing')
 f.cloud.send({type:'tts.ended',subscriptionId,runId:'run-2',audioStreamId:'audio-2'})
 expect(voice.snapshot().playback).toBe('playing')
 f.playback({state:'completed'});expect(voice.snapshot().playback).toBe('completed')
 voice.stopPlayback();expect(voice.snapshot().outputEnabled).toBe(true);expect(f.disconnect).not.toHaveBeenCalled()
})
it('typed drafts work with no VOICE/capture and keep unknown results without replay',async()=>{
 let state='running';let finish!:()=>void
 const send=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve}))
 const voice=new DesktopVoice({runtime:{} as any,channel:{} as any,service:()=>({snapshot:()=>({state,sessionId:'s1'}),send}) as any,publish:vi.fn()})
 voice.enqueueText('保留文字');expect(voice.snapshot().queue[0]?.state).toBe('queued');expect(f.attach).not.toHaveBeenCalled()
 state='ready';voice.handleAgentState({state:'ready',sessionId:'s1',messages:[]});expect(send).toHaveBeenCalledExactlyOnceWith('保留文字')
 state='disconnected';finish();await new Promise(resolve=>setTimeout(resolve,0))
 expect(voice.snapshot().queue[0]).toMatchObject({text:'保留文字',state:'unconfirmed'})
 state='ready';voice.handleAgentState({state:'ready',sessionId:'s1',messages:[]});expect(send).toHaveBeenCalledTimes(1)
 expect(f.captureEnable).not.toHaveBeenCalled()
})
it('reply output remains usable for typed turns when VOICE capture cannot enable',async()=>{
 f.captureEnable.mockResolvedValueOnce({ok:false})
 const {voice,send}=fixture();await voice.enable();expect(voice.snapshot().enabled).toBe(false)
 await voice.enableOutput();expect(voice.snapshot().outputEnabled).toBe(true)
 voice.enqueueText('文字语音回复');expect(send).toHaveBeenCalledExactlyOnceWith('文字语音回复')
 const subscriptionId=f.attach.mock.calls[0]?.[0]?.subscriptionId
 voice.expectReply('text-run');f.cloud.send({type:'tts.started',subscriptionId,runId:'text-run',audioStreamId:'text-audio'})
 expect(f.sinkSend).toHaveBeenCalledWith(expect.objectContaining({type:'tts.started',runId:'text-run'}))
 expect(f.captureEnable).toHaveBeenCalledTimes(1)
})
it('remote teardown failure cannot block local stop, state publication or later activation',async()=>{
 const {voice}=fixture();await voice.enableOutput();const subscriptionId=f.attach.mock.calls[0]?.[0]?.subscriptionId
 voice.expectReply('prior-run')
 f.stopSpeech.mockImplementationOnce(()=>{throw Error('VOICE_CHANNEL_UNAVAILABLE')})
 expect(()=>f.cloud.send({type:'disabled',subscriptionId})).not.toThrow()
 expect(voice.snapshot()).toMatchObject({enabled:false,outputEnabled:false,playback:'idle'})
 expect(f.sinkStop).toHaveBeenCalled()
 await voice.enableOutput();expect(voice.snapshot().outputEnabled).toBe(true)
 voice.disable();expect(voice.snapshot().outputEnabled).toBe(false)
})
