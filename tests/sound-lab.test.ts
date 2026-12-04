import { describe, expect, it } from 'vitest';
import { mix } from '../scripts/sound-lab/mix';
import { cases, tally, type Trial } from '../scripts/sound-lab/protocol';

describe('声音实验比较', () => {
  it('同种子得到同一音频，信噪比按发声段计算，底噪也进入前导安静段', () => {
    const pcm = new Float32Array(10000);
    for (let i = 3000; i < 6000; i++) pcm[i] = 0.12 * Math.sin(i / 20);
    const cue = { start: 3000, end: 6000 };
    for (const noise of ['white', 'pink', 'practice']) {
      const mixed = mix(pcm, cue, noise + '-10', 42);
      expect(mixed).toEqual(mix(pcm, cue, noise + '-10', 42));
      expect(mixed.subarray(0, 3000).some((x) => x !== 0)).toBe(true);
      let signal = 0,
        error = 0;
      for (let i = 3000; i < 6000; i++) {
        signal += pcm[i]! ** 2;
        error += (mixed[i]! - pcm[i]!) ** 2;
      }
      expect(10 * Math.log10(signal / error)).toBeCloseTo(10, 4);
    }
    expect(pcm[0]).toBe(0);
    expect(mix(pcm, cue, 'clean')).toBe(pcm);
  });
  it('模板复现、独立正负例、切分失败和计算失败有各自的分母', () => {
    const trials = cases('ref', 'probe', {
      ref: 'test-positive',
      probe: 'test-positive',
      negative: 'test-negative',
      train: 'cal-positive',
    });
    expect(new Set(trials.map((t) => t.probe))).toEqual(new Set(['ref', 'probe', 'negative']));
    const row = (probe: string, mark: Trial['mark'], outcome: Trial['result']['outcome']): Trial => ({
      probe,
      mark,
      condition: 'clean',
      algorithm: 'baseline',
      result: { algorithm: 'baseline', outcome, reason: '', ms: 0, source: '' },
    });
    const rows = [
      row('ref', 'test-positive', 'match'),
      row('probe', 'test-positive', 'segment'),
      row('neg', 'test-negative', 'match'),
      row('failed', 'test-positive', 'error'),
      row('unknown', '', 'match'),
    ];
    const duplicate = {
      ...rows[1]!,
      probe: 'copy.wav',
      result: { ...rows[1]!.result, recordingHash: 'probe' },
    };
    rows.push(duplicate);
    expect(tally(rows, 'ref', 'baseline')).toEqual({
      self: [1, 1],
      correct: [0, 1],
      missed: [1, 1],
      falseTriggers: [1, 1],
      errors: [1, 6],
    });
  });
});
