import { afterEach, expect, it, vi } from 'vitest'
import { voiceTrace } from './voiceTrace'
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
it('logs only allowlisted metadata when the existing trace switch is enabled', () => {
 const log = vi.spyOn(console, 'info').mockImplementation(() => {})
 vi.stubEnv('CYCLESTOP_ASSISTANT_TRACE', '1')
 voiceTrace('test', { type: 'tts.started', provider: 'tencent', frames: 12, bytes: 24000, text: 'private transcript', authorization: 'Bearer secret', pcm: 'private audio', timestamp: 'injected timestamp' } as any)
 expect(log).toHaveBeenCalledTimes(1)
 const [prefix, raw] = log.mock.calls[0]!
 const value = JSON.parse(String(raw))
 expect(prefix).toBe('[voice]')
 expect(value).toEqual({ event: 'test', timestamp: expect.any(String), type: 'tts.started', provider: 'tencent', frames: 12, bytes: 24000 })
 expect(new Date(value.timestamp).toISOString()).toBe(value.timestamp)
})
it('does not log by default', () => {
 const log = vi.spyOn(console, 'info').mockImplementation(() => {})
 vi.stubEnv('CYCLESTOP_ASSISTANT_TRACE', '')
 voiceTrace('test', {code:'synthetic'})
 expect(log).not.toHaveBeenCalled()
})

it('omits unrecognized remote codes, providers and IDs even in named metadata fields', () => {
 const log = vi.spyOn(console, 'info').mockImplementation(() => {})
 vi.stubEnv('CYCLESTOP_ASSISTANT_TRACE', '1')
 voiceTrace('channel.media', { type: 'tts.unrecognized', provider: 'private', code: 'PRIVATE_TOKEN', runId: 'private', streamId: 'private' })
 expect(JSON.parse(String(log.mock.calls[0]![1]))).toEqual({ event: 'channel.media', timestamp: expect.any(String) })
})
