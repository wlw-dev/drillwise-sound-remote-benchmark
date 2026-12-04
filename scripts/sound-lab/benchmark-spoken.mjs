// Node 24: pass the recordings/ directory from Free Spoken Digit Dataset.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  conflictingCommand, FFT_SIZE, matchCommand, SOUND_ACCEPT_DISTANCE, SOUND_ACTIONS, SOUND_HOP,
  SOUND_SAMPLE_RATE, SoundCapture, soundDistance, soundFrame,
} from '../../src/core/sound-recognition.ts';

const directory = process.argv[2];
if (!directory) throw Error('Pass the FSDD recordings directory.');
const speakers = [...new Set(readdirSync(directory).flatMap(name => {
  const match = /^0_(.+)_0\.wav$/.exec(name);
  return match ? [match[1]] : [];
}))].sort();
if (!speakers.length) throw Error('No FSDD recordings found.');

function captureRecording(filename) {
  const file = readFileSync(join(directory, filename));
  if (file.toString('ascii', 8, 12) !== 'WAVE' || file.readUInt16LE(20) !== 1 ||
      file.readUInt16LE(22) !== 1 || file.readUInt16LE(34) !== 16) throw Error('Expected mono PCM16 WAV: ' + filename);
  const data = file.indexOf('data', 36);
  if (data === -1) throw Error('Missing WAV data: ' + filename);
  const sourceRate = file.readUInt32LE(24), size = file.readUInt32LE(data + 4) / 2;
  const source = Array.from({ length: size }, (_, i) => file.readInt16LE(data + 8 + 2 * i));
  const peak = source.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  if (!peak) return null;
  const length = Math.floor(size * SOUND_SAMPLE_RATE / sourceRate), offset = Math.floor(0.4 * SOUND_SAMPLE_RATE);
  const pcm = new Float32Array(offset + length + Math.ceil(0.7 * SOUND_SAMPLE_RATE));
  for (let i = 0; i < length; i++) {
    const position = i * sourceRate / SOUND_SAMPLE_RATE, k = Math.floor(position), fraction = position - k;
    pcm[offset + i] = 0.35 * ((1 - fraction) * source[k] + fraction * (source[k + 1] ?? 0)) / peak;
  }
  const capture = new SoundCapture();
  let found = null;
  for (let end = FFT_SIZE; end <= pcm.length; end += SOUND_HOP) {
    const frame = soundFrame(pcm.subarray(end - FFT_SIZE, end), SOUND_SAMPLE_RATE);
    const sample = capture.accept(frame, end * 1000 / SOUND_SAMPLE_RATE, 0.006);
    if (!sample) continue;
    if (found) return null;
    found = sample;
  }
  return found;
}

const counts = { profiles: 0, calibrated: 0, known: 0, correct: 0, wrongAction: 0, unknown: 0, falseTriggers: 0 };
for (const speaker of speakers) {
  const cache = new Map();
  const take = (digit, index) => {
    const file = digit + '_' + speaker + '_' + index + '.wav';
    if (!cache.has(file)) cache.set(file, captureRecording(file));
    return cache.get(file);
  };
  for (const digits of [[0, 1, 2], [3, 4, 5], [6, 7, 8]]) {
    counts.profiles++;
    const profile = Object.fromEntries(SOUND_ACTIONS.map((action, i) => [action, [take(digits[i], 0), take(digits[i], 1)]]));
    if (Object.values(profile).some(pair => pair.includes(null) || soundDistance(...pair) > SOUND_ACCEPT_DISTANCE)) continue;
    if (SOUND_ACTIONS.some(action => conflictingCommand(profile[action], profile, action))) continue;
    counts.calibrated++;
    for (let digit = 0; digit <= 9; digit++) {
      for (let index = 10; index <= 14; index++) {
        const sample = take(digit, index), result = sample && matchCommand(sample, profile);
        const expected = SOUND_ACTIONS[digits.indexOf(digit)];
        if (expected) {
          counts.known++;
          if (result === expected) counts.correct++;
          else if (result) counts.wrongAction++;
        } else {
          counts.unknown++;
          if (result) counts.falseTriggers++;
        }
      }
    }
  }
}
console.log(JSON.stringify({ speakers, ...counts }, null, 2));
