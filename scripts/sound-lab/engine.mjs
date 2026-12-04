import { createHash } from 'node:crypto';
import model from './defaults.json' with { type: 'json' };
import {
  FFT_SIZE,
  soundDistance,
  soundStrokeEvidence,
  SOUND_HOP,
  SOUND_SAMPLE_RATE as rate,
} from '../../src/core/sound-recognition.ts';
import { replay } from './audio.ts';
import { algorithms, versions } from './catalog.ts';
import { NativeBackend } from './backend/client.mjs';
import { mfcc, warp } from './mfcc.mjs';

export const hash = (pcm) =>
  createHash('sha256')
    .update(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
    .digest('hex');
export const encoded = (pcm) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');

export function recording(pcm, floor) {
  const cue = replay(pcm, floor);
  return { id: hash(pcm), pcm, ...cue, clip: cue.sample ? pcm.subarray(cue.start, cue.end) : null };
}
// Select the least false positives on balanced-error ties, then the smallest cutoff.
export function fitThreshold(examples) {
  const pos = examples.filter((x) => x.positive),
    neg = examples.filter((x) => !x.positive);
  if (!pos.length || !neg.length) return;
  const eligible = examples.filter((x) => x.eligible !== false);
  if (!eligible.length) return;
  const cutoffs = [-Number.EPSILON, ...new Set(eligible.map((x) => x.score))].sort((a, b) => a - b);
  let best,
    loss = Infinity;
  for (const cutoff of cutoffs) {
    const fp = neg.filter((x) => x.eligible !== false && x.score <= cutoff).length;
    const fn = pos.filter((x) => x.eligible === false || x.score > cutoff).length;
    const value = (fn * neg.length + fp * pos.length) * (neg.length + 1) + fp;
    if (value < loss) {
      best = cutoff;
      loss = value;
    }
  }
  return best;
}

export class Engine {
  native = new NativeBackend();
  features = new Map();
  comparisons = new Map();
  cached(map, key, make, limit) {
    if (map.has(key)) return map.get(key);
    if (map.size >= limit) map.delete(map.keys().next().value);
    const result = Promise.resolve()
      .then(make)
      .catch((error) => {
        map.delete(key);
        throw error;
      });
    map.set(key, result);
    return result;
  }
  feature(take, type, minimum = 8192) {
    const key = [type, minimum, take.id, take.start, take.end].join('/');
    return this.cached(
      this.features,
      key,
      () =>
        type === 'mfcc'
          ? mfcc(take.clip)
          : this.native.request({ op: 'scattering', audio: encoded(take.clip), minimum }),
      192,
    );
  }
  comparisonKey(method, ref, probe, minimum) {
    return [method, ref.id, ref.start, ref.end, probe.id, probe.start, probe.end, minimum].join('/');
  }
  compare(method, ref, probe, minimum = 8192) {
    const key = this.comparisonKey(method, ref, probe, minimum);
    return this.cached(
      this.comparisons,
      key,
      async () => {
        if (method === 'baseline') return { score: soundDistance(probe.sample, ref.sample) };
        if (method === 'mfcc' || method === 'scattering') {
          const pair = await Promise.all([probe, ref].map((t) => this.feature(t, method, minimum)));
          return { score: warp(...pair) };
        }
        if (method === 'soft' || method === 'learned') {
          const [a, b] = await Promise.all([ref, probe].map((t) => this.feature(t, 'mfcc')));
          const weights = method === 'learned' ? model.weights : Array(12).fill(1);
          return { score: await this.native.request({ op: 'soft', a, b, weights }) };
        }
        if (method === 'aubio') {
          const onsets = await this.native.request({ op: 'aubio', audio: encoded(probe.clip) });
          const baselineOnsets = soundStrokeEvidence(probe.sample).onsets.map(
            (i) => (FFT_SIZE / 2 + i * SOUND_HOP) / rate,
          );
          return { onsets, baselineOnsets, duration: probe.clip.length / rate };
        }
        const result = await this.native.request({
          op: method,
          template: encoded(ref.clip),
          probe: encoded(probe.clip),
        });
        if (result.range) result.range = result.range.map((t) => t + probe.start / rate);
        return result;
      },
      8192,
    );
  }
  async evaluate(method, ref, probe, calibration = []) {
    const start = performance.now();
    const base = { algorithm: method, source: versions[method] };
    if (!Object.hasOwn(algorithms, method)) throw Error('Unknown algorithm');
    let result;
    try {
      if (!ref.sample || !probe.sample) {
        result = {
          outcome: 'segment',
          reason: (ref.issue ? 'Reference - ' : 'Test take - ') + (ref.issue || probe.issue),
        };
      } else {
        base.cached = this.comparisons.has(this.comparisonKey(method, ref, probe, 8192));
        const evidence = await this.compare(method, ref, probe);
        if (method === 'aubio') {
          result = {
            ...evidence,
            outcome: 'diagnostic',
            reason: 'aubio ' + evidence.onsets.length + ' onsets · Drillwise ' + evidence.baselineOnsets.length + ' onsets',
          };
        } else if ('hit' in evidence) {
          result = {
            ...evidence,
            outcome: evidence.hit ? 'match' : 'miss',
            source: versions[method] + ' upstream retrieval rules',
          };
        } else {
          const examples = [];
          const used = new Set([ref.id, probe.id]);
          for (const { take, positive } of calibration) {
            if (!take.sample || used.has(take.id)) continue;
            used.add(take.id);
            examples.push({ ...(await this.compare(method, ref, take)), positive });
          }
          const personal = fitThreshold(examples);
          const threshold = personal ?? model.thresholds[method];
          if (!Number.isFinite(threshold)) throw Error('No offline threshold available for this method');
          const hit = evidence.eligible !== false && evidence.score <= threshold;
          result = {
            ...evidence,
            threshold,
            outcome: hit ? 'match' : 'miss',
            reason:
              evidence.eligible === false
                ? 'No bidirectional match fell within 7% of the reference duration. Showing the closest interval.'
                : hit
                  ? 'Distance is within the threshold'
                  : 'Distance exceeds the threshold',
            source:
              versions[method] +
              (personal === undefined
                ? ' · Default threshold from a separate development set'
                : ' · Personal threshold (' +
                  examples.length +
                  ' examples, default ' +
                  model.thresholds[method].toPrecision(3) +
                  ')'),
          };
        }
      }
    } catch (error) {
      result = { outcome: 'error', reason: String(error.message) };
    }
    return { ...base, ...result, ms: Math.round((performance.now() - start) * 10) / 10 };
  }
  close() {
    this.native.close();
  }
}
