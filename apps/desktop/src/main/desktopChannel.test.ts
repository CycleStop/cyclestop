import { afterEach, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { DesktopChannel } from './desktopChannel'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function fixture(status = 'completed') {
 const http = createServer((req, res) => {
  expect(req.headers['x-cs-session-source']).toBe('cyclekit')
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({sessionId:'session-1'}))
 })
 const wss = new WebSocketServer({ server:http })
 let peer: WebSocket
 let submitted: any
 const detail = (turns: unknown[] = []) => ({session:{sessionId:'session-1',source:'cyclekit',historyRevision:'1'},messages:[],turns})
 wss.on('connection', socket => {
  peer=socket
  socket.on('message', (raw,binary) => {
   if(binary)return
   const value=JSON.parse(raw.toString())
   if(value.type==='bind')socket.send(JSON.stringify({type:'bound',bindingId:'binding-1',session:detail()}))
   if(value.type==='auth.update')socket.send(JSON.stringify({type:'auth.updated',bindingId:'binding-1'}))
   if(value.type==='turn.submit'){
    submitted=value
    socket.send(JSON.stringify({type:'agent.event',bindingId:'binding-1',runId:value.input.runId,event:{type:'TEXT_MESSAGE_CONTENT',delta:'hello'}}))
    socket.send(JSON.stringify({type:'session.updated',bindingId:'binding-1',session:detail([{runId:value.input.runId,status}])}))
   }
  })
 })
 await new Promise<void>(resolve=>http.listen(0,'127.0.0.1',resolve))
 cleanup.push(async()=>{for(const client of wss.clients)client.terminate();await new Promise<void>(resolve=>wss.close(()=>http.close(()=>resolve())))})
 const addr=http.address() as {port:number}
 const channel=new DesktopChannel({baseUrl:`http://127.0.0.1:${addr.port}`,authorize:async()=> 'test-credential',readTool:async()=>({}),onDisconnected:vi.fn()})
 cleanup.push(async()=>channel.disconnect())
 return {channel,submitted:()=>submitted,peer:()=>peer!}
}
it('uses cyclekit header, canonical bound history and confirmed completed run',async()=>{
 const {channel,submitted}=await fixture()
 const signal=new AbortController().signal
 expect(await channel.create(signal)).toBe('session-1')
 await channel.bind('session-1','activation',signal)
 expect(await channel.turn('question',{status:'not_started'},signal)).toBe('hello')
 expect(submitted().historyRevision).toBe('1')
 expect(submitted().input.messages).toEqual([{id:expect.any(String),role:'user',content:'question'}])
})
it.each(['failed','cancelled','unknown'])('does not report %s settlement as success',async status=>{
 const {channel}=await fixture(status)
 const signal=new AbortController().signal
 await channel.bind('session-1','activation',signal)
 await expect(channel.turn('question',{},signal)).rejects.toThrow('TURN_RESULT_UNCONFIRMED')
})
it('does not abort create response when activation is stopped after dispatch',async()=>{
 let release!:()=>void
 const response=new Promise<void>(resolve=>{release=resolve})
 const controller=new AbortController()
 const fakeFetch=vi.fn(async(_url:unknown,init?:RequestInit)=>{
  controller.abort();expect(init?.signal?.aborted).toBe(false)
  await response;return new Response(JSON.stringify({sessionId:'late'}))
 })
 const channel=new DesktopChannel({baseUrl:'http://localhost',authorize:async()=> 'test',readTool:async()=>({}),onDisconnected:()=>{},fetch:fakeFetch as typeof fetch})
 const creation=channel.create(controller.signal)
 await Promise.resolve();release()
 expect(await creation).toBe('late')
})
it('routes media on the bound socket without opening another Turn owner',async()=>{
 const {channel,peer}=await fixture()
 const events:Array<Record<string,unknown>|Buffer>=[]
 const unsubscribe=channel.onMedia(event=>events.push(event))
 await channel.bind('session-1','activation',new AbortController().signal)
 peer().send(JSON.stringify({type:'voice.ready',channelId:'voice-1'}))
 await vi.waitFor(()=>expect(channel.getVoiceChannelId()).toBe('voice-1'))
 peer().send(Buffer.from([1,2,3]))
 await vi.waitFor(()=>expect(events.some(Buffer.isBuffer)).toBe(true))
 expect(()=>channel.sendMedia({type:'turn.submit'})).toThrow('INVALID_MEDIA_MESSAGE')
 const received=new Promise<Buffer>(resolve=>peer().once('message',raw=>resolve(Buffer.from(raw as Buffer))))
 channel.sendMedia(new Uint8Array([4,5,6]))
 expect(await received).toEqual(Buffer.from([4,5,6]))
 unsubscribe();channel.disconnect()
 expect(channel.getVoiceChannelId()).toBeNull()
 expect(()=>channel.sendMedia({type:'audio.start'})).toThrow('VOICE_CHANNEL_UNAVAILABLE')
})
it('refreshes authorization using a single pending request and waits for acknowledgement',async()=>{
 const {channel,peer}=await fixture()
 await channel.bind('session-1','activation',new AbortController().signal)
 let requests=0
 peer().on('message',raw=>{if(JSON.parse(raw.toString()).type==='auth.update')requests++})
 await Promise.all([channel.updateAuthorization(),channel.updateAuthorization()])
 expect(requests).toBe(1)
})

