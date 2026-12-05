// Replays continuous microphone/reference WAVs through the product detector.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import ort from '../../../drill-wise/node_modules/onnxruntime-web/dist/ort.wasm.min.js';
import { FFT_SIZE, SOUND_HOP, NoiseTracker, PlaybackInputFilter, soundFrame } from '../../../drill-wise/src/core/sound-recognition.ts';
import { consistentTransientPair, matchTransient, transientDistance, TransientCapture } from '../../../drill-wise/src/core/transient-remote.ts';
import { inspectSound } from '../../../drill-wise/src/core/sound-model-inference.ts';

ort.env.wasm.numThreads = 1;
const model = await ort.InferenceSession.create(new Uint8Array(await readFile(new URL('../../../drill-wise/public/sound-remote/yamnet.onnx', import.meta.url))));
const vectors = new WeakMap();
function compareWithEmbedding(a, b) {
  const distance = transientDistance(a, b);
  const x = vectors.get(a), y = vectors.get(b);
  if (!Number.isFinite(distance) || !x || !y) return distance;
  let dot = 0, nx = 0, ny = 0;
  for (let i = 0; i < x.length; i++) {
    dot += x[i] * y[i];
    nx += x[i] ** 2;
    ny += y[i] ** 2;
  }
  return nx && ny ? 0.8 * distance + 0.2 * Math.sqrt(Math.max(0, 1 - dot / Math.sqrt(nx * ny))) : distance;
}
const actions = ['next', 'previous', 'pause'];

function decodeWave(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Expected RIFF WAVE');
  let format, samples;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const kind = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > bytes.length) throw new Error('Truncated WAV');
    if (kind === 'fmt ') format = [bytes.readUInt16LE(start), bytes.readUInt16LE(start + 2), bytes.readUInt32LE(start + 4), bytes.readUInt16LE(start + 14)];
    if (kind === 'data') samples = bytes.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (!format || !samples) throw new Error('Missing WAV data');
  const [encoding, stride, rate, bits] = format;
  if (!((encoding === 3 && bits === 32) || (encoding === 1 && bits === 16))) throw new Error('Expected float32 or PCM16 WAV');
  const step = bits / 8;
  return {
    rate, stride, samples: Float32Array.from({ length: samples.length / step }, (_, i) =>
      encoding === 3 ? samples.readFloatLE(i * step) : samples.readInt16LE(i * step) / 32768),
  };
}

async function capture(path, details) {
  const { samples, rate, stride } = decodeWave(await readFile(path));
  const segmenter = new TransientCapture(), filter = new PlaybackInputFilter(), noise = new NoiseTracker();
  const mic = new Float32Array(FFT_SIZE), ref = new Float32Array(FFT_SIZE);
  const results = [];
  const frames = details?.frames ?? Array.from({ length: Math.floor((samples.length / stride - FFT_SIZE) / SOUND_HOP) + 1 }, (_, i) => {
    const end = FFT_SIZE + i * SOUND_HOP;
    return [end * 1000 / rate, end, false, false, true];
  });
  let monitoring = false;
  for (const [time, end, hasRef, playing, active] of frames) {
    if (end < FFT_SIZE || end * stride > samples.length) continue;
    for (let i = 0; i < FFT_SIZE; i++) {
      const index = stride * (end - FFT_SIZE + i);
      mic[i] = samples[index];
      ref[i] = stride === 2 ? samples[index + 1] : 0;
    }
    if (!playing) filter.reset();
    const frame = playing ? filter.frame(mic, hasRef ? ref : undefined, rate, time) : soundFrame(mic, rate);
    noise.push(frame.rms);
    if (details?.type && !active) {
      if (monitoring) segmenter.reset();
      monitoring = false;
      continue;
    }
    monitoring = true;
    const center = (FFT_SIZE - SOUND_HOP) / 2;
    const event = segmenter.accept(frame, time, noise.value, frame.residual ?? mic.slice(center, center + SOUND_HOP), !!playing);
    if (event) {
      const inference = await inspectSound(model, event.pcm, rate);
      if (inference.embedding instanceof Float32Array) {
        const mean = new Float32Array(1024);
        for (const [i, x] of inference.embedding.entries()) mean[i % 1024] += x;
        vectors.set(event.take, mean);
      }
      results.push({ ...event, eligibility: inference.eligibility, at: time });
    }
  }
  return results;
}

