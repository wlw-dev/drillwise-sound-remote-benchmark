import { distinctSpectra, logSpectrum, spectralDistance, summarizeSpectrum, validSpectralShape } from './sound-spectrum.ts';

export const SOUND_ACTIONS = ['next', 'previous', 'pause'] as const;
export type SoundAction = typeof SOUND_ACTIONS[number];
export interface SoundFrame { rms: number; mel: number[]; spectrum?: Float32Array; filteredPlayback?: boolean }
// 每个样本保存逐帧 log-mel 与按峰值归一的音量序列；DTW 用序列本身替代固定时长特征。
export interface SoundSample { mel: number[][]; rms: number[]; spectralShape?: number[][] }
export type SoundProfile = Record<SoundAction, SoundSample[]>;

// 单个样本逐帧 log-mel（每帧 20 带，可为负）与按峰值归一的音量序列，长度一致。
// 帧数上限既覆盖 1.8 秒指令，也拦住异常数据把校验放过去。
export function validSoundSample(value: unknown): value is SoundSample {
  if (!value || typeof value !== 'object') return false;
  const { mel, rms, spectralShape } = value as Partial<SoundSample>;
  if (!Array.isArray(mel) || !Array.isArray(rms) || mel.length !== rms.length || mel.length < 2 || mel.length > 120) return false;
  return mel.every(frame => Array.isArray(frame) && frame.length === SOUND_MEL_BANDS && frame.every(number => Number.isFinite(number)))
    && rms.every(number => Number.isFinite(number) && number >= 0 && number <= 1)
    && (spectralShape === undefined || validSpectralShape(spectralShape));
}

// 校准时「两次差别太大」「两种声音太相似」与运行时门限共用同一组常量。
export const SOUND_ACCEPT_DISTANCE = 0.27;
export const SOUND_MIN_MARGIN = 0.05;
export const SOUND_SIMILAR_DISTANCE = 0.1;

export const SOUND_MEL_BANDS = 20;
export const SOUND_SAMPLE_RATE = 22050;
export const FFT_SIZE = 2048;
export const SOUND_HOP = FFT_SIZE / 4;
const ENERGY_FLOOR = 1e-6;
const NOISE_HISTORY = 96;
const NOISE_READY_FRAMES = 48;
const clampFloor = (value: number) => Math.max(0.003, Math.min(0.08, value));

// 自包含基-2 FFT 与汉宁窗表：2048 点固定窗口只服务本文件的特征提取，不影响切分模块。
const real = new Float64Array(FFT_SIZE), imaginary = new Float64Array(FFT_SIZE), power = new Float64Array(FFT_SIZE / 2 + 1);
const hann = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)));
const { reversed, cosines, sines } = (() => {
  const bits = Math.log2(FFT_SIZE), order = new Uint16Array(FFT_SIZE), cos = new Float64Array(FFT_SIZE / 2), sin = new Float64Array(FFT_SIZE / 2);
  for (let i = 0; i < FFT_SIZE; i++) {
    let value = 0;
    for (let bit = 0; bit < bits; bit++) value |= ((i >> bit) & 1) << (bits - 1 - bit);
    order[i] = value;
  }
  for (let i = 0; i < FFT_SIZE / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / FFT_SIZE); sin[i] = Math.sin(2 * Math.PI * i / FFT_SIZE); }
  return { reversed: order, cosines: cos, sines: sin };
})();

function fft() {
  for (let i = 0; i < FFT_SIZE; i++) {
    const j = reversed[i]!;
    if (j <= i) continue;
    const r = real[i]!, m = imaginary[i]!;
    real[i] = real[j]!; imaginary[i] = imaginary[j]!; real[j] = r; imaginary[j] = m;
  }
  for (let length = 2; length <= FFT_SIZE; length <<= 1) {
    const half = length >> 1, step = FFT_SIZE / length;
    for (let start = 0; start < FFT_SIZE; start += length) {
      for (let k = 0; k < half; k++) {
        const index = k * step, wr = cosines[index]!, wi = -sines[index]!;
        const a = start + k, b = a + half;
        const tr = wr * real[b]! - wi * imaginary[b]!, ti = wr * imaginary[b]! + wi * real[b]!;
        real[b] = real[a]! - tr; imaginary[b] = imaginary[a]! - ti;
        real[a] = real[a]! + tr; imaginary[a] = imaginary[a]! + ti;
      }
    }
  }
}

