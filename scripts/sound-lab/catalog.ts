import defaults from './defaults.json' with { type: 'json' };

export const algorithms = {
  baseline: 'Drillwise built-in matcher',
  mfcc: 'Essentia.js MFCC + DTW',
  scattering: 'Kymatio + DTW',
  find: 'find-audio subsequence matching',
  aubio: 'aubio onset comparison',
  soft: 'dDTW · fixed weights',
  learned: 'dDTW · learned weights',
  olaf: 'Olaf fingerprinting',
  panako: 'Panako fingerprinting',
} as const;
export type Algorithm = keyof typeof algorithms;
export const seed = 20261204;
export const conditions: Record<string, string> = Object.fromEntries([
  ['clean', 'Clean'],
  ...['white', 'pink', 'practice'].flatMap((kind, i) =>
    [20, 10, 0].map(
      (db) => [kind + '-' + db, ['White noise', 'Pink noise', 'Practice backing'][i] + ' ' + db + ' dB'] as [string, string],
    ),
  ),
  ['echo', '75 ms speaker echo'],
]);
export type Mark = 'test-positive' | 'test-negative' | 'cal-positive' | 'cal-negative' | '';
export interface Result {
  templateHash?: string;
  recordingHash?: string;
  inputHash?: string;
  algorithm: Algorithm;
  outcome: 'match' | 'miss' | 'diagnostic' | 'segment' | 'error';
  score?: number;
  threshold?: number;
  source: string;
  reason: string;
  ms: number;
  cached?: boolean;
  range?: number[];
  onsets?: number[];
  baselineOnsets?: number[];
  duration?: number;
}

export const versions = {
  baseline: '8a75292',
  mfcc: 'Essentia.js 0.1.3',
  scattering: 'Kymatio 0.3.0',
  soft: 'dDTW 0.1.2',
  learned: 'dDTW 0.1.2',
  aubio: 'aubio 0.4.9',
  find: 'find-audio bidirectional subsequence DTW / experimental v1',
  olaf: 'Olaf f6f7cbe',
  panako: 'Panako 2.1 · PANAKO',
};
export const parameters = {
  sampling: '22,050 Hz mono Float32; mix whole WAV before SoundCapture',
  noise: {
    snrDb: [20, 10, 0],
    echoDelayMs: 75,
    echoSnrDb: 10,
    direct: 0.65,
    reflection: 0.11,
    reflectionSamples: 94,
  },
  baseline: 'soundDistance; legacy three-action profile uses plugin calibration and matchCommand',
  mfcc: '25 ms Hann / 10 ms hop, 1024 FFT, 40 mel, 50–4000 Hz, C1–12, 25% DTW band',
  scattering: '8 kHz, J8 Q12, orders 1 and 2, stride 128, log floor 1e-6, 25% DTW band',
  find: 'dual-window spectrum (Gaussian 2 ms and derivative); FFT 512 / hop 40; 1–9 kHz; bidirectional unanchored DTW, raw accumulated L2, ±7% duration',
  aubio: 'aubioonset default onset model, output in seconds, measured on segmented cue',
  soft: 'dDTW SDTW cpu_numba; MSE, gamma=0.1, N normalization, symmetric divergence; MFCC / 10',
  learned:
    'soft parameters with 12 learned feature weights; Adam lr=0.06, three epochs, softplus triplet loss',
  olaf: '16 kHz mono; olaf_core store/query; upstream default index parameters',
  panako: 'Panako 2.1 STRATEGY=PANAKO; independent LMDB per template',
  defaults,
};
