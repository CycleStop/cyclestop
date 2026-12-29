import { expect, it, vi } from 'vitest'
import { createPcmPlayer } from './pcmPlayer'
it('tracks output until scheduled nodes end, not merely server tts.ended', async () => {
 const states:string[] = [], nodes:any[] = []
 const context:any = {state:'suspended',currentTime:0,destination:{},resume:async()=>{context.state='running'},close:async()=>{context.state='closed'},createBuffer:(_channels:number,length:number,rate:number)=>({duration:length/rate,copyToChannel:vi.fn()}),createBufferSource:()=>{const node={onended:null,start:vi.fn(),stop:vi.fn(),connect:vi.fn(),disconnect:vi.fn()};nodes.push(node);return node}}
 const player=createPcmPlayer({createContext:()=>context,onState:state=>states.push(state)})
 expect(player.contextState()).toBe('uninitialized')
 player.start({runId:'r',audioStreamId:'s',format:{encoding:'pcm_s16le',sampleRate:24000,channels:1}})
 await player.resume()
 expect(player.contextState()).toBe('running')
 player.push({audioStreamId:'s',sequence:0,pcm:new Uint8Array(4800)})
 player.end('s')
 expect(states.at(-1)).toBe('playing')
 expect(nodes[0].start).toHaveBeenCalledOnce()
 nodes[0].onended()
 expect(states.at(-1)).toBe('completed')
 player.dispose()
 expect(states.at(-1)).toBe('idle')
})