type MelBank = ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
const melHertz = (value: number) => 2595 * Math.log10(1 + value / 700);
const melFrequency = (value: number) => 700 * (10 ** (value / 2595) - 1);
let bankCache: { rate: number; banks: MelBank } | null = null;

// 三角 mel 滤波器覆盖 [0, rate/2]，权重按带宽内总和归一，使各带能量可直接取对数比较。
function melBanks(rate: number): MelBank {
  if (bankCache?.rate === rate) return bankCache.banks;
  const top = Math.max(1, rate / 2);
  const edges = Array.from({ length: SOUND_MEL_BANDS + 2 }, (_, i) => melFrequency(melHertz(top) * i / (SOUND_MEL_BANDS + 1)));
  const banks = Array.from({ length: SOUND_MEL_BANDS }, (_, band) => {
    const left = edges[band]!, center = edges[band + 1]!, right = edges[band + 2]!, bins: Array<readonly [number, number]> = [];
    let total = 0;
    for (let bin = 0; bin <= FFT_SIZE / 2; bin++) {
      const frequency = bin * rate / FFT_SIZE;
      const weight = frequency <= left || frequency >= right ? 0 : frequency <= center ? (frequency - left) / (center - left) : (right - frequency) / (right - center);
      if (weight > 0) { bins.push([bin, weight]); total += weight; }
    }
    return total ? bins.map(([bin, weight]) => [bin, weight / total] as const) : bins;
  });
  bankCache = { rate, banks };
  return banks;
}

// 音量与 20 维 log-mel 特征在本机提取；保留逐帧序列以区分一次敲击、两次敲击和短语音。
function transform(samples: Float32Array): number {
  let energy = 0;
  for (const value of samples) energy += value * value;
  const size = Math.min(samples.length, FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) { real[i] = i < size ? samples[i]! * hann[i]! : 0; imaginary[i] = 0; }
  fft();
  return Math.sqrt(energy / Math.max(1, samples.length));
}

function frameFromPower(rms: number, rate: number): SoundFrame {
  const mel = melBanks(rate).map(bins => Math.log(ENERGY_FLOOR + bins.reduce((sum, [bin, weight]) => sum + weight * power[bin]!, 0)));
  const norm = Math.sqrt(mel.reduce((sum, value) => sum + value * value, 0));
  return { rms, mel: norm ? mel.map(value => value / norm) : mel.map(() => 0), spectrum: logSpectrum(power, rate) };
}

export function soundFrame(samples: Float32Array, rate: number): SoundFrame {
  const rms = transform(samples);
  for (let bin = 0; bin < power.length; bin++) power[bin] = real[bin]! ** 2 + imaginary[bin]! ** 2;
  return frameFromPower(rms, rate);
}

// A complex normalized LMS filter per frequency bin. Delayed copies of the
// reference cover speaker latency and reflections. Only the recognition path
// needs the residual spectrum, so no inverse FFT or audio playback is needed.
export class PlaybackEchoFilter {
  private readonly taps = 12; // 12 worklet hops cover about 280 ms at 22.05 kHz.
  private readonly history = new Float32Array(this.taps * power.length * 2);
  private readonly weights = new Float32Array(this.history.length);
  private readonly echoEnvelope = new Float32Array(power.length);
  private head = 0;
  private leakageGain: number;
  constructor(previousGain = 0) { this.leakageGain = previousGain; }
  get estimatedGain() { return this.leakageGain; }

