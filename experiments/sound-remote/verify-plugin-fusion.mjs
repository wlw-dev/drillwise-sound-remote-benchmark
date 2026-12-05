// Exercise the plugin's three-command entry point on the exact live frame clock.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { fusionLimits } from '../../../drill-wise/src/core/sound-fusion.ts';
import { calibration, labTake } from './calibration-audio.mjs';
const root = 'artifacts/sound-player',
  rate = engine.SOUND_SAMPLE_RATE;
const directions = Object.fromEntries(
  ['previous', 'next'].map((k) => [k, [1, 2].map((i) => labTake(k, i).clean)]),
);
const count = {},
  durations = [],
  report = {};
const log = process.argv.includes('--json') ? () => {} : console.log;
class ObservedGate extends engine.SoundCommandGate {
  detect(frame, time, takes, floor, playing, identify) {
    return super.detect(frame, time, takes, floor, playing, (...args) => {
      const action = identify(...args);
      if (action) this.event = { at: time, start: args[3].start, input: args[4] };
      return action;
    });
  }
}
for (const name of readdirSync(root).sort()) {
  const dir = path.join(root, name);
  if (!existsSync(dir + '/trial-3/details.json')) continue;
  const complete = existsSync(dir + '/trial-8/details.json');
  const pause = calibration(dir).map(({ pcm, clean }) => {
    engine.enrollFusion(clean, pcm);
    return clean;
  });
  assert.equal(pause.length, 2);
  const profile = { ...directions, pause },
    gate = new ObservedGate(),
    filter = new engine.PlaybackInputFilter(),
    noise = new engine.NoiseTracker();
  const limits = pause.every((t) => t.fusion) ? fusionLimits(pause.map((t) => t.fusion)) : null;
  report[name] = { limits, trials: {} };
  log(name.slice(0, 8), 'limits', limits);
  for (const trial of readdirSync(dir)
    .filter((s) => s.startsWith('trial-'))
    .sort()) {
    const meta = JSON.parse(readFileSync(path.join(dir, trial, 'details.json')));
    if (meta.partial) continue;
    const buf = readFileSync(path.join(dir, trial, 'wave.wav'));
    const mic = new Float32Array((buf.length - 44) / 8),
      ref = new Float32Array(mic.length);
    for (let i = 0; i < mic.length; i++) {
      mic[i] = buf.readFloatLE(44 + 8 * i);
      ref[i] = buf.readFloatLE(48 + 8 * i);
    }
    gate.setWindow(trial);
    let hit;
    for (const [time, end, hasRef, playing, active] of meta.frames) {
      const m = mic.subarray(end - 2048, end),
        r = ref.subarray(end - 2048, end);
      let f;
      if (playing) f = filter.frame(m, hasRef ? r : undefined, rate, time);
      else {
        filter.reset();
        f = engine.soundFrame(m, rate);
      }
      noise.push(f.rms);
      if (!active || hit) continue;
      const begin = performance.now();
      const action = gate.accept(f, time, profile, noise.value, !!playing);
      durations.push(performance.now() - begin);
      if (action) hit = { ...gate.event, action };
    }
    report[name].trials[trial] = hit ?? null;
    if (hit) assert.equal(hit.action, 'pause');
    const key =
      meta.type === 'control'
        ? 'control'
        : hit && (hit.start < meta.prompt || hit.start > meta.closeAt)
          ? 'outside'
          : meta.type === 'quiet'
            ? 'resume'
            : meta.cueReport === 'yes'
              ? 'confirmed'
              : 'old';
    if (complete && hit) count[key] = (count[key] ?? 0) + 1;
    log(
      name.slice(0, 8),
      trial,
      key,
      hit ? hit.input + ' ' + Math.round(hit.start - (meta.prompt ?? 0)) : 'miss',
    );
    if (complete && ['c5a41150', 'de07f362'].includes(name.slice(0, 8)) && meta.type === 'music') {
      const expected = name.startsWith('c5a41150') || trial !== 'trial-7';
      assert.equal(!!hit && key === 'confirmed', expected, trial + ' ' + name);
    }
  }
}
durations.sort((a, b) => a - b);
log(count, 'gate ms p99/max', durations[Math.floor(0.99 * durations.length)], durations.at(-1));
assert.deepEqual(count, { resume: 12, confirmed: 7, old: 6 });

if (process.argv.includes('--json')) console.log(JSON.stringify(report));
