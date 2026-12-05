// From the project root: node --experimental-transform-types experiments/sound-remote/compare-learned-endpoints.mjs
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { PLAYBACK_BLOCK } from '../../../drill-wise/src/core/playback-evidence.ts';
import { analyze } from '../../scripts/sound-player/analyze.mjs';
import { calibration, augmentedWaveforms, guitarTrack, labTake, sample } from './calibration-audio.mjs';

const { SOUND_SAMPLE_RATE: rate, FFT_SIZE, SOUND_HOP } = engine;
const step = 128, bands = 7;
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);

// Haar detail energy by octave. Each decision uses one complete 5.8 ms block.
function energies(pcm) {
  const work = Float64Array.from(pcm), levels = [];
  for (let n = step; n > 1; n /= 2) {
    let power = 0;
    for (let j = 0; j < n / 2; j++) {
      const a = work[2 * j], b = work[2 * j + 1];
      power += (a - b) ** 2;
      work[j] = (a + b) / 2;
    }
    levels.push(power / n);
  }
  return levels;
}
function features(pcm) {
  const rows = [];
  for (let i = 0; i + step <= pcm.length; i += step) rows.push(energies(pcm.subarray(i, i + step)));
  return rows;
}
function peak(values, start, end) {
  let index = start;
  for (let i = start + 1; i < end; i++) if (values[i] > values[index]) index = i;
  return index;
}
function learn(takes, noisy) {
  const observations = [], gaps = [];
  for (const [id, take] of takes.entries()) {
    const clean = features(take.pcm);
    const totals = clean.map(row => row.reduce((a, b) => a + b, 0));
    const strongest = peak(totals, 0, totals.length);
    const separated = totals.map((v, i) => Math.abs(i - strongest) >= 15 ? v : -Infinity);
    const strikes = [strongest, peak(separated, 0, separated.length)].sort((a, b) => a - b);
    gaps.push(strikes[1] - strikes[0]);
    const copies = noisy ? augmentedWaveforms(take.pcm, id).map(features) : [clean];
    for (const center of strikes) {
      const trials = copies.map(rows => {
        const away = rows.filter((_, i) => strikes.every(p => Math.abs(p - i) > 6));
        const floor = rows[0].map((_, k) => median(away.map(row => row[k])) + 1e-10);
        return rows.map(row => row.map((x, k) => Math.log1p(x / floor[k])));
      });
      const weights = clean[0].map((_, k) => median(trials.map(rows =>
        Math.max(...rows.slice(Math.max(0, center - 1), center + 2).map(row => row[k])))));
      observations.push({ center, trials, weights });
    }
  }
  // A band earns weight only if it remains prominent in BOTH strikes of BOTH takes.
  const weights = Array.from({ length: bands }, (_, k) => Math.max(0, Math.min(...observations.map(o => o.weights[k])) - Math.LN2));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!sum) return null;
  weights.forEach((w, i) => weights[i] = w / sum);
  const spans = observations.flatMap(({ center, trials }) => trials.map(rows => {
    const values = rows.map(row => dot(row, weights));
    const p = peak(values, Math.max(0, center - 1), Math.min(values.length, center + 2));
    const edge = Math.LN2 + .35 * (values[p] - Math.LN2);
    let left = p, right = p;
    while (left > 0 && p - left < 8 && values[left - 1] > edge) left--;
    while (right + 1 < values.length && right - p < 12 && values[right + 1] > edge) right++;
    return [p - left + 1, right - p + 1];
  }));
  return { weights, gaps, pre: median(spans.map(s => s[0])), post: median(spans.map(s => s[1])) };
}
function gateWith(model, stats) {
  return class extends engine.SoundCommandGate {
    setWindow(id, carry) {
      super.setWindow(id, carry);
      this.history = undefined;
    }
    detect(frame, time, takes, floor, playing, identify) {
      const result = super.detect(frame, time, takes, floor, playing, identify);
      const pos = frame.direct?.playback, mic = frame.direct?.microphone;
      if (result || !playing || !pos || !mic || !model || pos.rate !== rate) return result;
      if (this.history !== pos.history || pos.end - this.last !== SOUND_HOP / PLAYBACK_BLOCK) {
        this.history = pos.history;
        this.rows = []; this.peaks = []; this.count = 0;
        this.previous = [0, 0];
        this.floor = Array(bands).fill(1e-8);
      }
      this.last = pos.end;
      for (let j = mic.length - SOUND_HOP; j < mic.length; j += step) {
        const wave = mic.slice(j, j + step), row = energies(wave);
        const score = dot(row.map((v, k) => Math.log1p(v / (this.floor[k] + 1e-10))), model.weights);
        row.forEach((v, k) => this.floor[k] += .045 * (v - this.floor[k]));
        const i = this.count++;
        this.rows.push(wave);
        if (this.rows.length > 400) this.rows.shift();
        if (i > 30 && this.previous[1] > 1.5 && this.previous[1] >= score && this.previous[1] > this.previous[0]) {
          const last = this.peaks.at(-1);
          if (last && i - 1 - last.i < 10) {
            if (this.previous[1] > last.score) Object.assign(last, { i: i - 1, score: this.previous[1] });
          } else this.peaks.push({ i: i - 1, score: this.previous[1] });
        }
        this.previous = [this.previous[1], score];
        this.peaks = this.peaks.filter(p => i - p.i < 380);
        const second = this.peaks.find(p => i - p.i === model.post + Math.ceil(.12 * rate / step) + 2);
        if (!second) continue;
        for (const first of this.peaks.filter(p => p.i < second.i &&
          model.gaps.every(g => Math.abs(second.i - p.i - g) <= .35 * g + 1))) {
          const currentEnd = pos.end - (mic.length - j - step) / PLAYBACK_BLOCK;
          const bounds = [first, second].map(p => [p.i - model.pre, p.i + model.post + 1]);
          const blockAt = index => currentEnd - (i + 1 - index) * step / PLAYBACK_BLOCK;
          stats.pairs++;
          if (!bounds.every(([a, b]) => this.history.intervalSource(blockAt(a), blockAt(b), rate) === 'independent')) continue;
          stats.local++;
          const [start, end] = [bounds[0][0], bounds[1][1]];
          const pcm = new Float32Array((end - start) * step + 2 * FFT_SIZE);
          for (const [a, b] of bounds) for (let k = a; k < b; k++) {
            pcm.set(this.rows.at(k - i - 1), FFT_SIZE - step + (k - start) * step);
          }
          const cue = sample(pcm);
          if (model.requireBoth && !takes.every(t => engine.soundDistance(cue, t) <= engine.SOUND_ACCEPT_DISTANCE)) continue;
          const timeAt = k => time - (pos.end - blockAt(k)) * PLAYBACK_BLOCK * 1000 / rate;
          if (identify(cue, true, true, { start: timeAt(start), end: timeAt(end) }, 'learned-endpoints') === 'pause') return 'pause';
        }
      }
      return null;
    }
  };
}

