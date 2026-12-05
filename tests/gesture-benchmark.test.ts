import { expect, it } from 'vitest';
// @ts-expect-error The CLI and Vite server share these native Node modules.
import { profileSets, regressionProblems } from '../scripts/gesture-benchmark/score.mjs';
// @ts-expect-error The fixture format is shared with the browser recorder.
import { validateMetadata, decodeRecording, RATE, FFT, HOP } from '../scripts/gesture-benchmark/format.mjs';

it('三动作组合覆盖每一对声音，且改变录制文件顺序不会改变已排序标签的组合', () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F'];
  const groups = profileSets(names) as string[][];
  expect(groups.every(group => new Set(group).size === 3)).toBe(true);
  for (const [i, a] of names.entries()) for (const b of names.slice(i + 1)) {
    expect(groups.some(group => group.includes(a) && group.includes(b))).toBe(true);
  }
  expect(profileSets(['A', 'B'])).toEqual([]);
});

it('相同素材上允许改善，但丢失命中或出现新误触会阻止回归通过', () => {
  const baseline = { version: 1, dataset: 'fixed', cases: [
    { key: 'knock', result: 'correct' }, { key: 'music', result: 'rejected' }, { key: 'chord', result: 'missed' },
  ] };
  const better = { ...baseline, cases: baseline.cases.map(x => x.key === 'chord' ? { ...x, result: 'correct' } : x) };
  expect(regressionProblems(baseline, better)).toEqual([]);
  const worse = { ...baseline, cases: [{ key: 'knock', result: 'missed' }, { key: 'music', result: 'false' }] };
  expect(regressionProblems(baseline, worse)).toHaveLength(3);
  expect(regressionProblems(baseline, { ...better, dataset: 'changed' })).toHaveLength(1);
});

it('验证同步双声道录音，拒绝缺失参考帧和无效录音时长', () => {
  const frames = 105, sampleCount = FFT + (frames - 1) * HOP;
  const bytes = Buffer.alloc(44 + sampleCount * 8);
  for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) bytes.write(label, offset);
  for (const [offset, number] of [[4, bytes.length - 8], [16, 16], [24, RATE], [40, bytes.length - 44]] as const) bytes.writeUInt32LE(number, offset);
  for (const [offset, number] of [[20, 3], [22, 2], [34, 32]] as const) bytes.writeUInt16LE(number, offset);
  expect(decodeRecording(bytes)).toHaveLength(sampleCount * 2);
  expect(() => decodeRecording(bytes.subarray(0, -8))).toThrow();
  const detail = { name: '拍两次手', role: 'probe', mode: 'speaker', track: 'jazz/a.mp3', offset: 3, volume: 0.25, seed: 41,
    from: 1, until: 2, cadence: Array(frames).fill(true) };
  expect(validateMetadata(detail, sampleCount / RATE)).toMatchObject({ name: '拍两次手', track: 'jazz/a.mp3' });
  expect(() => validateMetadata({ ...detail, cadence: [] }, sampleCount / RATE)).toThrow();
  expect(() => validateMetadata({ ...detail, until: 3 }, sampleCount / RATE)).toThrow();
});
