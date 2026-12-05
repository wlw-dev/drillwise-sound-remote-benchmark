import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../../../../drill-wise/node_modules/wxt/dist/browser.mjs', () => ({ browser: { runtime: { getURL: () => 'chrome-extension://test/beat-analysis.html' } } }));
import { analyzeBeats } from '../beat-analyzer';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
function bridge() {
  const close = vi.fn(), remove = vi.fn(), postMessage = vi.fn();
  const port = { onmessage: undefined as undefined | ((event: { data: unknown }) => void), postMessage: vi.fn(), close };
  const frame = { hidden: false, src: '', onload: () => {}, setAttribute: vi.fn(), remove, contentWindow: { postMessage } };
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {}; });
  vi.stubGlobal('document', { createElement: () => frame, documentElement: { append: () => frame.onload() } });
  const samples = new Float32Array(22050).fill(0.2);
  const audio = { length: samples.length, sampleRate: 22050, numberOfChannels: 2, getChannelData: (channel: number) => channel ? samples.map(n => -n) : samples };
  const rhythm = { version: 1 as const, model: 'beat-this-small0' as const, beats: new Float32Array([0.2, 0.7]), downbeats: new Float32Array([0.2]) };
  return { audio, rhythm, port, close, remove, postMessage, send: (data: unknown) => port.onmessage?.({ data }) };
}

it('传输单声道但不消掉反相录音；成功接收节拍后释放资源', async () => {
  const f = bridge(), pending = analyzeBeats(f.audio, new AbortController().signal);
  expect(f.postMessage.mock.calls[0]![0].audio[0]).toBeCloseTo(0.2);
  f.send({ type: 'result', rhythm: f.rhythm });
  await expect(pending).resolves.toEqual(f.rhythm);
  expect(f.close).toHaveBeenCalledOnce(); expect(f.remove).toHaveBeenCalledOnce();
});

it('坏结果被拒绝，不能冒充模型分析成功', async () => {
  const f = bridge(), pending = analyzeBeats(f.audio, new AbortController().signal);
  f.send({ type: 'result', rhythm: { ...f.rhythm, beats: new Float32Array([NaN]) } });
  await expect(pending).rejects.toThrow('Invalid beat result'); expect(f.remove).toHaveBeenCalledOnce();
});

it('取消后不再接收迟到的结果或进度', async () => {
  const f = bridge(), abort = new AbortController(), progress = vi.fn();
  const pending = analyzeBeats(f.audio, abort.signal, progress);
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  f.send({ type: 'progress', fraction: 1 }); f.send({ type: 'result', rhythm: f.rhythm });
  expect(progress).not.toHaveBeenCalled(); expect(f.close).toHaveBeenCalledOnce(); expect(f.remove).toHaveBeenCalledOnce();
});

it('启动超时会自动释放 iframe，留给调用方继续无模型切分', async () => {
  vi.useFakeTimers(); const f = bridge();
  const assertion = expect(analyzeBeats(f.audio, new AbortController().signal)).rejects.toThrow('unavailable');
  await vi.advanceTimersByTimeAsync(10001); await assertion; expect(f.remove).toHaveBeenCalledOnce();
});
