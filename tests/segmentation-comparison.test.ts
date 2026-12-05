import { describe, expect, it } from 'vitest';
import { structuralBoundaries as baseline } from '../scripts/reference/structural-boundaries-v6';
import { segmentationCases, boundaryMetrics, phraseAttackAudio } from '../scripts/reference/segmentation-cases';
import { structuralBoundaries } from '../../drill-wise/src/core/structural-boundaries';
import { noveltySalience } from '../../drill-wise/src/core/novelty-salience';
import { extractBoundaryFeatures } from '../../drill-wise/src/core/boundary-features';
import { decodedPeaks } from '../../drill-wise/src/core/full-waveform';
import { refineBoundaries } from '../../drill-wise/src/core/refine-boundaries';

describe('传统切分与冻结 v6 的机制对照', () => {
  it.each(segmentationCases())('$name：无多余切点、边界误差在 50ms 内', fixture => {
    const cuts = structuralBoundaries(0, fixture.duration, fixture.peaks, 8, fixture.features);
    const metrics = boundaryMetrics(cuts, fixture.expected, 0.051);
    expect(metrics, `cuts=${cuts}`).toMatchObject({ f1: 1, extra: 0, missed: 0 });
    cuts.slice(1).forEach((cut, i) => {
      expect(cut - cuts[i]!).toBeGreaterThanOrEqual(3 - 1e-6);
      expect(cut - cuts[i]!).toBeLessThanOrEqual(14 + 1e-6);
    });
    expect(cuts[0]).toBe(0); expect(cuts.at(-1)).toBe(24);
  });

  it('局部阈值减少高背景过切，独立结构峰仍保留', () => {
    for (const [index, fixture] of segmentationCases().slice(0, 2).entries()) {
      const old = baseline(0, 24, fixture.peaks, 8, fixture.features);
      const thresholdOnly = baseline(0, 24, fixture.peaks, 8, { ...fixture.features, novelty: noveltySalience(fixture.features) });
      const nextMetrics = boundaryMetrics(thresholdOnly, fixture.expected), oldMetrics = boundaryMetrics(old, fixture.expected);
      if (index === 0) expect(nextMetrics.extra).toBeLessThan(oldMetrics.extra);
      else expect(nextMetrics).toEqual(oldMetrics);
    }
  });

  it('宽峰定位不退化，非网格起音比旧算法更准', () => {
    for (const [index, fixture] of segmentationCases().slice(3, 5).entries()) {
      const old = baseline(0, 24, fixture.peaks, 8, fixture.features), next = structuralBoundaries(0, 24, fixture.peaks, 8, fixture.features);
      const error = boundaryMetrics(next, fixture.expected).meanError!, oldError = boundaryMetrics(old, fixture.expected).meanError!;
      if (index === 0) expect(error).toBeLessThanOrEqual(oldError);
      else expect(error).toBeLessThan(oldError);
    }
  });

  it('平坦持续音无新证据时不移动已有切点', () => {
    const fixture = segmentationCases().at(-1)!;
    expect(structuralBoundaries(0, 24, fixture.peaks, 8, fixture.features)).toEqual(baseline(0, 24, fixture.peaks, 8, fixture.features));
  });
});

it('平坦背景不产生结构奖励，不同背景音量上的独立峰保留绝对强度', () => {
  const base = segmentationCases()[0]!.features;
  for (const level of [0, 0.1, 0.6, 1]) expect(noveltySalience({ ...base, novelty: new Float32Array(240).fill(level) }).every(value => value === 0)).toBe(true);
  const salience = noveltySalience(segmentationCases()[2]!.features);
  expect(salience[68]).toBeGreaterThan(0.25); expect(salience[68]).toBeLessThan(0.4);
  const plateau = new Float32Array(240); plateau.fill(1, 75, 86);
  const centered = noveltySalience({ ...base, novelty: plateau });
  expect(centered.indexOf(Math.max(...centered))).toBe(80);
  const weak = new Float32Array(240); weak[80] = 0.05;
  expect(noveltySalience({ ...base, novelty: weak })[80]).toBeLessThan(0.05);
});

it('不同目标句长和非整数总时长下，精修始终保持覆盖和长度约束', () => {
  let seed = 7;
  const random = () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 2 ** 32; };
  for (const duration of [6.05, 19.85, 60.35]) for (const target of [6, 8, 12]) {
    const count = Math.ceil(duration / 0.1);
    const features = { version: 1 as const, hopSeconds: 0.1, novelty: Float32Array.from({ length: count }, () => random()), onsets: new Float32Array(count) };
    const peaks = Float32Array.from({ length: Math.ceil(duration / 0.05) }, () => 0.05 + random() * 0.5);
    const cuts = structuralBoundaries(0, duration, peaks, target, features);
    expect(cuts[0]).toBe(0); expect(cuts.at(-1)).toBe(duration);
    cuts.slice(1).forEach((cut, i) => { expect(cut - cuts[i]!).toBeGreaterThanOrEqual(3 - 1e-6); expect(cut - cuts[i]!).toBeLessThanOrEqual(target * 1.75 + 1e-6); });
  }
});

it('精修不跨未知空洞，不突破最短、最长句长，不改端点或切点数量', () => {
  const fixture = segmentationCases()[0]!, peaks = new Float32Array(480).fill(0.4);
  peaks[159] = NaN; peaks.fill(0.02, 160, 163);
  const cuts = [0, 8, 16, 24];
  const refined = refineBoundaries(cuts, peaks, fixture.features, new Float32Array(240), 14);
  expect(refined[1]).toBe(8); expect(refined.length).toBe(cuts.length); expect(refined[0]).toBe(0); expect(refined.at(-1)).toBe(24);
  peaks.fill(0.4); peaks.fill(0.02, 57, 59); peaks.fill(0.02, 340, 342);
  const constrained = refineBoundaries([0, 3, 16.95, 24], peaks, fixture.features, new Float32Array(240), 14);
  expect(constrained[1]).toBeGreaterThanOrEqual(3);
  constrained.slice(1).forEach((cut, i) => { expect(cut - constrained[i]!).toBeGreaterThanOrEqual(3 - 1e-6); expect(cut - constrained[i]!).toBeLessThanOrEqual(14 + 1e-6); });
});

it('匹配不能让重复预测重复命中，也不靠整曲首尾提高 F1', () => {
  expect(boundaryMetrics([0, 6, 6.1, 14, 24], [6, 14])).toMatchObject({ matched: 2, extra: 1, missed: 0 });
  expect(boundaryMetrics([0, 24], [6, 14])).toMatchObject({ matched: 0, missed: 2, f1: 0 });
});

it('完整 PCM→特征→切分在短停顿后的非网格起音处精修，定位不劣于 v6', async () => {
  const { audio, expected } = phraseAttackAudio(), signal = new AbortController().signal;
  const features = await extractBoundaryFeatures(audio, signal), peaks = await decodedPeaks(audio, signal);
  const old = baseline(0, 24, peaks, 8, features), next = structuralBoundaries(0, 24, peaks, 8, features);
  expect(boundaryMetrics(old, expected).matched).toBe(2);
  expect(boundaryMetrics(next, expected, 0.076), `cuts=${next}`).toMatchObject({ matched: 2, extra: 0, missed: 0 });
  expect(boundaryMetrics(next, expected).meanError).toBeLessThanOrEqual(boundaryMetrics(old, expected).meanError!);
});
