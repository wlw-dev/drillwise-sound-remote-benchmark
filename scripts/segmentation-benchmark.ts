import { writeFile, mkdir } from 'node:fs/promises';
import { extractBoundaryFeatures } from '../../drill-wise/src/core/boundary-features';
import { decodedPeaks } from '../../drill-wise/src/core/full-waveform';
import { balancedPhrases } from '../../drill-wise/src/core/phrases';
import { estimateBeatSupport } from '../../drill-wise/src/core/beat-support';
import { structuralBoundaries as baseline } from './reference/structural-boundaries-v6';
import { structuralBoundaries } from '../../drill-wise/src/core/structural-boundaries';

export async function benchmark() {
  const duration = 1200, sampleRate = 22050, samples = new Float32Array(duration * sampleRate);
  for (let i = 0; i < samples.length; i++) {
    const time = i / sampleRate, frequency = Math.floor(time / 8) % 2 ? 369.99 : 261.63;
    samples[i] = 0.2 * Math.sin(2 * Math.PI * time * frequency) + 0.12 * Math.sin(2 * Math.PI * time * frequency * 1.5) + 0.1 * Math.sin(2 * Math.PI * time * 65.4);
  }
  const audio = { sampleRate, length: samples.length, numberOfChannels: 2, getChannelData: () => samples };
  const signal = new AbortController().signal, start = performance.now();
  const peaks = await decodedPeaks(audio, signal), rmsDone = performance.now();
  const features = await extractBoundaryFeatures(audio, signal), featuresDone = performance.now();
  const phrases = balancedPhrases(peaks, 0.05, 0.8, true, 8, features), done = performance.now();
  // 原来的持续音夹具没有稳定起音；另测有节奏、局部变速的最常用路径。
  const rhythmicOnsets = new Float32Array(duration * 10);
  for (let time = 0.2; time < duration - 0.1; time += time < duration / 2 ? 0.5 : 2 / 3) rhythmicOnsets[Math.round(time * 10)] = 1;
  const rhythmStart = performance.now(), beats = estimateBeatSupport(rhythmicOnsets, 0.1), rhythmDone = performance.now();
  const eventCount = rhythmicOnsets.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0);
  const previousTimes: number[] = [], currentTimes: number[] = [];
  // 每次用新特征对象，计入冷启动的节拍 / 显著性计算；交替顺序减小 JIT 偏差。
  for (let run = 0; run < 9; run++) {
    const variants = run % 2 ? [[baseline, previousTimes], [structuralBoundaries, currentTimes]] as const : [[structuralBoundaries, currentTimes], [baseline, previousTimes]] as const;
    for (const [segment, timings] of variants) {
      const fresh = { ...features }, begin = performance.now(); segment(0, duration, peaks, 8, fresh);
      if (run) timings.push(performance.now() - begin);
    }
  }
  const median = (values: number[]) => { values.sort((a, b) => a - b); return Math.round((values[3]! + values[4]!) / 2 * 100) / 100; };
  const report = {
    environment: `${process.version} ${process.platform}/${process.arch}`, input: '合成立体声持续混音（左右相同），交替音高 + 持续低音；不含模型下载或音频解码',
    audioSeconds: duration, sampleRate, channels: 2,
    timingsMs: { rms: Math.round(rmsDone - start), features: Math.round(featuresDone - rmsDone), segmentation: Math.round(done - featuresDone), total: Math.round(done - start) },
    phraseCount: phrases.length,
    minPhraseSeconds: Math.min(...phrases.map(p => p.endTime - p.startTime)), maxPhraseSeconds: Math.max(...phrases.map(p => p.endTime - p.startTime)),
    storedFeatureBytes: features.novelty.byteLength + features.onsets.byteLength,
    rhythmicProbe: { audioSeconds: duration, trackingMs: Math.round(rhythmDone - rhythmStart), supportedFraction: beats.reduce((sum, value, i) => sum + (value >= 0.8 && rhythmicOnsets[i]! > 0 ? 1 : 0), 0) / eventCount },
    boundaryComparisonMs: { inputSeconds: duration, runs: 8, statistic: '中位数，冷特征对象，不含 RMS / FFT', v6: median(previousTimes), adaptiveAndRefinement: median(currentTimes) },
    note: 'Node 合成数据基准，不能替代真实浏览器耗时和人工乐句标注质量评测。',
  };
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/traditional-segmentation-benchmark.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
