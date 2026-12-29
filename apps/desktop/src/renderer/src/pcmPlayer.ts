// Adapted from platform assistant/pcm-player.ts; same PCM queue semantics.
import { pcm16ToFloat32, VOICE_LIMITS, TTS_FORMAT } from '../../shared/agentVoice';

export type PlaybackState = 'idle' | 'preparing' | 'playing' | 'completed';
type Stream = { runId: string; streamId?: string; sequence: number; chunks: Uint8Array[]; bytes: number; ended: boolean; started: boolean; nextAt: number; nodes: Set<AudioBufferSourceNode> };
/** One page, one PCM queue. Agent completion intentionally has no player operation. */
export function createPcmPlayer(options: { createContext?: () => AudioContext; onState?: (state: PlaybackState) => void; onError?: (runId: string, code: string) => void } = {}) {
  let context: AudioContext | undefined, totalBytes = 0, disposed = false;
  const runs: Stream[] = [], stopped = new Set<string>();
  const state = (value: PlaybackState) => { if (!disposed) options.onState?.(value); };
  function expect(runId: string) { if (!disposed && !stopped.has(runId) && !runs.some(run => run.runId === runId)) { runs.push({ runId, sequence: 0, chunks: [], bytes: 0, ended: false, started: false, nextAt: 0, nodes: new Set() }); if (runs.length === 1) state('preparing'); } }
  function remove(run: Stream) {
    for (const node of run.nodes) { node.onended = null; try { node.stop(); } catch { /* Already ended. */ } node.disconnect(); }
    totalBytes -= run.bytes; run.bytes = 0; run.chunks = []; run.nodes.clear();
    const index = runs.indexOf(run); if (index >= 0) runs.splice(index, 1);
  }
  function stop(runId?: string) {
    const selected = runs.filter(run => !runId || run.runId === runId), affected = selected.map(run => run.runId);
    if (runId) stopped.add(runId);
    for (const run of selected) { stopped.add(run.runId); remove(run); }
    if (runs.length) pump(); else state('idle');
    return affected;
  }
  function fail(run: Stream, code: string) { const id = run.runId; stop(id); options.onError?.(id, code); }
  function pump() {
    const run = runs[0]; if (!run || !context || disposed) return;
    if (run.ended && !run.chunks.length && !run.nodes.size) { remove(run); state(runs.length ? 'preparing' : 'completed'); pump(); return; }
    if (!run.streamId || !run.started && run.bytes < TTS_FORMAT.sampleRate * 2 * .1 && !run.ended) { state('preparing'); return; }
    run.started = true;
    if (!run.chunks.length && !run.nodes.size && !run.ended) state('preparing');
    for (const pcm of run.chunks.splice(0)) {
      const samples = pcm16ToFloat32(pcm), buffer = context.createBuffer(1, samples.length, TTS_FORMAT.sampleRate);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
      const node = context.createBufferSource(); node.buffer = buffer; node.connect(context.destination); run.nodes.add(node);
      node.onended = () => { if (!run.nodes.delete(node)) return; node.disconnect(); totalBytes -= pcm.byteLength; run.bytes -= pcm.byteLength; pump(); };
      const startAt = Math.max(context.currentTime + .01, run.nextAt); run.nextAt = startAt + buffer.duration;
      node.start(startAt); state('playing');
    }
  }
  return {
    expect,
    contextState: () => context?.state ?? 'uninitialized',
    async resume() { if (disposed) return; context ??= options.createContext ? options.createContext() : new AudioContext(); await context.resume(); pump(); },
    start(input: { runId: string; audioStreamId: string; format: { encoding: string; sampleRate: number; channels: number } }) {
      if (disposed || stopped.has(input.runId)) return;
      expect(input.runId); const run = runs.find(run => run.runId === input.runId)!;
      if (input.format.encoding !== 'pcm_s16le' || input.format.sampleRate !== 24000 || input.format.channels !== 1 || run.streamId) { fail(run, 'INVALID_AUDIO_FORMAT'); return; }
      run.streamId = input.audioStreamId; pump();
    },
    push(input: { audioStreamId: string; sequence: number; pcm: Uint8Array }) {
      const run = runs.find(run => run.streamId === input.audioStreamId); if (!run || disposed || stopped.has(run.runId)) return;
      const { pcm } = input;
      if (run.ended || input.sequence !== run.sequence || !Number.isInteger(input.sequence) || !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength + VOICE_LIMITS.pcmHeaderBytes > VOICE_LIMITS.pcmFrameBytes) { fail(run, 'INVALID_AUDIO_FRAME'); return; }
      if (totalBytes + pcm.byteLength > VOICE_LIMITS.playbackBytes) { fail(run, 'PLAYBACK_BUFFER_LIMIT'); return; }
      run.sequence++; run.chunks.push(pcm.slice()); run.bytes += pcm.byteLength; totalBytes += pcm.byteLength; pump();
    },
    end(audioStreamId: string) { const run = runs.find(run => run.streamId === audioStreamId); if (!run) return; run.ended = true; pump(); },
    stop,
    knownRuns: () => runs.map(run => run.runId),
    dispose() { if (disposed) return; stop(); disposed = true; void context?.close().catch(() => {}); context = undefined; },
  };
}
export type PcmPlayer = ReturnType<typeof createPcmPlayer>;
