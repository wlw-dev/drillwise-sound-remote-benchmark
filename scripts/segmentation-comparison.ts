import { mkdir, writeFile } from 'node:fs/promises';
import { structuralBoundaries as baseline } from './reference/structural-boundaries-v6';
import { segmentationCases, boundaryMetrics, phraseAttackAudio } from './reference/segmentation-cases';
import { structuralBoundaries } from '../../drill-wise/src/core/structural-boundaries';
import { noveltySalience } from '../../drill-wise/src/core/novelty-salience';
import { extractBoundaryFeatures } from '../../drill-wise/src/core/boundary-features';
import { decodedPeaks } from '../../drill-wise/src/core/full-waveform';

export async function compareSegmentation() {
  const pcm = phraseAttackAudio(), signal = new AbortController().signal;
  const features = await extractBoundaryFeatures(pcm.audio, signal), peaks = await decodedPeaks(pcm.audio, signal);
  const cases = [...segmentationCases(), { ...pcm, features, peaks }].map(fixture => {
    const variants = {
      v6: () => baseline(0, fixture.duration, fixture.peaks, 8, fixture.features),
      adaptiveOnly: () => baseline(0, fixture.duration, fixture.peaks, 8, { ...fixture.features, novelty: noveltySalience(fixture.features) }),
      adaptiveAndRefinement: () => structuralBoundaries(0, fixture.duration, fixture.peaks, 8, fixture.features),
    };
    return { name: fixture.name, expected: fixture.expected, variants: Object.fromEntries(Object.entries(variants).map(([name, run]) => {
      const cuts = run();
      return [name, { cuts, metrics50ms: boundaryMetrics(cuts, fixture.expected, 0.051), metrics300ms: boundaryMetrics(cuts, fixture.expected, 0.3) }];
    })) };
  });
  const report = { environment: `${process.version} ${process.platform}/${process.arch}`, note: '控制特征与能量曲线、合成PCM，检验局部机制；不是人工真实乐句准确率。v6 为冻结实现。首尾不计分，一对一匹配。', cases };
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/segmentation-comparison.json', JSON.stringify(report, null, 2) + '\n');
  console.table(cases.flatMap(fixture => Object.entries(fixture.variants).map(([variant, value]) => ({ case: fixture.name, variant, cuts: value.cuts.join(', '), f1_50ms: value.metrics50ms.f1, meanErrorMs: value.metrics300ms.meanError === null ? null : Math.round(value.metrics300ms.meanError * 1000) }))));
}