  frame(mic: Float32Array, reference: Float32Array, rate: number): SoundFrame {
    transform(reference);
    const stride = power.length * 2;
    const start = this.head * stride;
    for (let k = 0; k < power.length; k++) {
      this.history[start + 2 * k] = real[k]!;
      this.history[start + 2 * k + 1] = imaginary[k]!;
    }
    const rms = transform(mic);
    let inputPower = 0, residualPower = 0, referencePower = 0, explainedPower = 0;
    for (let k = 0; k < power.length; k++) {
      const mr = real[k]!, mi = imaginary[k]!, input = mr * mr + mi * mi;
      let er = mr, ei = mi, norm = 0, peak = 0;
      let h = start + 2 * k;
      for (let w = 2 * k; w < this.weights.length; w += stride) {
        const xr = this.history[h]!, xi = this.history[h + 1]!;
        er -= this.weights[w]! * xr - this.weights[w + 1]! * xi;
        ei -= this.weights[w]! * xi + this.weights[w + 1]! * xr;
        const magnitude = xr * xr + xi * xi;
        norm += magnitude; peak = Math.max(peak, magnitude);
        h -= stride; if (h < 0) h += this.history.length;
      }
      const residual = er * er + ei * ei;
      // Reflections leave a quieter copy even after linear cancellation. Use
      // the predicted echo power in this bin as the residual noise estimate.
      const predicted = (mr - er) ** 2 + (mi - ei) ** 2;
      const echoPower = Math.max(predicted, 0.85 * this.echoEnvelope[k]!);
      this.echoEnvelope[k] = echoPower;
      // A new note reaches the microphone before its particular bins have
      // converged. Estimate its leakage from the gain learned on earlier notes.
      referencePower += norm / this.taps;
      explainedPower += Math.max(0, input - residual);
      power[k] = Math.min(input, Math.max(0, residual - 0.25 * echoPower - 2 * this.leakageGain * peak));
      inputPower += input; residualPower += power[k]!;
      if (norm < 1e-4) continue;
      // Bound adaptation on double-talk: a strong independent microphone cue
      // in a weak reference band must not train the filter to erase the cue.
      const step = 0.65 / (norm + 2 * residual + 1e-4);
      h = start + 2 * k;
      for (let w = 2 * k; w < this.weights.length; w += stride) {
        const xr = this.history[h]!, xi = this.history[h + 1]!;
        this.weights[w] = this.weights[w]! + step * (er * xr + ei * xi);
        this.weights[w + 1] = this.weights[w + 1]! + step * (ei * xr - er * xi);
        h -= stride; if (h < 0) h += this.history.length;
      }
    }
    if (referencePower > 1e-4) {
      const gain = Math.min(4, explainedPower / referencePower);
      // A note fading into a short gap should not erase the room gain before
      // the next attack. Allow 3 dB of headroom on its predicted power above.
      this.leakageGain += (gain > this.leakageGain ? 0.25 : 0.02) * (gain - this.leakageGain);
    }
    this.head = (this.head + 1) % this.taps;
    const frame = frameFromPower(inputPower > 0 ? rms * Math.sqrt(residualPower / inputPower) : 0, rate);
    frame.filteredPlayback = inputPower > 0 && residualPower < 0.5 * inputPower;
    return frame;
  }
}

function melSimilarity(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  const norm = Math.sqrt(na * nb);
  return norm ? Math.min(1, Math.max(0, dot / norm)) : 0;
}

