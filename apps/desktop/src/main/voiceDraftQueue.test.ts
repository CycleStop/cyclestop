import {expect,it,vi} from 'vitest'
import {VoiceDraftQueue} from './voiceDraftQueue'
const tick=()=>new Promise(resolve=>setTimeout(resolve,0))
it('retains busy speech, edits/deletes unsent drafts, dispatches serially',async()=>{
 let ready=false;const completions:Array<()=>void>=[]
 const send=vi.fn(()=>new Promise<void>(resolve=>completions.push(resolve)))
 const queue=new VoiceDraftQueue({ready:()=>ready,send,confirmed:()=>true,changed:vi.fn()})
 queue.enqueue('1','first');queue.enqueue('2','second');queue.enqueue('3','delete')
 queue.edit('2');queue.edit('2','edited');queue.drop('3');expect(send).not.toHaveBeenCalled()
 ready=true;queue.drain();expect(send).toHaveBeenCalledExactlyOnceWith('first')
 queue.drain();expect(send).toHaveBeenCalledTimes(1)
 completions.shift()!();await tick();expect(send).toHaveBeenLastCalledWith('edited')
 completions.shift()!();await tick();expect(queue.snapshot()).toEqual([])
})
it('failed or unconfirmed execution is retained and never replayed; later drafts paused',async()=>{
 let ready=false
 const send=vi.fn(async()=>{throw Error('CONNECTION_LOST')})
 const queue=new VoiceDraftQueue({ready:()=>ready,send,confirmed:()=>false,changed:vi.fn()})
 queue.enqueue('1','unknown');queue.enqueue('2','next');ready=true;queue.drain();await tick()
 expect(queue.snapshot().map(v=>v.state)).toEqual(['unconfirmed','paused'])
 queue.drain();queue.drop('1');queue.edit('1','retry');expect(send).toHaveBeenCalledTimes(1)
})
it('clear fences late settlement from prior session and editing blocks FIFO',async()=>{
 let finish!:()=>void;let ready=false
 const send=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve}))
 const queue=new VoiceDraftQueue({ready:()=>ready,send,confirmed:()=>true,changed:vi.fn()})
 queue.enqueue('1','old');ready=true;queue.drain();queue.clear();ready=false;queue.enqueue('2','new');queue.edit('2');finish();await tick()
 ready=true;queue.drain();expect(send).toHaveBeenCalledTimes(1);expect(queue.snapshot()[0]?.state).toBe('editing')
 queue.drop('2');expect(queue.snapshot()).toEqual([])
})
