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
      console.log(key, '起音', onsets.length, '下，音量起伏', envelopeCount, '次，起音时间(ms)', times, '相对强度', strengths.map(n => +n.toFixed(2)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
const { profile, messages, comparable } = calibrate(takes);
for (const line of messages) console.log(line);
if (!Object.keys(takes).length) console.log('还没有录音。运行 npm run sound:lab 后在页面录制。');
if (comparable) {
  for (const action of SOUND_ACTIONS) {
    const key = keyOf(action, 'test'), sample = takes[key]?.sample;
    if (!sample) continue;
    const result = matchCommand(sample, profile);
    console.log(key, '期望', labels[action], '实际', result ? labels[result] : '未匹配');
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
  console.log('轮流留一遍验证，3 轮中有', rejected, '轮校准被拒。其余试录正确', correct, '段，错触', wrong, '段，漏识', missed, '段。');
}
