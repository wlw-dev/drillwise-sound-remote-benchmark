import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchCommand, SOUND_ACTIONS, SOUND_HOP, SOUND_SAMPLE_RATE, soundStrokeEvidence } from '../../src/core/sound-recognition.ts';
import { decodeWav, replay } from './audio.ts';
import { calibrate, keyOf, labels, slots } from './calibration.ts';

const directory = process.argv[2] || process.env.DRILLWISE_SOUND_LAB_DIR || fileURLToPath(new URL('../../artifacts/sound-lab/', import.meta.url));
const takes = {};
for (const action of SOUND_ACTIONS) {
  for (const slot of slots) {
    const key = keyOf(action, slot);
    try {
      const wav = await readFile(path.join(directory, key));
      const take = replay(decodeWav(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)));
      takes[key] = take;
      if (!take.sample) { console.log(key, take.issue); continue; }
      const { onsets, strengths, envelopeCount } = soundStrokeEvidence(take.sample);
      const times = onsets.map(i => Math.round(i * SOUND_HOP * 1000 / SOUND_SAMPLE_RATE));
      console.log(key, 'onsets', onsets.length, 'envelope peaks', envelopeCount, 'onset times (ms)', times, 'relative strengths', strengths.map(n => +n.toFixed(2)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
const { profile, messages, comparable } = calibrate(takes);
for (const line of messages) console.log(line);
if (!Object.keys(takes).length) console.log('No recordings yet. Run npm run sound:lab and record a take in the browser.');
if (comparable) {
  for (const action of SOUND_ACTIONS) {
    const key = keyOf(action, 'test'), sample = takes[key]?.sample;
    if (!sample) continue;
    const result = matchCommand(sample, profile);
    console.log(key, 'expected', labels[action], 'actual', result ? labels[result] : 'No match');
  }
}

// Rotate the held-out slot for every action. Count rejected calibration folds
// separately so a failed enrollment cannot inflate the recognition rate.
if (SOUND_ACTIONS.every(action => slots.every(slot => takes[keyOf(action, slot)]?.sample))) {
  let correct = 0, wrong = 0, missed = 0, rejected = 0;
  for (const held of slots) {
    const training = {};
    for (const action of SOUND_ACTIONS) {
      const rest = slots.filter(slot => slot !== held);
      training[keyOf(action, '1')] = takes[keyOf(action, rest[0])];
      training[keyOf(action, '2')] = takes[keyOf(action, rest[1])];
    }
    const fold = calibrate(training);
    if (!fold.ready) { rejected++; continue; }
    for (const action of SOUND_ACTIONS) {
      const hit = matchCommand(takes[keyOf(action, held)].sample, fold.profile);
      if (hit === action) correct++;
      else if (hit) wrong++;
      else missed++;
    }
  }
  console.log('Leave-one-out validation over 3 folds · Rejected calibration folds', rejected, '· Correct', correct, '· Wrong actions', wrong, '· Misses', missed);
}
