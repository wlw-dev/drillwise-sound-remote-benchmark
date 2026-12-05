import type { BoundaryFeatures } from '../../../drill-wise/src/core/boundary-features';

export interface SegmentationCase { name: string; duration: number; expected: number[]; peaks: Float32Array; features: BoundaryFeatures }

// 控制信号只检验指定机制，不代表真实曲目的音乐学乐句标注。
export function segmentationCases(): SegmentationCase[] {
  const make = (name: string, expected: number[], novelty: (time: number) => number, energy: (time: number) => number = () => 0.4): SegmentationCase => ({
    name, duration: 24, expected,
    peaks: Float32Array.from({ length: 480 }, (_, i) => energy(i * 0.05)),
    features: { version: 1, hopSeconds: 0.1, novelty: Float32Array.from({ length: 240 }, (_, i) => novelty(i * 0.1)), onsets: new Float32Array(240) },
  });
  return [
    make('高背景上的轻微波动', [8, 16], t => 0.7 + 0.015 * Math.sin(t * 13)),
    make('高背景中独立结构峰', [6.4, 15.1], t => Math.min(1, 0.55 + 0.01 * Math.sin(t * 17) + 0.45 * Math.exp(-1 * ((t - 6.4) / 0.2) ** 2) + 0.45 * Math.exp(-1 * ((t - 15.1) / 0.2) ** 2))),
    make('安静背景的较弱结构峰', [6.8, 14.3], t => 0.03 + 0.3 * Math.exp(-1 * ((t - 6.8) / 0.2) ** 2) + 0.3 * Math.exp(-1 * ((t - 14.3) / 0.2) ** 2)),
    make('宽结构峰的中心', [7.7, 16.3], t => 0.05 + 0.9 * Math.exp(-1 * ((t - 7.7) / 0.7) ** 2) + 0.9 * Math.exp(-1 * ((t - 16.3) / 0.7) ** 2)),
    make('短停顿后起音偏离100ms网格', [6.25, 14.35], t => Math.exp(-1 * ((t - 6.1) / 0.1) ** 2) + Math.exp(-1 * ((t - 14.2) / 0.1) ** 2), t => (t >= 6.05 - 1e-6 && t < 6.25 - 1e-6) || (t >= 14.15 - 1e-6 && t < 14.35 - 1e-6) ? 0.02 : 0.4),
    make('均匀持续音', [8, 16], () => 0),
  ];
}

export function phraseAttackAudio() {
  const sampleRate = 22050, samples = new Float32Array(24 * sampleRate), expected = [6.25, 14.35];
  for (let i = 0; i < samples.length; i++) {
    const time = i / sampleRate, section = expected.filter(t => time >= t).length;
    const frequency = section % 2 ? 369.99 : 261.63;
    const gain = expected.some(t => time >= t - 0.2 && time < t) ? 0.005 : 0.2;
    samples[i] = gain * (Math.sin(2 * Math.PI * time * frequency) + 0.5 * Math.sin(2 * Math.PI * time * frequency * 1.5));
  }
  return { name: '合成PCM：短停顿后和声起音', duration: 24, expected, audio: { sampleRate, length: samples.length, numberOfChannels: 1, getChannelData: () => samples } };
}

// 顺序 DP：一对一匹配，先最大匹配数，再最小化绝对定位误差；首尾不计分。
export function boundaryMetrics(cuts: number[], expected: number[], tolerance = 0.3) {
  const predicted = cuts.slice(1, -1), counts = new Int32Array(expected.length + 1), errors = new Float64Array(expected.length + 1);
  for (const time of predicted) {
    let diagonalCount = 0, diagonalError = 0;
    for (let j = 1; j <= expected.length; j++) {
      const oldCount = counts[j]!, oldError = errors[j]!;
      let count = oldCount, error = oldError;
      const improve = (candidateCount: number, candidateError: number) => { if (candidateCount > count || (candidateCount === count && candidateError < error)) { count = candidateCount; error = candidateError; } };
      improve(counts[j - 1]!, errors[j - 1]!);
      const distance = Math.abs(time - expected[j - 1]!);
      if (distance <= tolerance + 1e-7) improve(diagonalCount + 1, diagonalError + distance);
      counts[j] = count; errors[j] = error; diagonalCount = oldCount; diagonalError = oldError;
    }
  }
  const matched = counts[expected.length]!, precision = predicted.length ? matched / predicted.length : expected.length ? 0 : 1, recall = expected.length ? matched / expected.length : predicted.length ? 0 : 1;
  return { matched, extra: predicted.length - matched, missed: expected.length - matched, precision, recall, f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0, meanError: matched ? errors[expected.length]! / matched : null };
}
