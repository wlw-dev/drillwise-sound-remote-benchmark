// Run from the plugin root. Pass the previous checkout's sound-recognition.ts.
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readAudio } from '../../../drillwise-sound-remote-benchmark/scripts/sound-lab/corpus.mjs';
import * as current from '../../../drill-wise/src/core/sound-recognition.ts';

if (!process.argv[2]) throw Error('Pass the baseline sound-recognition.ts path');
const baseline = await import(pathToFileURL(resolve(process.argv[2])).href);
const dir = 'artifacts/sound-lab-data/fsdd';
const speakers = readdirSync(dir).flatMap(name => /^0_(.+)_0\.wav$/.exec(name)?.slice(1) ?? []);
if (speakers.length !== 6) throw Error('Expected all six FSDD speakers');

function capture(file) {
  const { samples, sr } = readAudio(file);
  const rate = current.SOUND_SAMPLE_RATE;
  const peak = samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  const offset = Math.floor(0.4 * rate);
  const length = Math.floor(samples.length * rate / sr);
  const pcm = new Float32Array(offset + length + Math.ceil(0.7 * rate));
  for (let i = 0; i < length; i++) {
    const pos = i * sr / rate, k = Math.floor(pos), fraction = pos - k;
    pcm[offset + i] = 0.35 * ((1 - fraction) * samples[k] + fraction * (samples[k + 1] ?? 0)) / peak;
  }
  const segment = new current.SoundCapture();
  for (let end = current.FFT_SIZE; end <= pcm.length; end += current.SOUND_HOP) {
    const frame = current.soundFrame(pcm.subarray(end - current.FFT_SIZE, end), rate);
    const take = segment.accept(frame, end * 1000 / rate, 0.006);
    if (take) return take;
  }
}

const pairs = { eligible: 0, before: 0, after: 0, newlyAccepted: 0, newlyRejected: 0 };
const duplicates = { eligible: 0, before: 0, after: 0 };
const heldOut = { correct: 0, wrongAction: 0, missed: 0, unknown: 0, falseTriggers: 0 };
for (const speaker of speakers) {
  const recordings = Array.from({ length: 10 }, (_, digit) => [0, 1, 10, 11, 12, 13, 14].map(
    take => capture(dir + '/' + digit + '_' + speaker + '_' + take + '.wav')));
  for (let i = 0; i < 10; i++) {
    for (let j = i; j < 10; j++) {
      const a = recordings[i].slice(0, 2);
      const b = i === j ? recordings[i].slice(2, 4) : recordings[j].slice(0, 2);
      if (![a, b].every(pair => pair.every(Boolean) && current.acceptsEnrollmentTake(...pair))) continue;
      const counts = i === j ? duplicates : pairs;
      const before = !baseline.soundConflictReason(a, b);
      const after = !current.soundConflictReason(a, b);
      counts.eligible++;
      if (before) counts.before++;
      if (after) counts.after++;
      if (i === j) continue;
      if (before && !after) pairs.newlyRejected++;
      if (before || !after) continue;
      pairs.newlyAccepted++;
      const profile = { next: a, previous: b, pause: [] };
      for (const [digit, takes] of recordings.entries()) {
        for (const take of takes.slice(2)) {
          const action = take && current.matchCommand(take, profile);
          if (digit === i || digit === j) {
            if (action === (digit === i ? 'next' : 'previous')) heldOut.correct++;
            else if (action) heldOut.wrongAction++;
            else heldOut.missed++;
          } else {
            heldOut.unknown++;
            if (action) heldOut.falseTriggers++;
          }
        }
      }
    }
  }
}
console.log({ pairs, duplicates, heldOut });
