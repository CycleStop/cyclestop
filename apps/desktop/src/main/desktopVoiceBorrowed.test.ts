import {expect,it,vi} from 'vitest'
import {randomUUID} from 'node:crypto'
const f=vi.hoisted(()=>({stop:vi.fn(),start:vi.fn(async()=>{})}))
vi.mock('./audioSink',()=>({HostAudioSink:class{start=f.start;stop=f.stop;send(){}dispose(){}}}))
vi.mock('./siteVoice',()=>({SiteVoice:class{async enable(){return {ok:true}}invalidate(){}handleStatus(){}handleCapture(){}}}))
import {DesktopVoice} from './desktopVoice'
it('real borrowed CloudVoice close cleans DesktopVoice and allows a later session without closing the owning socket',async()=>{
 let listener:((event:any)=>void)|undefined
 let sessionId=randomUUID()
 const disconnect=vi.fn(),sendMedia=vi.fn()
 const channel={getVoiceChannelId:()=>randomUUID(),sendMedia,disconnect,onMedia:(receive:(event:any)=>void)=>{listener=receive;return()=>{if(listener===receive)listener=undefined}}}
 const publish=vi.fn()
 const voice=new DesktopVoice({runtime:{acknowledgeCapture(){},revokeVoice(){}} as any,channel:channel as any,service:()=>({snapshot:()=>({state:'ready',sessionId}),send:async()=>{}}) as any,publish})
 await voice.enable();await voice.enableOutput();voice.expectReply(randomUUID())
 expect(voice.snapshot()).toMatchObject({enabled:true,outputEnabled:true})
 const oldListener=listener!
 expect(()=>oldListener({type:'voice.disconnected'})).not.toThrow()
 expect(voice.snapshot()).toMatchObject({enabled:false,outputEnabled:false,playback:'idle'})
 expect(f.stop).toHaveBeenCalled();expect(listener).toBeUndefined();expect(disconnect).not.toHaveBeenCalled()
 expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({enabled:false,outputEnabled:false}))
 sessionId=randomUUID();await voice.enable();await voice.enableOutput()
 expect(voice.snapshot()).toMatchObject({enabled:true,outputEnabled:true})
 oldListener({type:'voice.disconnected'});expect(voice.snapshot().outputEnabled).toBe(true)
 voice.disable();expect(voice.snapshot()).toMatchObject({enabled:false,outputEnabled:false});expect(disconnect).not.toHaveBeenCalled()
})
