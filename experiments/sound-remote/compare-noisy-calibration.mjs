// Run from the project root with Node --experimental-transform-types.
// WAV corpus readers are shared with the sibling sound-remote benchmark.
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { readAudio } from '../../../drillwise-sound-remote-benchmark/scripts/sound-lab/corpus.mjs';
import { analyze } from '../../scripts/sound-player/analyze.mjs';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { corpus, guitarTrack, rms, sample, calibration, labTake, augmentedWaveforms } from './calibration-audio.mjs';

const { FFT_SIZE, SOUND_HOP, SOUND_SAMPLE_RATE: rate } = engine;
const mean = x => x.reduce((sum, v) => sum + v, 0) / x.length;

function learn(takes) {
  const copies = takes.map(({ pcm }, i) => augmentedWaveforms(pcm, i).map(sample));
  const noisy = copies.map(group => group.map(cue => cue.spectralShape));
  const centers = noisy.map(variants => variants[0].map((row, phase) => row.map((_, k) => {
    const levels = variants.map(v => v[phase][k]).sort((a, b) => a - b);
    return (levels[7] + levels[8]) / 2;
  })));
  const weights = centers[0].map((row, phase) => row.map((_, k) => {
    const reliability = takes.map(({ clean }, i) => {
      const target = clean.spectralShape[phase][k];
      const drift = mean(noisy[i].map(v => (v[phase][k] - target) ** 2));
      return target ** 2 / (target ** 2 + drift + 1);
    });
    return Math.sqrt(Math.min(...reliability));
  }));
  function project(cue, shape = cue.spectralShape) {
    return { ...cue, spectralShape: shape.map((row, p) => row.map((v, k) => Math.round(v * weights[p][k]))) };
  }
  // At each SNR select a whole noisy exemplar from each take. Exclude
  // copies whose stroke count changed, then choose the most representative.
  const pairs = [];
  for (let i = 0; i < noisy[0].length; i += 4) {
    const pair = copies.map((group, k) => {
      const count = engine.soundStrokeEvidence(takes[k].clean).onsets.length;
      const candidates = group.slice(i, i + 4).filter(cue => engine.soundStrokeEvidence(cue).onsets.length === count);
      return candidates.map(cue => ({ cue, cost: mean(candidates.map(other => engine.soundDistance(cue, other))) }))
        .sort((a, b) => a.cost - b.cost)[0]?.cue;
    });
    if (pair.every(Boolean) && engine.soundDistance(...pair) <= engine.SOUND_ACCEPT_DISTANCE) pairs.push(pair);
  }
  return { project, pairs, pause: takes.map(({ clean }, i) => project(clean, centers[i])) };
}

const directions = Object.fromEntries(['previous', 'next'].map(key => [key, [1, 2].map(i => labTake(key, i).clean)]));
function matchers(takes) {
  const model = learn(takes);
  const profile = { ...directions, pause: takes.map(t => t.clean) };
  const adapted = Object.fromEntries(Object.entries(profile).map(([k, samples]) =>
    [k, k === 'pause' ? model.pause : samples.map(s => model.project(s))]));
  const bySnr = model.pairs.map(pause => ({ ...profile, pause }));
  function match(cue, verified, compress, original, playing, mode) {
    const originalAction = original && engine.matchCommand(original, profile, verified, compress);
    if (originalAction && originalAction !== 'pause') return null;
    const action = engine.matchCommand(cue, profile, verified, compress);
    if (action || mode === 'baseline' || !verified || !playing || !cue.spectralShape) return action;
    if (mode === 'snr-templates') {
      return bySnr.some(p => engine.matchCommand(cue, p, verified, compress) === 'pause') ? 'pause' : null;
    }
    return engine.matchCommand(model.project(cue), adapted, verified, compress) === 'pause' ? 'pause' : null;
  }
  return { takes: profile.pause, match, retainedPairs: bySnr.length };
}

const modes = ['baseline', 'stable-bands', 'snr-templates'];
const sessions = 'artifacts/sound-player';
for (const name of readdirSync(sessions).sort()) {
  const dir = path.join(sessions, name);
  if (!existsSync(path.join(dir, 'trial-8/details.json'))) continue;
  const { match, retainedPairs } = matchers(calibration(dir));
  console.log('consistent SNR pairs', name.slice(0, 8), retainedPairs, '/ 4');
  for (const mode of modes) {
    const rows = await analyze(dir, engine, (cue, _takes, verified, compress, original, playing) =>
      match(cue, verified, compress, original, playing, mode) === 'pause' ? 'pause' : null);
    console.log('field', name.slice(0, 8), mode, rows.map(r => r.replay).join(' '));
  }
}