// The worklet advances 512 samples at 22050 Hz (~23 ms per frame). Extract
// attacks before DTW can stretch two strokes into three. Old templates contain
// the same mel and envelope frames, so they use exactly the same descriptor.
interface Stroke { start: number; peak: number; strength: number; timbre: number[]; spectralSlope: number[]; body: number }
const descriptorCache = new WeakMap<SoundSample, Stroke[]>();
export const MIN_COUNTED_STROKE_STRENGTH = 0.28;
export function soundStrokeEvidence(sample: SoundSample) {
  const strokes = describeSound(sample);
  return {
    onsets: strokes.map(stroke => stroke.start),
    strengths: strokes.map(stroke => stroke.strength),
    envelopeCount: envelopeCount(sample),
  };
}
function describeSound(sample: SoundSample) {
  const cached = descriptorCache.get(sample);
  if (cached) return cached;
  const spectrum: number[][] = [];
  let previous = Array<number>(SOUND_MEL_BANDS).fill(0);
  const flux = sample.mel.map((bands, i) => {
    const baseline = Math.min(...bands);
    const shape = bands.map(value => value - baseline);
    const mass = shape.reduce((sum, value) => sum + value, 0);
    // Restore envelope information to the unit-length log-mel features.
    const level = sample.rms[i]!;
    let rise = 0;
    for (let k = 0; k < shape.length; k++) {
      shape[k] = level * (mass > 0 ? shape[k]! / mass : 1 / shape.length);
      // A peak drifting into an adjacent band (e.g. vibrato) is not a new attack.
      const priorPeak = Math.max(previous[k - 1] ?? 0, previous[k]!, previous[k + 1] ?? 0);
      rise += Math.max(0, shape[k]! - priorPeak);
    }
    previous = shape;
    spectrum.push(shape);
    // Muting a string also spreads energy into new bands. Count a spectral
    // transient only to the extent that a new attack lifts the envelope.
    const envelopeRise = Math.max(0, level - (sample.rms[i - 1] ?? 0));
    return envelopeRise + Math.min(rise, 2 * envelopeRise);
  });
  const novelty = flux.map((value, i) => value + 0.5 * ((flux[i - 1] ?? 0) + (flux[i + 1] ?? 0)));
  const strongest = Math.max(0.08, ...novelty);
  const threshold = Math.max(0.08, strongest * 0.18);
  const attacks: number[] = [];
  for (let i = 0; i < novelty.length; i++) {
    const strength = novelty[i]!;
    if (strength < threshold || strength <= (novelty[i - 1] ?? 0) || strength < (novelty[i + 1] ?? 0)) continue;
    // Group the strings of one sweep. Keep the strongest peak within ~115 ms.
    const last = attacks.at(-1);
    if (last === undefined || i - last >= 5) attacks.push(i);
    else if (strength > novelty[last]!) attacks[attacks.length - 1] = i;
  }
  if (!attacks.length) attacks.push(0);
  const strokes = attacks.map((start, index) => {
    const end = attacks[index + 1] ?? sample.rms.length;
    const timbre = Array<number>(SOUND_MEL_BANDS).fill(0);
    let peak = 0;
    for (let i = index === 0 ? 0 : start; i < end; i++) {
      const level = sample.rms[i]!;
      peak = Math.max(peak, level);
      for (let k = 0; k < timbre.length; k++) timbre[k] = timbre[k]! + level * spectrum[i]![k]!;
    }
    // Adjacent log-mel differences retain resonances that are obscured by the
    // broad low-frequency envelope shared by wood knocks and guitar strums.
    const spectralSlope = timbre.slice(1).map((band, k) => band - timbre[k]!);
    const attack = sample.rms.slice(start, Math.min(start + 12, end));
    const attackPeak = Math.max(...attack);
    const body = attackPeak > 0 ? attack.reduce((sum, level) => sum + level ** 2, 0) / attackPeak ** 2 : 0;
    return { start, peak, strength: novelty[start]! / strongest, timbre, spectralSlope, body };
  });
  descriptorCache.set(sample, strokes);
  return strokes;
}

function continuousPair(a: SoundSample, b: SoundSample) {
  return a.spectralShape && b.spectralShape && (describeSound(a).length > 1 || describeSound(b).length > 1)
    && envelopeCount(a) === 1 && envelopeCount(b) === 1;
}

