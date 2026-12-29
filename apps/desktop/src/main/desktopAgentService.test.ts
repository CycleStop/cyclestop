import { describe, expect, it, vi } from 'vitest'
import { DesktopAgentService, type PendingAgentSession } from './desktopAgentService'
function fixture() {
 const channel = { create: vi.fn(async () => 'session-1'), bind: vi.fn(async () => {}), turn: vi.fn(async () => 'reply'), closeSession: vi.fn(async () => {}), disconnect: vi.fn() }
 const options = { channel, authorized: vi.fn(async () => true), readContext: vi.fn(async () => ({ status: 'not_started' })), onState: vi.fn(), stopIo: vi.fn() }
 return { channel, options, service: new DesktopAgentService(options) }
}
describe('DesktopAgentService', () => {
 it('coalesces start and survives view reads, injects each context', async () => {
  const { service, channel, options } = fixture()
  await Promise.all([service.start(), service.start()]); expect(channel.create).toHaveBeenCalledTimes(1)
  service.snapshot(); await service.send('hello'); await service.send('again')
  expect(options.readContext).toHaveBeenCalledTimes(2); expect(service.snapshot().sessionId).toBe('session-1')
  await service.stop(); expect(service.snapshot().state).toBe('off'); expect(channel.closeSession).toHaveBeenCalledWith('session-1')
 })
 it('does not create sessions without platform admission', async () => {
  const { service, channel, options } = fixture(); options.authorized.mockResolvedValue(false)
  await service.start(); expect(channel.create).not.toHaveBeenCalled(); expect(service.snapshot().error).toBe('LOGIN_REQUIRED')
 })
 it('does not replay uncertain turns', async () => {
  const { service, channel } = fixture(); channel.turn.mockRejectedValue(new Error('lost'))
  await service.start(); await service.send('once'); expect(service.snapshot().state).toBe('disconnected')
  await expect(service.send('again')).rejects.toThrow('AGENT_NOT_READY'); expect(channel.turn).toHaveBeenCalledTimes(1)
 })
 it('retains unconfirmed close rather than allowing new session', async () => {
  const { service, channel } = fixture(); await service.start(); channel.closeSession.mockRejectedValue(new Error('busy'))
  await service.stop(); expect(service.snapshot().state).toBe('close_pending'); await expect(service.start()).rejects.toThrow('SESSION_CLOSE_PENDING')
 })
 it('closes late create when stopped during startup', async () => {
  const { service, channel } = fixture(); let resolve!: (value: string) => void
  channel.create.mockImplementation(() => new Promise<string>(r => { resolve = r }))
  const opening = service.start(); await vi.waitFor(()=>expect(channel.create).toHaveBeenCalledOnce()); const stopping = service.stop(); resolve('late-session'); await opening; await stopping
  expect(channel.bind).not.toHaveBeenCalled(); expect(channel.closeSession).toHaveBeenCalledWith('late-session'); expect(service.snapshot().state).toBe('off')
 })
})

it('keeps unknown create close_pending even after stop, blocking duplicate creation', async () => {
 const { service, channel } = fixture()
 channel.create.mockRejectedValue(new Error('timeout'))
 await service.start(); expect(service.snapshot().state).toBe('close_pending')
 await service.stop(); expect(service.snapshot().state).toBe('close_pending')
 await expect(service.start()).rejects.toThrow('SESSION_CLOSE_PENDING')
 expect(channel.create).toHaveBeenCalledTimes(1)
})
it('revokes I/O on authorization loss without calling a turn', async () => {
 const { service, channel, options } = fixture()
 await service.start(); options.authorized.mockResolvedValue(false)
 await service.send('hello')
 expect(channel.turn).not.toHaveBeenCalled()
 expect(options.stopIo).toHaveBeenCalledOnce()
 expect(channel.disconnect).toHaveBeenCalledOnce()
 expect(service.snapshot().error).toBe('LOGIN_REQUIRED')
})
it('allows retry after explicit create rejection, but not after server uncertainty',async()=>{
 const {service,channel}=fixture()
 channel.create.mockRejectedValueOnce(new Error('AGENT_HTTP_403'))
 await service.start();expect(service.snapshot().state).toBe('error')
 await service.start();expect(service.snapshot().state).toBe('ready')
})
it('keeps 500 creation result unknown',async()=>{
 const {service,channel}=fixture()
 channel.create.mockRejectedValueOnce(new Error('AGENT_HTTP_500'))
 await service.start();expect(service.snapshot().state).toBe('close_pending')
})

