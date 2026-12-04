import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { recording } from './engine.mjs';
import {
  SOUND_SAMPLE_RATE as rate,
  SoundCommandGate,
  soundFrame,
  PlaybackEchoFilter,
} from '../../src/core/sound-recognition.ts';

export function readAudio(file) {
  const bytes = readFileSync(file);
  let format, channels, sr, bits;
  for (let i = 12; i + 8 <= bytes.length; ) {
    const start = i + 8,
      n = bytes.readUInt32LE(i + 4),
      chunk = bytes.toString('ascii', i, i + 4);
    if (start + n > bytes.length) throw Error('Invalid WAV chunk: ' + file);
    if (chunk === 'fmt ') {
      format = bytes.readUInt16LE(start);
      channels = bytes.readUInt16LE(start + 2);
      sr = bytes.readUInt32LE(start + 4);
      bits = bytes.readUInt16LE(start + 14);
    }
    if (chunk === 'data') {
      if (channels !== 1 || !((format === 1 && bits === 16) || (format === 3 && bits === 32)))
        throw Error('Expected mono PCM16/Float32: ' + file);
      const samples = Float32Array.from({ length: n / (bits / 8) }, (_, j) =>
        format === 1 ? bytes.readInt16LE(start + 2 * j) / 32768 : bytes.readFloatLE(start + 4 * j),
      );
      return { samples, sr };
    }
    i = start + n + (n % 2);
  }
  throw Error('Missing WAV data: ' + file);
}
export function spoken(file) {
  const { samples, sr } = readAudio(file),
    peak = samples.reduce((n, x) => Math.max(n, Math.abs(x)), 0);
  const offset = Math.floor(0.4 * rate),
    size = Math.floor((samples.length * rate) / sr);
  const pcm = new Float32Array(offset + size + Math.ceil(0.7 * rate));
  for (let i = 0; i < size; i++) {
    const pos = (i * sr) / rate,
      k = Math.floor(pos),
      frac = pos - k;
    pcm[offset + i] = (0.35 * ((1 - frac) * samples[k] + frac * (samples[k + 1] ?? 0))) / peak;
  }
  return recording(pcm, 0.006);
}
const metrics = ['baseline', 'mfcc', 'scattering'];
export async function spokenSuite(dir, engine, only, progress, recordings) {
  const speakers = readdirSync(dir)
    .flatMap((n) => /^0_(.+)_0\.wav$/.exec(n)?.slice(1) ?? [])
    .sort();
  if (speakers.length !== 6) throw Error('The FSDD benchmark requires recordings from six speakers');
  const digest = createHash('sha256');
  for (const name of readdirSync(dir)
    .filter((n) => /_(0|1|10|11|12|13|14)\.wav$/.test(n))
    .sort())
    digest.update(name).update(readFileSync(path.join(dir, name)));
  for (const file of [
    './corpus.mjs',
    './engine.mjs',
    './mfcc.mjs',
    './audio.ts',
    './backend/worker.py',
    '../../src/core/sound-recognition.ts',
    '../../src/core/sound-spectrum.ts',
  ]) {
    digest.update(readFileSync(new URL(file, import.meta.url)));
  }
  const protocolHash = digest.digest('hex');
  // A single replay uses the original fold thresholds from the complete report.
  const previous = path.join(recordings, 'reports/suite.json');
  let saved;
  if (only && existsSync(previous)) {
    const full = JSON.parse(readFileSync(previous, 'utf8'));
    if (full.results.fsdd?.baseline?.protocolHash === protocolHash) saved = full.results.fsdd;
  }
  const rows = [];
  for (const speaker of speakers) {
    progress('FSDD · ' + speaker);
    const cache = new Map();
    const get = (d, i) => {
      const file = d + '_' + speaker + '_' + i + '.wav';
      if (!cache.has(file)) cache.set(file, spoken(path.join(dir, file)));
      return cache.get(file);
    };
    for (const group of [
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8],
    ])
      for (let digit = 0; digit < 10; digit++)
        for (let i = 10; i < 15; i++) {
          const id = ['fsdd', speaker, group.join(''), digit, i].join('/');
          if (only && saved?.baseline?.thresholds && id !== only) continue;
          const query = get(digit, i);
          const bad = !query.sample || group.some((d) => !get(d, 0).sample || !get(d, 1).sample);
          for (const method of metrics) {
            if (bad) {
              rows.push({
                id,
                speaker,
                method,
                known: group.includes(digit),
                digit,
                top: null,
                confidence: 0,
                segment: true,
              });
              continue;
            }
            const ranks = [];
            for (const d of group) {
              const scores = await Promise.all(
                [0, 1].map(async (j) => (await engine.compare(method, get(d, j), query)).score),
              );
              ranks.push({ d, best: Math.min(...scores), worst: Math.max(...scores) });
            }
            ranks.sort((a, b) => a.best - b.best);
            const [first, second] = ranks;
            rows.push({
              id,
              speaker,
              method,
              known: group.includes(digit),
              top: first.best < second.best ? first.d : null,
              digit,
              confidence: first.worst ? second.best / first.worst : Infinity,
            });
          }
        }
  }
  if (only && !rows.some((r) => r.id === only)) throw Error('FSDD case not found ' + only);
  const report = {};
  for (const method of metrics) {
    const all = rows.filter((r) => r.method === method);
    const result = {
      protocolHash,
      segmentFailures: 0,
      known: 0,
      unknown: 0,
      top1: 0,
      correct: 0,
      wrong: 0,
      miss: 0,
      falseTriggers: 0,
      thresholds: {},
      failures: [],
    };
    for (const speaker of speakers) {
      const cutoff =
        saved?.[method]?.thresholds?.[speaker] ??
        Math.max(1, ...all.filter((r) => r.speaker !== speaker && !r.known).map((r) => r.confidence));
      result.thresholds[speaker] = cutoff;
      for (const r of all.filter((r) => r.speaker === speaker && (!only || r.id === only))) {
        if (r.segment) result.segmentFailures++;
        const hit = r.top !== null && r.confidence > cutoff;
        if (r.known) {
          result.known++;
          if (r.top === r.digit) result.top1++;
          if (hit && r.top === r.digit) result.correct++;
          else if (hit) result.wrong++;
          else result.miss++;
        } else {
          result.unknown++;
          if (hit) result.falseTriggers++;
        }
        if (r.known ? !hit || r.top !== r.digit : hit) result.failures.push(r.id);
      }
    }
    report[method] = result;
  }
  return report;
}
export async function instrumentSuite(dir, engine, only) {
  const report = {};
  for (const [group, names] of Object.entries({
    piano: ['C-major', 'C-minor', 'G-major'],
    objects: ['wood', 'click', 'clap'],
    rhythm: [2, 3, 4],
  })) {
    if (only && only.split('/')[0] !== group) continue;
    const takes = names.map((label) =>
      [0, 1, 2].map((i) => {
        const name = group === 'rhythm' ? 'wood' : label;
        const { samples } = readAudio(path.join(dir, name + '-' + i + '.wav'));
        if (group !== 'rhythm') return recording(samples, 0.006);
        const wood = recording(samples, 0.006);
        if (!wood.sample) return wood;
        const clip = wood.clip,
          start = Math.max(0, clip.findIndex((x) => Math.abs(x) > 0.01) - 32),
          out = new Float32Array(rate * 3);
        for (let n = 0; n < label; n++) {
          const offset = Math.floor((0.5 + n * [0.22, 0.26, 0.24][i]) * rate);
          for (let j = start; j < clip.length; j++) out[offset + j - start] += clip[j] * (1 - 0.07 * (n % 2));
        }
        return recording(out, 0.006);
      }),
    );
    const summary = {};
    for (const method of metrics) {
      let top1 = 0,
        total = 0;
      const failures = [];
      for (let g = 0; g < 3; g++)
        for (let i = 0; i < 3; i++) {
          const id = group + '/' + g + '/' + i;
          if (only?.includes('/') && only !== id) continue;
          if (!takes[g][i].sample || takes.some((t) => t.some((v, j) => j !== i && !v.sample))) {
            total++;
            failures.push(id);
            continue;
          }
          const ranks = [];
          for (let c = 0; c < 3; c++) {
            const ds = await Promise.all(
              takes[c]
                .filter((_, j) => j !== i)
                .map(async (t) => (await engine.compare(method, t, takes[g][i], 16384)).score),
            );
            ranks.push({ c, score: Math.min(...ds) });
          }
          ranks.sort((a, b) => a.score - b.score);
          total++;
          if (ranks[0].c === g && ranks[0].score < ranks[1].score) top1++;
          else failures.push(id);
        }
      summary[method] = { top1, total, failures };
    }
    report[group] = summary;
  }
  return report;
}

