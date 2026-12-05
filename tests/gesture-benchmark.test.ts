import { expect, it } from 'vitest';
// @ts-expect-error The CLI and Vite server share these native Node modules.
import { profileSets, regressionProblems } from '../scripts/gesture-benchmark/score.mjs';
// @ts-expect-error The fixture format is shared with the browser recorder.
import { commandName, validateMetadata, matchesControl, decodeRecording, RATE, FFT, HOP } from '../scripts/gesture-benchmark/format.mjs';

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

it('同段音乐配对仅用于外放验证，且必须复用纯音乐对照的播放设置', () => {
  const frameCount = 105;
  const seconds = (FFT + (frameCount - 1) * HOP) / RATE;
  const detail = { name: '拍两次手', role: 'probe', mode: 'speaker', track: 'jazz/a.mp3', offset: 3,
    volume: 0.25, seed: 41, from: 1, until: 2, cadence: Array(frameCount).fill(true) };
  const controlId = '11111111-1111-4111-8111-111111111111';
  const probe = validateMetadata({ ...detail, controlId }, seconds);
  const control = validateMetadata({ ...detail, role: 'control' }, seconds);
  expect(probe.controlId).toBe(controlId);
  expect(matchesControl(probe, control)).toBe(true);
  expect(matchesControl(probe, undefined)).toBe(false);
  expect(matchesControl(probe, { ...control, offset: 3.1 })).toBe(false);
  expect(() => validateMetadata({ ...detail, controlId, role: 'reject' }, seconds)).toThrow('配对验证信息无效');
  expect(() => validateMetadata({ ...detail, controlId: '../other' }, seconds)).toThrow('配对验证信息无效');
});

it('用去掉末尾编号的行为名将独立录音归为同一控制音', () => {
  expect(['拍两次手1', '拍两次手2', '拍两次手１０', '响指1', '响指 2'].map(commandName))
    .toEqual(['拍两次手', '拍两次手', '拍两次手', '响指', '响指']);
  expect(commandName('钢琴A4和弦1')).toBe('钢琴A4和弦');
  expect(commandName('咳嗽')).toBe('咳嗽');
});

it('连续外放录音保留纯音乐和三个有参考轨的动作时间窗', () => {
  const frames = 1250;
  const seconds = (FFT + (frames - 1) * HOP) / RATE;
  const take = { name: '连续外放', role: 'session', mode: 'speaker', track: 'rock/test.wav', offset: 1,
    volume: 0.25, seed: 23, from: 1.5, until: 27, cadence: Array(frames).fill(true), windows: [
      { name: null, from: 1.5, until: 12 },
      { name: '拍两次手3', from: 13, until: 17 },
      { name: '叩两下桌子', from: 18, until: 22 },
      { name: '响指', from: 23, until: 27 },
    ] };
  expect(validateMetadata(take, seconds).windows.map((window: { name: string | null }) => window.name))
    .toEqual([null, '拍两次手', '叩两下桌子', '响指']);
  expect(validateMetadata({ ...take, capture: { requestedEchoCancellation: false, echoCancellation: true } }, seconds).capture)
    .toEqual({ requestedEchoCancellation: false, echoCancellation: true });
  expect(validateMetadata({ ...take, capture: { requestedEchoCancellation: false } }, seconds).capture)
    .toEqual({ requestedEchoCancellation: false });
  const [control, clap, knock, snap] = take.windows;
  expect(() => validateMetadata({ ...take, windows: [control, clap, { ...knock, from: 16 }, snap] }, seconds)).toThrow();
  expect(() => validateMetadata({ ...take, windows: [control, clap, knock, { ...snap, name: '拍两次手4' }] }, seconds)).toThrow();
  take.cadence[Math.ceil(14 * RATE / HOP)] = false;
  expect(() => validateMetadata(take, seconds)).toThrow('连续外放时间窗缺少参考轨');
});
