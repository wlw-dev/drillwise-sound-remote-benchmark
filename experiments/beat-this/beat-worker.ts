import * as ort from '../../../drill-wise/node_modules/onnxruntime-web/dist/ort.wasm.min.mjs';
import { beatChunks, rhythmFromLogits } from './beat-model';
import { BEAT_SAMPLE_RATE, logMelChunk, MEL_BANDS } from './beat-spectrogram';

// 单线程 WASM 不依赖 WebGPU、SharedArrayBuffer 或宿主页的跨域隔离头。
ort.env.wasm.numThreads = 1;
self.onmessage = async ({ data }) => {
  let session: ort.InferenceSession | undefined;
  try {
    const audio = data.audio as Float32Array;
    if (!(audio instanceof Float32Array) || audio.length < 2 || audio.length > BEAT_SAMPLE_RATE * 3600 || audio.some(n => !Number.isFinite(n))) throw new Error('Invalid audio');
    session = await ort.InferenceSession.create(new URL('/vendor/beat-this/small0.onnx', location.href).href, { executionProviders: ['wasm'] });
    const response = await fetch(new URL('/vendor/beat-this/mel-filterbank.bin', location.href));
    if (!response.ok) throw new Error('Missing filterbank');
    const bank = new Float32Array(await response.arrayBuffer());
    const frames = Math.floor(audio.length / 441) + 1, beats = new Float32Array(frames).fill(-1000), downbeats = new Float32Array(frames).fill(-1000);
    const chunks = beatChunks(frames);
    // keep_first：逆序聚合，丢掉每个窗口两端各 6 帧的预测。
    for (let i = chunks.length - 1; i >= 0; i--) {
      const chunk = chunks[i]!, mel = logMelChunk(audio, bank, chunk.start, chunk.length);
      const input = new ort.Tensor('float32', mel, [1, chunk.length, MEL_BANDS]);
      const output = await session.run({ mel: input });
      try {
        const beat = output.beat_logits?.data, downbeat = output.downbeat_logits?.data;
        if (!(beat instanceof Float32Array) || !(downbeat instanceof Float32Array) || beat.length !== chunk.length || downbeat.length !== chunk.length || beat.some(n => !Number.isFinite(n)) || downbeat.some(n => !Number.isFinite(n))) throw new Error('Invalid beat logits');
        for (let j = 6; j < chunk.length - 6; j++) {
          const index = chunk.start + j;
          if (index >= 0 && index < frames) { beats[index] = beat[j]!; downbeats[index] = downbeat[j]!; }
        }
      } finally { input.dispose(); Object.values(output).forEach(tensor => tensor.dispose()); }
      self.postMessage({ type: 'progress', fraction: (chunks.length - i) / chunks.length });
    }
    const rhythm = rhythmFromLogits(beats, downbeats, audio.length / BEAT_SAMPLE_RATE);
    self.postMessage({ type: 'result', rhythm }, { transfer: [rhythm.beats.buffer, rhythm.downbeats.buffer] });
  } catch { self.postMessage({ type: 'error' }); }
  finally { await session?.release(); }
};
