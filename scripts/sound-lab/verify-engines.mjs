import { encoded } from './engine.mjs';
import { development } from './development.mjs';
import { algorithms } from './catalog.ts';
import { guitar } from './corpus.mjs';
import path from 'node:path';
export async function verifyEngines(engine, data, only = '') {
  const result = {},
    ref = development(2, 3),
    positive = development(2, 5),
    negative = development(5, 5);
  for (const method of Object.keys(algorithms)) {
    if (only && only !== 'engines/' + method) continue;
    const pair = {
      repeat: await engine.evaluate(method, ref, positive),
      different: await engine.evaluate(method, ref, negative),
    };
    if (pair.repeat.outcome === 'error' || pair.different.outcome === 'error')
      throw Error(method + ': ' + (pair.repeat.reason + ' / ' + pair.different.reason));
    if (method === 'aubio') {
      const rate = 22050;
      const expected = [0, 1, 2].map((i) => 1.695 + i * 0.235 - positive.start / rate);
      pair.expectedOnsets = expected;
      if (
        pair.repeat.onsets.length !== expected.length ||
        expected.some((t, i) => Math.abs(t - pair.repeat.onsets[i]) > 0.05)
      )
        throw Error('aubio onset error exceeded 50 ms on the three-tap control - ' + JSON.stringify(pair));
    }
    if (method === 'panako' || method === 'olaf') {
      const sr = 22050;
      const track = '00_SS3-84-Bb_comp_mic';
      const pcm = guitar(path.join(data, 'guitar'), track).subarray(0, 20 * sr);
      pair.control = { source: 'GuitarSet/' + track, referenceSeconds: [0, 20], querySeconds: [2, 17] };
      pair.fingerprint = await engine.native.request({
        op: method,
        template: encoded(pcm),
        probe: encoded(pcm.subarray(2 * sr, 17 * sr)),
      });
      if (!pair.fingerprint.hit) throw Error(method + ' did not match the long control clip - ' + JSON.stringify(pair.fingerprint));
    }
    result[method] = pair;
  }
  return result;
}