export function soundDistance(a: SoundSample, b: SoundSample, poolNeighbors = false): number {
  const rows = a.mel.length, columns = b.mel.length;
  if (!rows || !columns || a.rms.length !== rows || b.rms.length !== columns) return 1;
  const left = describeSound(a), right = describeSound(b);
  // Internal fluctuations of a continuous sound (including a single spoken
  // word) need not repeat as discrete attacks. Both envelopes must agree that
  // the signal never fell and rose enough to start a separate stroke.
  if (continuousPair(a, b)) {
    const duration = (Math.abs(rows - columns) - 2) / Math.max(rows, columns) - 0.25;
    return Math.min(1, Math.max(duration, continuousDistance(a, b) - 0.07, sequenceDistance(a, b)));
  }
  if (left.length !== right.length) return 1;
  let rhythm = (Math.abs(rows - columns) - 2) / Math.max(rows, columns) - 0.25;
  let accentDifference = 0;
  for (let i = 0; i < left.length; i++) {
    const x = left[i]!, y = right[i]!;
    const gapA = (left[i + 1]?.start ?? rows) - x.start, gapB = (right[i + 1]?.start ?? columns) - y.start;
    // Leave more room for the decay of the last stroke than for playing tempo.
    const tolerance = i + 1 === left.length ? 0.3 : 0.15;
    const timing = (Math.abs(gapA - gapB) - 1) / Math.min(gapA, gapB) - tolerance;
    // Pool relative loudness over aligned strokes so that one heavier attack
    // does not dominate the repeated gesture.
    accentDifference += Math.abs(Math.sqrt(x.peak) - Math.sqrt(y.peak));
    const tone = spectralAngle(x.timbre, y.timbre) - 0.06;
    const color = impactContrast(x, y) ? 0.5 * (spectralAngle(x.spectralSlope, y.spectralSlope) - 0.30) : 0;
    rhythm = Math.max(rhythm, timing, tone, color);
  }
  const accent = accentDifference / left.length - 0.05;
  const shape = 0.70 * spectralDistance(a, b, poolNeighbors) - 0.05;
  return Math.min(1, Math.max(rhythm, accent, shape, sequenceDistance(a, b)));
}

function warpDistance(rows: number, columns: number, band: number, diagonalWeight: number, cost: (i: number, j: number) => number) {
  let previous = new Float64Array(columns + 1).fill(Infinity), current = new Float64Array(columns + 1);
  previous[0] = 0;
  for (let i = 1; i <= rows; i++) {
    current.fill(Infinity);
    const center = i * columns / rows, end = Math.min(columns, Math.floor(center + band));
    for (let j = Math.max(1, Math.ceil(center - band)); j <= end; j++) {
      const local = cost(i - 1, j - 1);
      current[j] = Math.min(previous[j]! + local, previous[j - 1]! + diagonalWeight * local, current[j - 1]! + local);
    }
    const swap = previous; previous = current; current = swap;
  }
  return previous[columns]! / (rows + columns);
}

function sequenceDistance(a: SoundSample, b: SoundSample): number {
  const band = Math.max(1, Math.floor(0.25 * Math.max(a.mel.length, b.mel.length)));
  return Math.min(1, warpDistance(a.mel.length, b.mel.length, band, 1, (i, j) =>
    0.6 * (1 - melSimilarity(a.mel[i]!, b.mel[j]!)) + 0.4 * Math.abs(a.rms[i]! - b.rms[j]!)));
}

const contourCache = new WeakMap<SoundSample, number[][]>();
function spectralContours(sample: SoundSample) {
  const cached = contourCache.get(sample);
  if (cached) return cached;
  const frames = sample.mel.map(row => {
    const mean = row.reduce((sum, value) => sum + value, 0) / row.length;
    const centered = row.map(value => value - mean);
    const norm = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0)) || 1;
    return centered.map(value => value / norm);
  });
  contourCache.set(sample, frames);
  return frames;
}

function continuousDistance(a: SoundSample, b: SoundSample) {
  // Align the changing spectral envelope in time, retaining the finer pitch
  // information as a second cue. Centering each frame removes overall level.
  const left = spectralContours(a), right = spectralContours(b);
  const band = Math.max(2, Math.ceil(Math.max(left.length, right.length) * 0.25));
  const contour = warpDistance(left.length, right.length, band, 2, (i, j) => {
    let squared = 0;
    for (let k = 0; k < SOUND_MEL_BANDS; k++) squared += (left[i]![k]! - right[j]![k]!) ** 2;
    return Math.sqrt(squared);
  });
  return (2 * contour + spectralDistance(a, b)) / 3;
}

// Older calibrations were accepted on DTW alone. If the two saved takes do
// not agree on the new features, compare that pair with its original metric.
// New pairs have already passed soundDistance at enrollment.
function compareTakes(takes: SoundSample[]) {
  const spread = soundDistance(takes[0]!, takes[1]!);
  if (spread <= SOUND_ACCEPT_DISTANCE) return { distance: soundDistance, spread };
  return { distance: sequenceDistance, spread: sequenceDistance(takes[0]!, takes[1]!) };
}