it('lists cyclekit sessions with current admission and cursor without creating a session',async()=>{
 const item={sessionId:'prior-session',source:'cyclekit',status:'closed',executionGuard:'idle',createdAt:'2026-11-12T00:00:00Z',lastActiveAt:'2026-11-12T00:01:00Z',expiresAt:null,closedAt:'2026-11-12T00:01:00Z',firstUserInputPreview:'训练回顾'}
 const fetcher=vi.fn(async(_url:unknown,_init:unknown)=>new Response(JSON.stringify({items:[item],nextCursor:'cursor_2',hasMore:true}),{status:200}))
 const authorize=vi.fn(async()=> 'current-test-proof')
 const channel=new DesktopChannel({baseUrl:'https://example.org',authorize,readTool:async()=>({}),onDisconnected:vi.fn(),fetch:fetcher as typeof fetch})
 expect((await channel.list('cursor_1')).items).toEqual([item]);expect(authorize).toHaveBeenCalledTimes(1)
 const [url,request]=fetcher.mock.calls[0] as [URL,RequestInit]
 expect(url.pathname).toBe('/agent/sessions');expect(url.searchParams.get('cursor')).toBe('cursor_1');expect(url.searchParams.get('limit')).toBe('20')
 expect(request.method).toBe('GET');expect(request.headers).toEqual({authorization:'current-test-proof','x-cs-session-source':'cyclekit'})
 expect(channel.getVoiceChannelId()).toBeNull()
 await expect(channel.list('../bad')).rejects.toThrow('INVALID_CURSOR');expect(fetcher).toHaveBeenCalledTimes(1)
})
it('list rejects foreign source and propagates unavailable backend',async()=>{
 const fetcher=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({items:[{source:'main'}],nextCursor:null,hasMore:false}),{status:200})).mockResolvedValueOnce(new Response('',{status:503}))
 const channel=new DesktopChannel({baseUrl:'https://example.org',authorize:async()=> 'test-proof',readTool:async()=>({}),onDisconnected:vi.fn(),fetch:fetcher})
 await expect(channel.list()).rejects.toThrow('INVALID_SESSION_LIST');await expect(channel.list()).rejects.toThrow('AGENT_HTTP_503')
})
it('reads reply preference at actual dispatch after auth, not when input was queued',async()=>{
 const {channel,submitted,peer}=await fixture();const signal=new AbortController().signal
 await channel.bind('session-1','activation-1',signal)
 peer().send(JSON.stringify({type:'voice.ready',channelId:'media-1'}));await new Promise(resolve=>setTimeout(resolve,5))
 let output=true;const onDispatch=vi.fn()
 const pending=channel.turn('queued earlier',{},signal,()=>output?{tts:{enabled:true}}:undefined,onDispatch)
 output=false;await pending;expect(submitted().input.forwardedProps).toBeUndefined();expect(onDispatch).not.toHaveBeenCalled()
 output=true;await channel.turn('next reply',{},signal,()=>output?{tts:{enabled:true}}:undefined,onDispatch)
 expect(submitted().input.forwardedProps.csVoice.tts.enabled).toBe(true);expect(onDispatch).toHaveBeenCalledTimes(1)
})
it('records safe remote close code and never logs arbitrary close reason',async()=>{
 vi.stubEnv('CYCLESTOP_ASSISTANT_TRACE','1');const log=vi.spyOn(console,'info').mockImplementation(()=>{})
 try{
  const {channel,peer}=await fixture();await channel.bind('session-1','activation-1',new AbortController().signal)
  peer().close(1008,'private-server-reason-token')
  await vi.waitFor(() => {
   const messages=log.mock.calls.map(args=>String(args[1]))
   expect(messages.some(text=>text.includes('"stage":"closed"')&&text.includes('"closeCode":1008'))).toBe(true)
  })
  const messages=log.mock.calls.map(args=>String(args[1]))
  expect(messages.join('')).not.toContain('private-server-reason-token');expect(messages.join('')).toContain('REDACTED_REMOTE_REASON')
 }finally{vi.unstubAllEnvs();log.mockRestore()}
})
it('records invalid-frame termination stage without logging the payload',async()=>{
 vi.stubEnv('CYCLESTOP_ASSISTANT_TRACE','1');const log=vi.spyOn(console,'info').mockImplementation(()=>{})
 try{
  const {channel,peer}=await fixture();await channel.bind('session-1','activation-1',new AbortController().signal)
  peer().send('private-invalid-json');await new Promise(resolve=>setTimeout(resolve,15))
  const messages=log.mock.calls.map(args=>String(args[1])).join('')
  expect(messages).toContain('frame.invalid');expect(messages).not.toContain('private-invalid-json')
 }finally{vi.unstubAllEnvs();log.mockRestore()}
})

it('uses only the isolated authorization and deadline for logout closeout', async () => {
  const authorize = vi.fn(async () => { throw new Error('LIVE_AUTH_MUST_NOT_RUN') })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}))
  const channel = new DesktopChannel({ baseUrl: 'https://example.org', authorize,
    readTool: async () => ({}), onDisconnected: vi.fn(), fetch: fetcher })
  const signal = new AbortController().signal
  await channel.closeRevokedSession('existing-session', Promise.resolve('Bearer isolated'), signal)
  const [url, request] = fetcher.mock.calls[0]!
  expect(String(url)).toBe('https://example.org/agent/sessions/existing-session/close')
  expect(request).toMatchObject({ signal, redirect: 'error', headers: { authorization: 'Bearer isolated' } })
  await expect(channel.closeRevokedSession('existing-session', Promise.resolve('Bearer expired'),
    AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetcher).toHaveBeenCalledOnce()
  expect(authorize).not.toHaveBeenCalled()
})
