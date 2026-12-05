// 对齐官方 LogMelSpect：22.05kHz、1024 点周期 Hann、441 hop、反射填充、
// 幅度 / sqrt(1024)、Slaney 128 mel、log1p(1000*x)。滤波器由 torchaudio 生成。
export const BEAT_SAMPLE_RATE = 22050, BEAT_FPS = 50, MEL_BANDS = 128;
const SIZE = 1024, HOP = 441;
const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
const reverse = Uint16Array.from({ length: SIZE }, (_, n) => { let r = 0; for (let b = 0; b < 10; b++) { r = (r << 1) | (n & 1); n >>>= 1; } return r; });
const cos = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(2 * Math.PI * i / SIZE));
const sin = Float64Array.from({ length: SIZE / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / SIZE));
const sparseBanks = new WeakMap<Float32Array, Array<Array<[number, number]>>>();

export function logMelChunk(audio: Float32Array, bank: Float32Array, startFrame: number, frames: number): Float32Array {
  if (bank.length !== 513 * MEL_BANDS || audio.length < 2) throw new Error('Invalid beat spectrogram input');
  let filters = sparseBanks.get(bank);
  if (!filters) {
    filters = Array.from({ length: 513 }, (_, k) => {
      const weights: Array<[number, number]> = [];
      for (let mel = 0; mel < MEL_BANDS; mel++) if (bank[k * MEL_BANDS + mel]! > 0) weights.push([mel, bank[k * MEL_BANDS + mel]!]);
      return weights;
    });
    sparseBanks.set(bank, filters);
  }
  const output = new Float32Array(frames * MEL_BANDS), real = new Float64Array(SIZE), imaginary = new Float64Array(SIZE);
  const fullFrames = Math.floor(audio.length / HOP) + 1;
  for (let frame = 0; frame < frames; frame++) {
    const absolute = startFrame + frame;
    if (absolute < 0 || absolute >= fullFrames) continue; // 官方分块在谱图边缘补零。
    imaginary.fill(0);
    for (let i = 0; i < SIZE; i++) {
      let position = absolute * HOP + i - SIZE / 2;
      const period = 2 * (audio.length - 1);
      position = ((position % period) + period) % period;
      if (position >= audio.length) position = period - position;
      real[reverse[i]!] = audio[position]! * window[i]!;
    }
    for (let length = 2; length <= SIZE; length *= 2) {
      const half = length / 2, stride = SIZE / length;
      for (let begin = 0; begin < SIZE; begin += length) for (let k = 0; k < half; k++) {
        const a = begin + k, b = a + half, c = cos[k * stride]!, s = sin[k * stride]!;
        const r = real[b]! * c - imaginary[b]! * s, im = real[b]! * s + imaginary[b]! * c;
        real[b] = real[a]! - r; imaginary[b] = imaginary[a]! - im; real[a] = real[a]! + r; imaginary[a] = imaginary[a]! + im;
      }
    }
    for (let k = 0; k <= SIZE / 2; k++) {
      const magnitude = Math.hypot(real[k]!, imaginary[k]!) / Math.sqrt(SIZE);
      for (const [mel, weight] of filters[k]!) output[frame * MEL_BANDS + mel] = output[frame * MEL_BANDS + mel]! + magnitude * weight;
    }
    for (let mel = 0; mel < MEL_BANDS; mel++) output[frame * MEL_BANDS + mel] = Math.log1p(1000 * output[frame * MEL_BANDS + mel]!);
  }
  return output;
}
