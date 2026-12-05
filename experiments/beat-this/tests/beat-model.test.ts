import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { beatChunks, peakTimes, rhythmFromLogits, validRhythm } from '../beat-model';
import { logMelChunk } from '../beat-spectrogram';

it('浏览器 log-mel 与官方 torchaudio 预处理的数值参考一致', () => {
  const reference = JSON.parse(readFileSync('experiments/beat-this/tests/logmel-reference.json', 'utf8'));
  const bank = new Float32Array(Uint8Array.from(readFileSync('experiments/beat-this/assets/mel-filterbank.bin')).buffer);
  const output = logMelChunk(Float32Array.from(reference.samples), bank, 0, reference.frames);
  expect(output.length).toBe(reference.values.length);
  expect(Math.max(...output.map((n, i) => Math.abs(n - reference.values[i])))).toBeLessThan(0.0002);
  const padded = logMelChunk(Float32Array.from(reference.samples), bank, -6, reference.frames + 12);
  expect(padded.slice(0, 6 * 128).every(n => n === 0)).toBe(true);
  expect(padded.slice(6 * 128, (6 + reference.frames) * 128)).toEqual(output);
});

it('只保留正 logit 的局部极大值，平台取均值，下拍对齐最近拍点', () => {
  const beat = new Float32Array(100).fill(-5), downbeat = beat.slice();
  beat[10] = 2; beat[11] = 2; beat[12] = 1; beat[35] = 3; beat[60] = -0.1;
  downbeat[13] = 3; downbeat[37] = 4;
  expect([...peakTimes(beat, 2)]).toEqual([expect.closeTo(0.21, 5), expect.closeTo(0.7, 5)]);
  const result = rhythmFromLogits(beat, downbeat, 2);
  expect(result.downbeats).toEqual(result.beats); expect(validRhythm(result, 2)).toBe(true);
  expect(peakTimes(new Float32Array(100), 2)).toHaveLength(0);
  expect(validRhythm({ ...result, beats: new Float32Array([NaN]) }, 2)).toBe(false);
  expect(validRhythm({ ...result, beats: new Float32Array([1, 0.5]) }, 2)).toBe(false);
});

it.each([1, 40, 1488, 1489, 1500, 3001, 60000])('分块覆盖 %s 帧，两端各舍弃 6 帧后没有空洞', frames => {
  const covered = new Uint8Array(frames);
  for (const { start, length } of beatChunks(frames)) {
    expect(length).toBeLessThanOrEqual(1500);
    for (let i = 6; i < length - 6; i++) if (start + i >= 0 && start + i < frames) covered[start + i] = 1;
  }
  expect(covered.every(n => n === 1)).toBe(true);
});

it('随包模型与已核验的 small0 ONNX 转换文件一致', () => {
  const bytes = readFileSync('experiments/beat-this/assets/small0.onnx');
  expect(bytes.length).toBe(10555642);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('53fda6e96afae7f44d898fa5f020272eda967a92839306bf7a3d0898fb8a0d9a');
});