export function conflictsWithCommand(samples: SoundSample[], profile: SoundProfile, action: SoundAction): boolean {
  return conflictingCommand(samples, profile, action) !== undefined;
}

// A quiet second strum can fall below the spectral attack threshold. Count
// independent rises from a valley before accepting a difference in stroke count.
// Measure spacing from the onset, even if a ringing stroke peaks several frames later.
function envelopeCount(sample: SoundSample) {
  let count = 0, peak = 0, onsetAt = 0, valley = 1;
  for (const [i, level] of sample.rms.entries()) {
    if (!count) {
      if (level >= 0.12) { count = 1; peak = valley = level; onsetAt = i; }
      continue;
    }
    valley = Math.min(valley, level);
    if (i - onsetAt >= 5 && valley < 0.65 * peak && level - valley >= 0.045 && level > 1.25 * valley) {
      count++; peak = valley = level; onsetAt = i;
    } else if (level > peak) { peak = valley = level; }
  }
  return count;
}

function impactContrast(a: Stroke, b: Stroke) {
  // A short impulse fills about four overlapping FFT frames, even when
  // the original hit is instantaneous. A ringing note carries energy beyond it.
  return Math.min(a.body, b.body) < 5 && Math.max(a.body, b.body) > 5.4 && Math.abs(a.body - b.body) > 0.75;
}

function spectralAngle(left: number[], right: number[]) {
  if (!left.some(value => value !== 0) || !right.some(value => value !== 0)) return 0;
  return 2 * Math.acos(melSimilarity(left, right)) / Math.PI;
}

// Require the same feature to separate all four cross-take pairs.
function stableDifference(a: SoundSample[], b: SoundSample[]) {
  const p = describeSound(a[0]!), q = describeSound(a[1]!);
  const r = describeSound(b[0]!), s = describeSound(b[1]!);
  const distinct = (distance: (x: Stroke[], y: Stroke[]) => number, margin: number) =>
    Math.min(distance(p, r), distance(p, s), distance(q, r), distance(q, s)) >
    Math.max(margin, 1.5 * distance(p, q), 1.5 * distance(r, s));
  const toneGap = (x: Stroke, y: Stroke) => spectralAngle(x.timbre, y.timbre);
  if (distinctSpectra(a, b)) return true;
  if ([p, q, r, s].some(strokes => strokes.length > 1) &&
      [...a, ...b].every(take => take.spectralShape && envelopeCount(take) === 1)) {
    const within = Math.max(continuousDistance(a[0]!, a[1]!), continuousDistance(b[0]!, b[1]!));
    const between = Math.min(...a.flatMap(x => b.map(y => continuousDistance(x, y))));
    if (between > Math.max(0.26, 1.5 * within)) return true;
  }
  if (p.length !== q.length || r.length !== s.length || p.length !== r.length) {
    // A weak extra peak in a ringing string is insufficient evidence on its
    // own. Require repeatable, prominent attacks or an independent tone cue.
    return (p.length === q.length && r.length === s.length && p.length !== r.length
      && [a[0]!, a[1]!, b[0]!, b[1]!].every(take => {
        const strokes = describeSound(take);
        return envelopeCount(take) === strokes.length && strokes.every(stroke => stroke.strength >= MIN_COUNTED_STROKE_STRENGTH);
      }))
      || distinct((x, y) => Math.min(...x.flatMap(left => y.map(right => toneGap(left, right)))), 0.35);
  }
  // Picking one stroke harder changes both its level and spectrum. To use
  // timbre as a command, the change must carry across the whole gesture.
  if (distinct((x, y) => Math.min(...x.map((stroke, i) => toneGap(stroke, y[i]!))), 0.35)) return true;
  if (p.every((_, i) => distinct((x, y) => toneGap(x[i]!, y[i]!), 0.12) &&
    distinct((x, y) => spectralAngle(x[i]!.spectralSlope, y[i]!.spectralSlope), 0.55) &&
    [p, q].every(left => [r, s].every(right => impactContrast(left[i]!, right[i]!))))) return true;
  for (let i = 1; i < p.length; i++) {
    const gap = (x: Stroke[]) => x[i]!.start - x[i - 1]!.start;
    if (distinct((x, y) => Math.abs(gap(x) - gap(y)), 4) &&
      distinct((x, y) => Math.abs(gap(x) - gap(y)) / Math.max(gap(x), gap(y)), 0.35)) return true;
  }
  // A deliberately held single sound may itself be a command.
  if (p.length !== 1 || [...a, ...b].some(take => envelopeCount(take) !== 1)) return false;
  const [a0, a1] = a.map(x => x.rms.length), [b0, b1] = b.map(x => x.rms.length);
  const shortMax = Math.min(Math.max(a0!, a1!), Math.max(b0!, b1!));
  const longMin = Math.max(Math.min(a0!, a1!), Math.min(b0!, b1!));
  return longMin > Math.max(shortMax * 1.8, shortMax + 8);
}

