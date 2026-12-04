import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const rate = 22050,
  size = 1024,
  length = Math.round(rate * 0.025),
  hop = Math.round(rate * 0.01);
const hann = Float32Array.from({ length }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1)));
let engine;
export function mfcc(pcm) {
  engine ??= new (require('essentia.js/dist/essentia.js-core.umd.js'))(
    require('essentia.js/dist/essentia-wasm.umd.js'),
  );
  const rows = [];
  for (let pos = 0; pos + length <= pcm.length; pos += hop) {
    const window = new Float32Array(size);
    for (let i = 0; i < length; i++) window[i] = pcm[pos + i] * hann[i];
    const input = engine.arrayToVector(window);
    const { spectrum } = engine.Spectrum(input, size);
    const { bands, mfcc: coefficients } = engine.MFCC(
      spectrum,
      2,
      4000,
      spectrum.size(),
      0,
      'dbpow',
      50,
      'unit_sum',
      40,
      13,
      rate,
      1e-10,
      'power',
      'htkMel',
      'warping',
    );
    rows.push(Array.from(engine.vectorToArray(coefficients)).slice(1));
    coefficients.delete();
    bands.delete();
    spectrum.delete();
    input.delete();
  }
  return rows;
}
export function warp(a, b) {
  const width = Math.max(2, Math.ceil(Math.max(a.length, b.length) / 4));
  let prev = new Float64Array(b.length + 1).fill(Infinity),
    cur = new Float64Array(b.length + 1);
  prev[0] = 0;
  for (let i = 1; i <= a.length; i++) {
    cur.fill(Infinity);
    const center = (i * b.length) / a.length;
    for (
      let j = Math.max(1, Math.ceil(center - width));
      j <= Math.min(b.length, Math.floor(center + width));
      j++
    ) {
      const x = a[i - 1],
        y = b[j - 1];
      let squared = 0;
      for (let k = 0; k < x.length; k++) squared += (x[k] - y[k]) ** 2;
      const d = Math.sqrt(squared / x.length);
      cur[j] = Math.min(prev[j] + d, cur[j - 1] + d, prev[j - 1] + 2 * d);
    }
    [cur, prev] = [prev, cur];
  }
  return prev[b.length] / (a.length + b.length);
}