function journalFixture() {
 const base=fixture()
 let owner='user-a'
 const records=new Map<string,PendingAgentSession>()
 const journal={owner:async()=>owner,read:async(id:string)=>records.get(id)??null,write:async(id:string,value:PendingAgentSession|null)=>{if(value)records.set(id,structuredClone(value));else records.delete(id)}}
 const options={...base.options,journal}
 return {...base,options,records,setOwner:(value:string)=>{owner=value},service:new DesktopAgentService(options)}
}
it('persists before dispatch and reconciles known session after restart without replay',async()=>{
 const f=journalFixture()
 f.channel.create.mockImplementation(async()=>{expect(f.records.get('user-a')?.sessionId).toBeNull();return 'session-1'})
 await f.service.start()
 expect(f.records.get('user-a')?.sessionId).toBe('session-1')
 const restarted=new DesktopAgentService(f.options)
 await restarted.recover()
 expect(f.channel.closeSession).toHaveBeenCalledWith('session-1')
 expect(f.records.size).toBe(0)
 expect(restarted.snapshot().state).toBe('off')
 expect(f.channel.create).toHaveBeenCalledTimes(1);expect(f.channel.turn).not.toHaveBeenCalled()
})
it('keeps unknown creation across restart and does not guess a Session',async()=>{
 const f=journalFixture();f.channel.create.mockRejectedValue(new Error('timeout'))
 await f.service.start()
 const restarted=new DesktopAgentService(f.options);await restarted.recover()
 expect(restarted.snapshot().state).toBe('close_pending')
 await expect(restarted.start()).rejects.toThrow('SESSION_CLOSE_PENDING')
 expect(f.channel.closeSession).not.toHaveBeenCalled()
})
it('does not close another user pending Session and retains busy close',async()=>{
 const f=journalFixture();await f.service.start()
 f.setOwner('user-b');const restarted=new DesktopAgentService(f.options);await restarted.recover()
 expect(f.channel.closeSession).not.toHaveBeenCalled();expect(f.records.has('user-a')).toBe(true)
 f.setOwner('user-a');f.channel.closeSession.mockRejectedValue(new Error('busy'))
 await restarted.recover();expect(restarted.snapshot().state).toBe('close_pending');expect(f.records.has('user-a')).toBe(true)
})
it('stop aborts an in-flight turn and closes only after retaining its Session',async()=>{
 const f=journalFixture()
 let signal:AbortSignal|undefined
 f.channel.turn.mockImplementation((...args:any[])=>new Promise<string>((_resolve,reject)=>{const s=args[2] as AbortSignal;signal=s;s?.addEventListener('abort',()=>reject(new Error('CANCELLED')),{once:true})}))
 await f.service.start();const turn=f.service.send('hello')
 await vi.waitFor(()=>expect(signal).toBeDefined())
 await f.service.stop();await turn
 expect(signal?.aborted).toBe(true);expect(f.service.snapshot().state).toBe('off');expect(f.records.size).toBe(0)
})

it('late recovery closes old record but never clears another identity UI state',async()=>{
 const f=journalFixture();await f.service.start()
 let release!:()=>void
 f.channel.closeSession.mockImplementation(()=>new Promise<void>(r=>{release=r}))
 const restarted=new DesktopAgentService(f.options);const recovery=restarted.recover()
 await vi.waitFor(()=>expect(f.channel.closeSession).toHaveBeenCalledOnce())
 f.setOwner('user-b');release();await recovery
 // It did not claim off as if the new user's lifecycle had been reconciled.
 expect(restarted.snapshot().state).toBe('close_pending')
 expect(f.records.has('user-a')).toBe(false)
 await restarted.recover();expect(restarted.snapshot().state).toBe('off')
})

it('identity revocation hides old chat and session immediately without losing close identity',async()=>{
 const f=journalFixture();await f.service.start();await f.service.send('private message')
 expect(f.service.snapshot().messages.length).toBe(2)
 f.service.revokeIdentity()
 expect(f.service.snapshot().messages).toEqual([]);expect(f.service.snapshot().sessionId).toBeNull()
 await f.service.stop()
 expect(f.channel.closeSession).toHaveBeenCalledWith('session-1')
 expect(f.service.snapshot().messages).toEqual([]);expect(f.records.size).toBe(0)
})
it('ordinary explicit stop retains chat while identity revocation clears it',async()=>{
 const f=fixture();await f.service.start();await f.service.send('normal')
 await f.service.stop();expect(f.service.snapshot().messages.length).toBe(2)
 f.service.revokeIdentity();expect(f.service.snapshot().messages).toEqual([])
})