const tracks = [
  '03_BN1-129-Eb_comp_mic',
  '03_Funk1-97-C_solo_mic',
  '03_Rock2-142-D_comp_mic',
  '04_Jazz1-200-B_solo_mic',
  '05_Jazz3-150-C_comp_mic',
  '03_SS3-98-C_comp_mic',
  '05_Rock3-117-Bb_comp_mic',
];
export function guitar(dir, name) {
  const { samples, sr } = readAudio(path.join(dir, name + '.wav'));
  if (sr !== rate * 2) throw Error('Expected GuitarSet 44.1 kHz WAV');
  return Float32Array.from(
    { length: samples.length / 2 },
    (_, i) => (samples[2 * i] + samples[2 * i + 1]) / 2,
  );
}
export function backgroundSuite(dir, profile, pauseTake, only) {
  const reference = guitar(dir, '00_SS3-84-Bb_comp_mic');
  const result = { clips: 0, falseTriggers: 0, echoFalseTriggers: 0, failures: [], pauseContinue: [] };
  for (const name of only?.startsWith('playback') ? [] : tracks) {
    const track = guitar(dir, name);
    for (let t = 0; t + 1.15 < track.length / rate; t += 0.75) {
      const id = 'background/' + name + '/' + t;
      if (only?.includes('/') && only !== id) continue;
      const mic = new Float32Array(rate * 2.5),
        ref = new Float32Array(mic.length);
      const offset = Math.floor((t * rate) % (reference.length - mic.length));
      ref.set(reference.subarray(offset, offset + ref.length));
      mic.set(track.subarray(Math.floor(t * rate), Math.floor((t + 1.15) * rate)), Math.floor(0.45 * rate));
      const raw = new SoundCommandGate(),
        filtered = new SoundCommandGate(),
        echo = new PlaybackEchoFilter();
      raw.setWindow('paused');
      filtered.setWindow('playing');
      let rawHit = false,
        echoHit = false;
      for (let end = 2048; end <= mic.length; end += 512) {
        const window = mic.subarray(end - 2048, end),
          ms = (end * 1000) / rate;
        rawHit ||= !!raw.accept(soundFrame(window, rate), ms, profile, 0.006);
        const mixed = window.map((x, i) => {
          const j = end - 2048 + i - Math.floor(0.075 * rate);
          return x + 0.65 * (ref[j] ?? 0) + 0.11 * (ref[j - 94] ?? 0);
        });
        const frame = echo.frame(mixed, ref.subarray(end - 2048, end), rate);
        echoHit ||= !!filtered.accept(frame, ms, profile, 0.003, true);
      }
      result.clips++;
      result.falseTriggers += Number(rawHit);
      result.echoFalseTriggers += Number(echoHit);
      if (rawHit || echoHit) result.failures.push(id);
    }
  }
  if (!only || only === 'playback' || only === 'playback/pause-continue') {
    const gate = new SoundCommandGate(),
      echo = new PlaybackEchoFilter(),
      length = 10 * rate;
    const ref = reference.slice(0, length),
      mic = new Float32Array(length);
    const cue = pauseTake.clip;
    for (let i = 0; i < cue.length; i++) ref[2 * rate + i] += cue[i];
    for (let i = 0; i < length; i++) {
      const j = i - Math.round(0.075 * rate);
      mic[i] = 0.65 * (ref[j] ?? 0) + 0.11 * (ref[j - 94] ?? 0) + (cue[i - 4 * rate] ?? 0);
    }
    gate.setWindow('playing');
    let paused = false;
    for (let end = 2048; end <= length; end += 512) {
      const start = end - 2048,
        ms = (1000 * end) / rate;
      const frame = paused
        ? soundFrame(
            Float32Array.from({ length: 2048 }, (_, j) => cue[start + j - 7 * rate] ?? 0),
            rate,
          )
        : echo.frame(mic.subarray(start, end), ref.subarray(start, end), rate);
      if (gate.accept(frame, ms, profile, 0.003, !paused) === 'pause') {
        result.pauseContinue.push({ action: paused ? 'continue' : 'pause', ms: Math.round(ms) });
        if (paused) break;
        paused = true;
        gate.setWindow('paused');
      }
    }
  }
  return result;
}