export function soundConflictReason(samples: SoundSample[], other: SoundSample[]) {
  if (!stableDifference(samples, other)) return 'pattern';
  const enrolled = compareTakes(samples);
  const comparison = compareTakes(other);
  const separation = Math.max(SOUND_SIMILAR_DISTANCE, SOUND_MIN_MARGIN + Math.max(enrolled.spread, comparison.spread));
  const close = samples.some(a => other.some(b => comparison.distance(a, b) < separation ||
    (enrolled.distance !== comparison.distance && enrolled.distance(a, b) < separation)));
  return close ? 'distance' : null;
}

export function conflictingCommand(samples: SoundSample[], profile: SoundProfile, action: SoundAction): SoundAction | undefined {
  return SOUND_ACTIONS.find(key => key !== action && profile[key]?.length === 2 && soundConflictReason(samples, profile[key]));
}

// An observation flag belongs to this capture only and is never persisted.
const filteredCaptures = new WeakSet<SoundSample>();

// A command has to fit both takes. A reproducible pair also sets a tighter
// acceptance radius, so suppressing a wrong stroke count cannot win by itself.
export function matchCommand(sample: SoundSample, profile: SoundProfile): SoundAction | null {
  const scores = SOUND_ACTIONS.flatMap(action => {
    const takes = profile[action];
    if (takes?.length !== 2) return [];
    const { distance, spread } = compareTakes(takes);
    const distances = takes.map(take => distance(sample, take));
    return [{ action, best: Math.min(...distances), worst: Math.max(...distances), spread }];
  }).sort((a, b) => a.best - b.best);
  const [first, second] = scores;
  if (!first || !second || second.best - first.worst < SOUND_MIN_MARGIN) return null;
  const radius = Math.min(SOUND_ACCEPT_DISTANCE, first.spread + 0.09);
  if (first.worst > radius) {
    // Echo subtraction can cut narrow holes in a cue's spectrum. Check the
    // energy of neighboring bands together only when the full-resolution
    // winner still fits the absolute cutoff and already beat every competitor.
    if (!filteredCaptures.has(sample) || first.worst > SOUND_ACCEPT_DISTANCE) return null;
    const takes = profile[first.action];
    if (takes.some(take => !take.spectralShape)) return null;
    const worst = Math.max(...takes.map(take => soundDistance(sample, take, true)));
    if (worst > radius || scores.slice(1).some(candidate =>
      profile[candidate.action].some(take => soundDistance(sample, take, true) - worst < SOUND_MIN_MARGIN))) return null;
  }
  // Time alignment of a continuous cue can also align an unfamiliar sound.
  // Require a close neighbor as well when this more flexible comparison ran.
  if (first.best > first.spread + SOUND_MIN_MARGIN && profile[first.action].some(take => continuousPair(sample, take))) return null;
  return first.action;
}