const lab = process.argv[2] ?? 'artifacts/sound-lab';
const profile = {};
for (const action of actions) {
  const recordings = await Promise.all([1, 2].map(i => capture(join(lab, action + '-' + i + '.wav'))));
  profile[action] = consistentTransientPair(recordings.flatMap(takes => takes.filter(t => t.eligibility === 'eligible').map(t => t.take))) ?? [];
  console.log('enroll', action, JSON.stringify(recordings.map(takes => takes.map(t => [t.eligibility, t.take.onsets]))), profile[action].length);
  if (recordings[0][0] && recordings[1][0]) console.log('pair distance', transientDistance(recordings[0][0].take, recordings[1][0].take));
}
for (const action of actions) {
  const events = await capture(join(lab, action + '-test.wav'));
  console.log('held-out', action, events.map(event => ({
    onsets: event.take.onsets, qualification: event.eligibility,
    action: event.eligibility === 'eligible' ? matchTransient(event, profile) : null,
    withEmbedding: event.eligibility === 'eligible' ? matchTransient(event, profile, compareWithEmbedding) : null, captureMs: event.at - event.end,
  })));
}

const root = process.argv[3] ?? 'artifacts/sound-player';
const totals = {};
for (const session of await readdir(root, { withFileTypes: true })) {
  if (!session.isDirectory()) continue;
  const folder = join(root, session.name);
  const details = async name => JSON.parse(await readFile(join(folder, name, 'details.json'), 'utf8'));
  const fixtures = (await readdir(folder)).filter(name => /^trial-\d+$/.test(name));
  if (!fixtures.length) continue;
  const enrollment = await capture(join(folder, 'enrollment', 'wave.wav'), await details('enrollment'));
  const pair = consistentTransientPair(enrollment.filter(t => t.eligibility === 'eligible').map(t => t.take));
  for (const trial of fixtures) {
    const info = await details(trial);
    if (info.partial || (info.type !== 'control' && !['yes', 'no'].includes(info.cueReport))) continue;
    const key = info.type === 'quiet' ? 'quiet' : info.frames.some(frame => frame[2]) ? 'with reference' : 'without reference';
    const group = totals[key] ??= { positive: 0, hit: 0, wrong: 0, negative: 0, falseTriggers: 0, uncalibrated: 0, controlHours: 0, embeddingHit: 0, embeddingWrong: 0, embeddingFalse: 0 };
    const positive = info.cueReport === 'yes' && info.type !== 'control';
    group[positive ? 'positive' : 'negative']++;
    if (!pair || actions.some(action => action !== 'pause' && profile[action].length !== 2)) { group.uncalibrated++; continue; }
    const events = await capture(join(folder, trial, 'wave.wav'), info);
    const sessionProfile = { ...profile, pause: pair };
    for (const useEmbedding of [false, true]) {
      const distance = useEmbedding ? compareWithEmbedding : transientDistance;
      for (const event of events) {
        if (event.eligibility !== 'eligible') continue;
        const action = matchTransient(event, sessionProfile, distance);
        if (!action) continue;
        if (positive && event.start >= (info.prompt ?? -Infinity)) {
          group[action === 'pause' ? (useEmbedding ? 'embeddingHit' : 'hit') : (useEmbedding ? 'embeddingWrong' : 'wrong')]++;
        } else group[useEmbedding ? 'embeddingFalse' : 'falseTriggers']++;
        break;
      }
    }
    if (!positive) group.controlHours += info.frames.length * SOUND_HOP / 22050 / 3600;
  }
}
console.log(JSON.stringify(totals, null, 2));
const speechRoot = process.argv[4] ?? 'artifacts/sound-lab-data/fsdd';
const files = await readdir(speechRoot).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return [];
});
const outcomes = { eligible: 0, voice: 0, uncertain: 0 };
for (const name of files.filter(name => /^\d+_.+_0\.wav$/.test(name)).sort()) {
  const { samples, rate, stride } = decodeWave(await readFile(join(speechRoot, name)));
  if (stride !== 1) continue;
  const { eligibility } = await inspectSound(model, samples, rate);
  outcomes[eligibility]++;
}
console.log('spoken digit classifier only', outcomes);
await model.release();
