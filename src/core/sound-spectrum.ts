// A short cue retains six successive spectra, spaced by cumulative loudness.
// The same representation describes a changing vowel, chord or struck object.
import type { SoundFrame, SoundSample } from './sound-recognition';

const PHASES = 6;
const BANDS = 128;

export function validSpectralShape(value: unknown): value is number[][] {
  return Array.isArray(value) && value.length === PHASES && value.every(row =>
    Array.isArray(row) && row.length === BANDS && row.every(bin => Number.isInteger(bin) && bin >= 0 && bin <= 255));
}

let mapping: { rate: number; index: Uint8Array; fraction: Float32Array } | undefined;

export function logSpectrum(power: Float64Array, rate: number) {
  if (mapping?.rate !== rate || mapping.index.length !== power.length) {
    const index = new Uint8Array(power.length), fraction = new Float32Array(power.length);
    const fftSize = 2 * (power.length - 1);
    for (let bin = 1; bin < power.length; bin++) {
      const semitone = 69 + 12 * Math.log2(bin * rate / fftSize / 440);
      const position = Math.max(0, Math.min(BANDS - 1, semitone));
      index[bin] = Math.floor(position);
      fraction[bin] = position - index[bin]!;
    }
    mapping = { rate, index, fraction };
  }
  const bands = new Float32Array(BANDS);
  let total = 0;
  for (let bin = 1; bin < power.length; bin++) {
    const energy = power[bin]!, lower = mapping.index[bin]!, upperShare = energy * mapping.fraction[bin]!;
    total += energy;
    bands[lower]! += energy - upperShare;
    if (upperShare > 0) bands[lower + 1]! += upperShare;
  }
  if (total > 0) for (let i = 0; i < bands.length; i++) bands[i]! /= total;
  return bands;
}

export function summarizeSpectrum(frames: SoundFrame[]) {
  const total = frames.reduce((sum, frame) => sum + frame.rms, 0);
  if (!total) return undefined;
  const phases = Array.from({ length: PHASES }, () => new Float64Array(BANDS));
  let position = 0;
  for (const frame of frames) {
    if (!frame.spectrum) return undefined;
    const end = Math.min(PHASES, position + frame.rms / total * PHASES);
    for (let p = Math.floor(position); p < Math.ceil(end); p++) {
      const weight = Math.min(end, p + 1) - Math.max(position, p);
      for (let i = 0; i < BANDS; i++) phases[p]![i]! += weight * frame.spectrum[i]!;
    }
    position = end;
  }
  return phases.map(row => Array.from(row, power => Math.min(255, Math.round(255 * Math.sqrt(power)))));
}

const pooledCache = new WeakMap<SoundSample, number[][]>();
function pooledSpectrum(sample: SoundSample) {
  const cached = pooledCache.get(sample);
  if (cached) return cached;
  const rows = sample.spectralShape!.map(row => {
    const pooled = [];
    for (let i = 0; i < row.length; i += 3) {
      pooled.push(Math.hypot(row[i]!, row[i + 1] ?? 0, row[i + 2] ?? 0));
    }
    return pooled;
  });
  pooledCache.set(sample, rows);
  return rows;
}

// Hellinger distance on the power distributions. Quantized rows already
// contain square roots, and normalization removes the quantization gain.
export function spectralDistance(a: SoundSample, b: SoundSample, poolNeighbors = false) {
  if (!a.spectralShape || !b.spectralShape) return 0;
  const leftRows = poolNeighbors ? pooledSpectrum(a) : a.spectralShape;
  const rightRows = poolNeighbors ? pooledSpectrum(b) : b.spectralShape;
  let distance = 0;
  for (let p = 0; p < PHASES; p++) {
    const left = leftRows[p]!, right = rightRows[p]!;
    let dot = 0, leftPower = 0, rightPower = 0;
    for (let i = 0; i < left.length; i++) {
      dot += left[i]! * right[i]!;
      leftPower += left[i]! ** 2;
      rightPower += right[i]! ** 2;
    }
    const norm = Math.sqrt(leftPower * rightPower);
    distance += norm ? Math.sqrt(Math.max(0, 1 - dot / norm)) : Number(leftPower !== rightPower);
  }
  return distance / PHASES;
}

// Return the direction of a reproducible difference between two pairs of takes.
// A small change from one repetition to another cannot establish a new command.
function separated(a: number, b: number, c: number, d: number) {
  const margin = Math.max(0.45, 1.5 * Math.abs(a - b), 1.5 * Math.abs(c - d));
  if (Math.min(a, b) - Math.max(c, d) > margin) return 1;
  if (Math.min(c, d) - Math.max(a, b) > margin) return -1;
  return 0;
}

const pitchCache = new WeakMap<SoundSample, number[]>();
function pitchProfile(sample: SoundSample) {
  const cached = pitchCache.get(sample);
  if (cached) return cached;
  const spectrum = Array<number>(BANDS).fill(0), pitches = Array<number>(12).fill(0);
  for (const row of sample.spectralShape!) {
    for (let i = 0; i < BANDS; i++) spectrum[i]! += row[i]! ** 2;
  }
  for (let i = 1; i < BANDS - 1; i++) {
    if (spectrum[i]! > spectrum[i - 1]! && spectrum[i]! > spectrum[i + 1]!) pitches[i % 12]! += Math.sqrt(spectrum[i]!);
  }
  const peak = Math.max(...pitches);
  if (peak) for (let i = 0; i < pitches.length; i++) pitches[i]! /= peak;
  pitchCache.set(sample, pitches);
  return pitches;
}

function replacedPitch(takes: SoundSample[]) {
  const profiles = takes.map(pitchProfile);
  let gained = false, lost = false;
  for (let i = 0; i < 12; i++) {
    const change = separated(profiles[0]![i]!, profiles[1]![i]!, profiles[2]![i]!, profiles[3]![i]!);
    gained ||= change > 0;
    lost ||= change < 0;
  }
  return gained && lost;
}

function changedBandBalance(takes: SoundSample[]) {
  // Scan all frequency boundaries at the same point in the gesture. The
  // examples select the discriminating band, which may differ for every pair.
  for (let p = 0; p < PHASES; p++) {
    const rows = takes.map(take => take.spectralShape![p]!);
    const totals = rows.map(row => row.reduce((sum, bin) => sum + bin * bin, 0));
    if (totals.some(total => total === 0)) continue;
    const below = [0, 0, 0, 0];
    for (let i = 0; i < BANDS; i++) {
      for (let j = 0; j < rows.length; j++) below[j]! += rows[j]![i]! ** 2 / totals[j]!;
      if (separated(below[0]!, below[1]!, below[2]!, below[3]!)) return true;
    }
  }
  return false;
}

export function distinctSpectra(a: SoundSample[], b: SoundSample[]) {
  const takes = [a[0]!, a[1]!, b[0]!, b[1]!];
  if (takes.some(take => !take.spectralShape)) return false;
  const within = Math.max(spectralDistance(a[0]!, a[1]!), spectralDistance(b[0]!, b[1]!));
  const between = Math.min(...a.flatMap(left => b.map(right => spectralDistance(left, right))));
  if (between <= Math.max(0.17, 1.5 * within)) return false;
  return between > 0.40 || replacedPitch(takes) || changedBandBalance(takes);
}
