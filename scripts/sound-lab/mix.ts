import { SOUND_SAMPLE_RATE as rate } from '../../src/core/sound-recognition.ts';
import { conditions, seed as defaultSeed } from './catalog.ts';
import type { Replay } from './audio.ts';

function generator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  };
}
function rms(values: Float32Array) {
  return Math.sqrt(values.reduce((sum, x) => sum + x * x, 0) / Math.max(1, values.length));
}
// Built-in accompaniment for an empty recording library. A recording can replace it.
export function practice(t: number) {
  const note = Math.floor(t * 4);
  const f = [146.83, 185, 220, 293.66, 130.81, 164.81, 196, 261.63][note % 8]!;
  const phase = t % 0.25;
  return (
    Math.exp(-phase * 12) * (Math.sin(2 * Math.PI * f * phase) + 0.3 * Math.sin(4 * Math.PI * f * phase))
  );
}
export function mix(
  pcm: Float32Array,
  cue: Replay,
  condition = 'clean',
  seed: number = defaultSeed,
  background?: Float32Array,
) {
  if (!Object.hasOwn(conditions, condition)) throw Error('Unknown noise condition');
  if (condition === 'clean') return pcm;
  const noise = new Float32Array(pcm.length);
  const rng = generator(seed);
  let a = 0,
    b = 0,
    c = 0;
  const offset = rate + Math.floor((rng() + 1) * rate);
  for (let i = 0; i < noise.length; i++) {
    if (condition.startsWith('practice') || condition === 'echo') {
      const j = i + offset;
      const at = (k: number) =>
        background?.length ? background[(k + background.length) % background.length]! : practice(k / rate);
      noise[i] =
        condition === 'echo'
          ? 0.65 * at(j - Math.round(0.075 * rate)) + 0.11 * at(j - Math.round(0.075 * rate) - 94)
          : at(j);
    } else {
      const white = rng();
      a = 0.99765 * a + white * 0.099046;
      b = 0.963 * b + white * 0.2965164;
      c = 0.57 * c + white * 1.0526913;
      noise[i] = condition.startsWith('pink') ? a + b + c + 0.1848 * white : white;
    }
  }
  const start = cue.start ?? 0,
    end = cue.end ?? pcm.length;
  const noiseRms = rms(noise.subarray(start, end));
  if (!noiseRms) throw Error('The selected backing track has no signal during the cue');
  const snr = condition === 'echo' ? 10 : Number(condition.split('-')[1]);
  const scale = rms(pcm.subarray(start, end)) / (noiseRms * 10 ** (snr / 20));
  const out = Float32Array.from(pcm, (x, i) => x + scale * noise[i]!);
  const peak = out.reduce((n, x) => Math.max(n, Math.abs(x)), 1);
  return peak > 1 ? out.map((x) => x / peak) : out;
}
