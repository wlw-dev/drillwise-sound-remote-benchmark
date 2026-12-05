// Batch the same per-strike source check and three-command classifier used by the plugin.
import { readFileSync } from 'node:fs';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { PlaybackEvidence, PLAYBACK_BLOCK } from '../../../drill-wise/src/core/playback-evidence.ts';
import { calibration, labTake, sample } from './calibration-audio.mjs';

const directions = Object.fromEntries(
  ['previous', 'next'].map((k) => [k, [1, 2].map((i) => labTake(k, i).clean)]),
);
const { FFT_SIZE, SOUND_HOP, SOUND_SAMPLE_RATE: rate } = engine;
const production = process.argv.includes('--plugin');
const results = [];
const jobs = JSON.parse(readFileSync(0, 'utf8'));
const profiles = new Map();
for (const { file, session, pairs, fullGate } of jobs) {
  if (production && !fullGate) {
    results.push(null);
    continue;
  }
  if (!profiles.has(session))
    profiles.set(session, {
      ...directions,
      pause: calibration(session).map(({ clean, pcm }) => {
        if (production) engine.enrollFusion(clean, pcm);
        return clean;
      }),
    });
  const profile = profiles.get(session);
  const bytes = readFileSync(file);
  const stereo = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const mic = new Float32Array(stereo.length / 2),
    ref = new Float32Array(mic.length);
  for (let i = 0; i < mic.length; i++) {
    mic[i] = stereo[2 * i];
    ref[i] = stereo[2 * i + 1];
  }
  const history = new PlaybackEvidence(FFT_SIZE, SOUND_HOP);
  const candidates = [];
  class CandidateGate extends engine.SoundCommandGate {
    detect(frame, time, takes, floor, playing, identify) {
      let start;
      const action = super.detect(frame, time, takes, floor, playing, (...args) => {
        const result = identify(...args);
        if (result === 'pause') start = args[3].start;
        if (
          result === 'pause' &&
          ['filtered', 'microphone'].includes(args[4]) &&
          engine.soundStrokeEvidence(args[0]).onsets.length === 2
        ) {
          candidates.push([time, args[3].start, args[3].end]);
        }
        return result;
      });
      if (action) this.hit = [time, start];
      return action;
    }
  }
  const filter = new engine.PlaybackInputFilter(),
    gate = new CandidateGate(),
    noise = new engine.NoiseTracker();
  gate.setWindow('playing');
  let index = 0,
    baseline = false;
  const checked = [];
  for (let end = FFT_SIZE; end <= mic.length; end += SOUND_HOP) {
    const m = mic.subarray(end - FFT_SIZE, end),
      r = ref.subarray(end - FFT_SIZE, end);
    history.push(m, r);
    if (fullGate && !baseline) {
      const frame = filter.frame(m, r, rate, (end * 1000) / rate);
      noise.push(frame.rms);
      baseline = !!gate.accept(frame, (end * 1000) / rate, profile, noise.value, true);
    }
    while (!production && index < pairs.length && pairs[index][0] <= end) {
      const pair = pairs[index++];
      const [, p, q] = pair;
      const delay = pair.at(-1);
      const local = [p, q].map((k) =>
        history.intervalSource(
          Math.floor((k - 176) / PLAYBACK_BLOCK),
          Math.ceil((k + 662) / PLAYBACK_BLOCK),
          rate,
        ),
      );
      const whole = history.intervalSource(
        Math.floor((p - 176) / PLAYBACK_BLOCK),
        Math.ceil((q + 662) / PLAYBACK_BLOCK),
        rate,
      );
      const wave = new Float32Array(2 * FFT_SIZE + q - p + 838);
      const matches = (channel, shift) => {
        const attacks = [p, q].map((k) => channel.subarray(k + shift - 176, k + shift + 662));
        const peaks = attacks.map((x) => Math.max(1e-8, ...x.map(Math.abs)));
        const classify = (balanced) => {
          attacks.forEach((a, i) =>
            wave.set(
              a.map((v) => (0.1 * v) / (balanced ? peaks[i] : Math.max(...peaks))),
              FFT_SIZE - 128 + (i ? q - p : 0),
            ),
          );
          return engine.matchCommand(sample(wave), profile, true, true);
        };
        const raw = classify(false);
        return (!raw || raw === 'pause') && classify(true) === 'pause';
      };
      checked.push([
        local.every((x) => x === 'independent'),
        whole === 'independent',
        matches(mic, 0),
        delay !== null && matches(ref, delay),
      ]);
    }
  }
  results.push({ checked, baseline: gate.hit, candidates });
}
console.log(JSON.stringify(results));