// 自适应底噪：安静帧的 80 百分位 ×3 作为门槛，响亮帧不入历史，避免正反馈。
// 已持久化的底噪作为初始锚点；采到 48 个新的安静帧后改用实测值，环境变化能自动跟上。
export class NoiseTracker {
  private history: number[] = [];
  private anchor: number | null = null;
  constructor(private readonly initial = 0.006) {}
  seed(value: number) { if (Number.isFinite(value) && value > 0) this.anchor = clampFloor(value); }
  // 重新开启麦克风时丢掉上一轮实测的历史，保留锚点，避免旧环境把门槛长期抬高。
  reset() { this.history = []; }
  push(rms: number) {
    if (!Number.isFinite(rms) || rms < 0) return;
    // 首次测量记录所有帧；就绪后与 SoundCapture 共用门槛，不能把指令当成底噪。
    if (this.ready && rms >= this.value) return;
    this.history.push(rms);
    if (this.history.length > NOISE_HISTORY) this.history.splice(0, this.history.length - NOISE_HISTORY);
  }
  get value(): number { return this.history.length >= NOISE_READY_FRAMES ? clampFloor(this.percentile() * 3) : this.anchor ?? this.initial; }
  get ambient(): number { return this.history.length ? this.percentile() : 0; }
  get ready(): boolean { return this.anchor !== null || this.history.length >= NOISE_READY_FRAMES; }
  private percentile() {
    const sorted = [...this.history].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.8))]!;
  }
}

// 窗口开始需先安静，最后一次声响后等待 500ms，才能把连续敲击识别为一条指令。
export class SoundCapture {
  private quietSince: number | null = null;
  private frames: Array<{ time: number; frame: SoundFrame }> = [];
  private lastSound = 0;
  private lastTime = -Infinity;
  private armed = false;
  reset() { this.quietSince = null; this.frames = []; this.armed = false; this.lastTime = -Infinity; }
  accept(frame: SoundFrame, time: number, floor: number): SoundSample | null {
    const valid = Number.isFinite(frame.rms) && frame.rms >= 0 && frame.mel.length === SOUND_MEL_BANDS && frame.mel.every(value => Number.isFinite(value));
    if (!Number.isFinite(time) || !valid || time < this.lastTime || time - this.lastTime > 180) this.reset();
    this.lastTime = time;
    if (!Number.isFinite(time) || !valid) return null;
    const sound = frame.rms >= floor;
    if (!this.frames.length) {
      if (!sound) { this.quietSince ??= time; if (time - this.quietSince >= 250) this.armed = true; return null; }
      if (!this.armed) { this.quietSince = null; return null; }
      this.frames.push({ time, frame }); this.lastSound = time; return null;
    }
    this.frames.push({ time, frame });
    if (sound) this.lastSound = time;
    if (sound && time - this.frames[0]!.time > 1800) { this.reset(); return null; }
    if (time - this.lastSound < 500) return null;
    // 保留两次敲击之间的安静帧，节奏本身也是判别信息。
    const voiced = this.frames.filter(item => item.time <= this.lastSound), peak = Math.max(...voiced.map(item => item.frame.rms));
    this.reset();
    if (!(peak > 0) || !voiced.length) return null;
    const sample: SoundSample = { mel: voiced.map(item => item.frame.mel), rms: voiced.map(item => Math.min(1, item.frame.rms / peak)) };
    const shape = summarizeSpectrum(voiced.map(item => item.frame));
    if (shape) sample.spectralShape = shape;
    if (voiced.some(({ frame }) => frame.filteredPlayback && frame.rms >= floor)) filteredCaptures.add(sample);
    return sample;
  }
}

export class SoundCommandGate {
  private capture = new SoundCapture();
  private windowId: string | null = null;
  private fired = false;
  setWindow(id: string | null) { if (id !== this.windowId) { this.windowId = id; this.fired = false; this.capture.reset(); } }
  reset() { this.windowId = null; this.fired = false; this.capture.reset(); }
  accept(frame: SoundFrame, time: number, profile: SoundProfile, floor: number, pauseOnly = false): SoundAction | null {
    if (!this.windowId || this.fired || !SOUND_ACTIONS.every(key => profile[key].length === 2)) return null;
    const sample = this.capture.accept(frame, time, floor);
    if (!sample) return null;
    const action = matchCommand(sample, profile);
    if (!action || (pauseOnly && action !== 'pause')) return null;
    this.fired = true;
    return action;
  }
}