const holdout = guitarTrack('04_Jazz1-200-B_solo_mic');
const model = matchers([1, 2].map(i => labTake('pause', i)));
function replay(mic, ref, mode) {
  const gate = new engine.SoundCommandGate(), filter = new engine.PlaybackInputFilter(), noise = new engine.NoiseTracker();
  gate.setWindow('playing');
  for (let end = FFT_SIZE; end <= mic.length; end += SOUND_HOP) {
    const time = end * 1000 / rate;
    const frame = filter.frame(mic.subarray(end - FFT_SIZE, end), ref.subarray(end - FFT_SIZE, end), rate, time);
    noise.push(frame.rms);
    let start;
    const hit = gate.detect(frame, time, model.takes, noise.value, true, (cue, verified, compress, segment, _, original) => {
      const action = model.match(cue, verified, compress, original, true, mode);
      if (action === 'pause') start = segment.start;
      return action;
    });
    if (hit) return start;
  }
}

function evaluateMixes(mode, separateBackground) {
  const results = { pause: 0, earlyOrLate: 0, directionFalse: 0, musicFalse: 0, segmentedPause: 0, segmentedDirectionFalse: 0 };
  for (const action of ['pause', 'previous', 'next']) {
    const { pcm, first, wave } = labTake(action, 'test');
    for (const offset of [0, 3, 6, 9]) for (const snr of [-6, 0, 6, 12]) {
      const ref = holdout.subarray(offset * rate, offset * rate + wave.length);
      if (ref.length !== wave.length) throw Error('Holdout music too short');
      const delayed = Float32Array.from(ref, (_, i) => ref[i - 1654] ?? 0);
      const gain = rms(pcm) * 10 ** (-snr / 20) / rms(delayed.subarray(first, first + pcm.length));
      const playback = separateBackground ? independentPlayback(offset, wave.length) : ref;
      const background = delayed.map((x, i) => gain * x + (separateBackground ? .1 * (playback[i - 1654] ?? 0) : 0));
      const mic = wave.map((x, i) => x + background[i]);
      // Known segment boundaries isolate matching quality from onset detection.
      const crop = sample(mic.subarray(first, first + pcm.length));
      if (model.match(crop, true, true, null, true, mode) === 'pause') {
        results[action === 'pause' ? 'segmentedPause' : 'segmentedDirectionFalse']++;
      }
      const start = replay(mic, playback, mode);
      if (start !== undefined) {
        if (action !== 'pause') results.directionFalse++;
        else if (start >= first * 1000 / rate - 100 && start <= (first + pcm.length) * 1000 / rate) results.pause++;
        else results.earlyOrLate++;
      }
      if (action === 'pause' && replay(background, playback, mode) !== undefined) results.musicFalse++;
    }
  }
  console.log(separateBackground ? 'independent interference' : 'speaker echo', mode, results);
}

const otherMusic = guitarTrack('05_BN3-119-G_solo_mic');
function independentPlayback(offset, length) {
  const start = offset * rate;
  if (start + length > otherMusic.length) throw Error('Incomplete second holdout track');
  return otherMusic.subarray(start, start + length);
}
for (const separateBackground of [false, true]) {
  for (const mode of modes) evaluateMixes(mode, separateBackground);
}

function* distractors() {
  for (const name of ['03_Funk1-97-C_solo_mic', '05_Jazz3-150-C_comp_mic']) {
    const track = guitarTrack(name);
    for (let t = 0; t + 1.15 < track.length / rate; t += .75) {
      const mic = new Float32Array(3.4 * rate);
      mic.set(track.subarray(Math.floor(t * rate), Math.floor((t + 1.15) * rate)), rate);
      yield mic;
    }
  }
  for (const name of readdirSync(path.join(corpus, 'instruments')).filter(n => n.endsWith('.wav')).sort()) {
    yield readAudio(path.join(corpus, 'instruments', name)).samples;
  }
  for (const name of readdirSync(path.join(corpus, 'fsdd')).filter(n => /_(jackson|george)_0\.wav$/.test(n)).sort()) {
    const { samples, sr } = readAudio(path.join(corpus, 'fsdd', name));
    const mic = new Float32Array(4 * rate);
    mic.set(Float32Array.from({ length: Math.floor(samples.length * rate / sr) },
      (_, i) => .25 * samples[Math.floor(i * sr / rate)]), rate);
    yield mic;
  }
}

for (const mode of modes) {
  let count = 0, hits = 0;
  for (const mic of distractors()) {
    const start = (count++ % 8) * rate;
    const ref = holdout.subarray(start, start + mic.length);
    if (ref.length !== mic.length) throw Error('Incomplete reference for distractor');
    if (replay(mic, ref, mode) !== undefined) hits++;
  }
  console.log('distractors', mode, hits, '/', count);
}