const directions = Object.fromEntries(['previous', 'next'].map(k => [k, [1, 2].map(i => labTake(k, i).clean)]));
function variants(takes) {
  const clean = learn(takes, false), augmented = learn(takes, true);
  return { baseline: null, clean, augmented,
    'augmented-bands': clean && augmented && { ...clean, weights: augmented.weights },
    'augmented-bands-strict': clean && augmented && { ...clean, weights: augmented.weights, requireBoth: true },
    'augmented-span': clean && augmented && { ...augmented, weights: clean.weights } };
}
function matcher(takes) {
  const profile = { ...directions, pause: takes.map(t => t.clean) };
  return (cue, _, verify, compress, original) => {
    const raw = original && engine.matchCommand(original, profile, verify, compress);
    if (raw && raw !== 'pause') return null;
    return engine.matchCommand(cue, profile, verify, compress) === 'pause' ? 'pause' : null;
  };
}
for (const name of readdirSync('artifacts/sound-player').sort()) {
  const dir = path.join('artifacts/sound-player', name);
  if (!existsSync(path.join(dir, 'trial-8/details.json'))) continue;
  const takes = calibration(dir);
  const match = matcher(takes);
  for (const [mode, model] of Object.entries(variants(takes))) {
    const stats = { pairs: 0, local: 0 };
    const gate = model ? gateWith(model, stats) : engine.SoundCommandGate;
    const rows = await analyze(dir, { ...engine, SoundCommandGate: gate }, match);
    console.log(name.slice(0, 8), mode, rows.map(r => r.replay).join(' '), JSON.stringify(stats));
  }
}

// Distinct tracks from the two used for enrollment augmentation. Test both
// correlated loudspeaker leakage and an independent interfering instrument.
const takes = [1, 2].map(i => labTake('pause', i));
const profile = { ...directions, pause: takes.map(t => t.clean) };
const tracks = ['04_Jazz1-200-B_solo_mic', '05_BN3-119-G_solo_mic'].map(guitarTrack);
for (const [mode, model] of Object.entries(variants(takes))) {
  const Gate = model ? gateWith(model, { pairs: 0, local: 0 }) : engine.SoundCommandGate;
  let hits = 0, total = 0;
  for (const [index, music] of tracks.entries()) {
    for (const independent of [false, true]) for (let clip = 0; clip < 8; clip++) {
      const length = rate * 3, delay = 1654;
      const start = Math.floor(clip / 7 * (Math.min(...tracks.map(t => t.length)) - length));
      if (start + length > Math.min(...tracks.map(t => t.length))) throw Error('Short holdout track');
      const ref = music.subarray(start, start + length);
      const mic = ref.map((_, i) => .5 * (ref[i - delay] ?? 0) + (independent ? tracks[1 - index][start + i] : 0));
      const gate = new Gate(), noise = new engine.NoiseTracker(), filter = new engine.PlaybackInputFilter();
      gate.setWindow('playing');
      total++;
      for (let end = FFT_SIZE; end <= length; end += SOUND_HOP) {
        const time = end * 1000 / rate;
        const frame = filter.frame(mic.subarray(end - FFT_SIZE, end), ref.subarray(end - FFT_SIZE, end), rate, time);
        noise.push(frame.rms);
        if (gate.accept(frame, time, profile, noise.value, true)) { hits++; break; }
      }
    }
  }
  console.log('music holdout', mode, hits, '/', total);
}
