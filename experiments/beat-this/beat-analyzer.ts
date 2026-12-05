import { browser } from '../../../drill-wise/node_modules/wxt/dist/browser.mjs';
import { validRhythm, type RhythmEvidence } from './beat-model';
import { BEAT_SAMPLE_RATE } from './beat-spectrogram';

export function analyzeBeats(audio: Pick<AudioBuffer, 'sampleRate' | 'length' | 'numberOfChannels' | 'getChannelData'>, signal: AbortSignal, progress: (fraction: number) => void = () => {}): Promise<RhythmEvidence> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  const duration = audio.length / audio.sampleRate;
  if (audio.sampleRate !== BEAT_SAMPLE_RATE || duration < 0.5 || duration > 3600) return Promise.reject(new Error('Invalid beat audio'));
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe'); frame.hidden = true; frame.setAttribute('aria-hidden', 'true');
    // 预研页面不在当前免费版的 WXT 页面清单中，恢复实验构建时再注册。
    const nonce = crypto.randomUUID(); frame.src = (browser.runtime as { getURL(path: string): string }).getURL('/beat-analysis.html') + `#${nonce}`;
    const channel = new MessageChannel(); let settled = false;
    // 模型失败不能拖住传统结果；取消时移除 iframe 并终止其中的 Worker。
    const cleanup = () => { clearTimeout(timer); clearTimeout(readyTimer); signal.removeEventListener('abort', abort); channel.port1.postMessage({ type: 'cancel' }); channel.port1.close(); frame.remove(); };
    const fail = (error: Error) => { if (settled) return; settled = true; cleanup(); reject(error); };
    const abort = () => fail(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => fail(new Error('Beat analysis timed out')), Math.min(120000, 15000 + duration * 100));
    const readyTimer = setTimeout(() => fail(new Error('Beat engine unavailable')), 10000);
    channel.port1.onmessage = ({ data }) => {
      if (settled) return;
      if (data?.type === 'ready') clearTimeout(readyTimer);
      if (data?.type === 'progress' && Number.isFinite(data.fraction)) progress(Math.max(0, Math.min(1, data.fraction)));
      if (data?.type === 'error') fail(new Error('Beat analysis unavailable'));
      if (data?.type === 'result') {
        if (!validRhythm(data.rhythm, duration)) { fail(new Error('Invalid beat result')); return; }
        settled = true; cleanup(); resolve(data.rhythm);
      }
    };
    frame.onload = () => {
      if (settled) return;
      try {
        const left = audio.getChannelData(0), right = audio.getChannelData(Math.min(1, audio.numberOfChannels - 1)), mono = new Float32Array(audio.length);
        // 极端反相录音改取一个声道，避免单声道混合后整段抵消。
        let mixed = 0, energy = 0;
        for (let i = 0; i < mono.length; i += 128) { mixed += (left[i]! + right[i]!) ** 2; energy += left[i]! ** 2 + right[i]! ** 2; }
        for (let i = 0; i < mono.length; i++) mono[i] = mixed < energy * 0.01 ? left[i]! : (left[i]! + right[i]!) / 2;
        const url = new URL(frame.src);
        frame.contentWindow?.postMessage({ type: 'DW_BEATS', nonce, audio: mono }, `${url.protocol}//${url.host}`, [channel.port2, mono.buffer]);
      } catch { fail(new Error('Beat engine unavailable')); }
    };
    signal.addEventListener('abort', abort, { once: true });
    document.documentElement.append(frame);
  });
}
