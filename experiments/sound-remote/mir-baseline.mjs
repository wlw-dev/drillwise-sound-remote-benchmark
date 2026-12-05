// Emit the first actual production decision in each recorded trial.
import { readdirSync, existsSync } from 'node:fs';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { analyze } from '../../scripts/sound-player/analyze.mjs';
import { labTake } from './calibration-audio.mjs';

const directions = Object.fromEntries(['previous', 'next'].map(k => [k, [1, 2].map(i => labTake(k, i).clean)]));
const sessions = {};
const collectCandidates = process.argv.includes('--candidates');
for (const name of readdirSync('artifacts/sound-player').sort()) {
  const dir = 'artifacts/sound-player/' + name;
  if (!existsSync(dir + '/trial-8/details.json') &&
      !(process.argv.includes('--partial') && existsSync(dir + '/trial-3/details.json'))) continue;
  const hits = sessions[name] = {};
  const candidates = {};
  class Gate extends engine.SoundCommandGate {
    setWindow(id, carry) { super.setWindow(id, carry); this.trial = id; }
    detect(frame, time, takes, floor, playing, identify) {
      let start;
      const result = super.detect(frame, time, takes, floor, playing, (...args) => {
        const ok = identify(...args);
        if (ok) {
          start = args[3].start;
          if (collectCandidates && playing && ['filtered', 'microphone'].includes(args[4]) && engine.soundStrokeEvidence(args[0]).onsets.length === 2) {
            (candidates[this.trial] ??= []).push([time, start, args[3].end]);
          }
        }
        return ok;
      });
      if (result) hits[this.trial] = [time, start];
      return result;
    }
  }
  await analyze(dir, { ...engine, SoundCommandGate: Gate }, (cue, takes, verify, compress, original) => {
    const profile = { ...directions, pause: takes };
    const raw = original && engine.matchCommand(original, profile, verify, compress);
    if (raw && raw !== 'pause') return null;
    return engine.matchCommand(cue, profile, verify, compress) === 'pause' ? 'pause' : null;
  });
  if (collectCandidates) sessions[name] = { hits, candidates };
}
console.log(JSON.stringify(sessions));
