// 冻结的 v6 切点评分，仅供对照测试和基准；不要随默认算法一起修改。
import type { BoundaryFeatures } from '../../../drill-wise/src/core/boundary-features';
import { beatSupport } from '../../../drill-wise/src/core/beat-support';

// 有界动态规划：比较整段候选方案，而不是在每个目标点贪心切一刀。
// 最大回看由最长乐句约束，复杂度 O(帧数 × 回看窗口)，不依赖总曲长平方。
export function structuralBoundaries(start: number, end: number, peaks: Float32Array, target: number, features: BoundaryFeatures): number[] {
  const minimum = 3, maximum = target * 1.75, hop = features.hopSeconds;
  if (end - start < minimum * 2) return [start, end];
  const beats = beatSupport(features);
  const times = [start];
  for (let i = Math.floor(start / hop) + 1; i * hop < end - 0.001; i++) times.push(Math.round(i * hop * 1000) / 1000);
  times.push(end);
  const costs = new Float64Array(times.length).fill(Infinity), previous = new Int32Array(times.length).fill(-1);
  costs[0] = 0;
  for (let i = 1; i < times.length; i++) {
    const time = times[i]!, index = Math.round(time / hop), bin = Math.round(time / 0.05);
    let local = 0, samples = 0, center = 0;
    for (let k = Math.max(0, bin - 16); k <= Math.min(peaks.length - 1, bin + 16); k++) if (Number.isFinite(peaks[k])) { local += peaks[k]!; samples++; }
    for (let k = -1; k <= 1; k++) center += Number.isFinite(peaks[bin + k]) ? peaks[bin + k]! : 0;
    const valley = local > 0 ? Math.max(0, 1 - center / 3 / (local / samples)) : 0;
    const novelty = features.novelty[index], onset = features.onsets[index];
    // 节拍只作软提示，结构变化仍占主导；没有可靠节律时此项为零。
    const reward = i === times.length - 1 ? 0 : 0.95 * (Number.isFinite(novelty) ? novelty! : 0) + 0.22 * valley + 0.05 * (Number.isFinite(onset) ? onset! : 0) + 0.18 * (beats[index] ?? 0);
    for (let j = i - 1; j >= 0; j--) {
      const length = time - times[j]!;
      if (length > maximum + 0.001) break;
      if (length < minimum - 0.001 || !Number.isFinite(costs[j])) continue;
      const cost = costs[j]! + 0.22 + 1.1 * ((length - target) / target) ** 2 - reward;
      if (cost < costs[i]!) { costs[i] = cost; previous[i] = j; }
    }
  }
  if (previous[times.length - 1] === -1) return [start, end];
  const boundaries: number[] = [];
  for (let index = times.length - 1; index >= 0; index = previous[index]!) { boundaries.push(times[index]!); if (index === 0) break; }
  return boundaries.reverse();
}
