// Run from the project root with Node --experimental-transform-types.
// WAV corpus readers are shared with the sibling sound-remote benchmark.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { guitar, readAudio } from '../../../drillwise-sound-remote-benchmark/scripts/sound-lab/corpus.mjs';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { sampleFromFrames } from '../../../drill-wise/src/core/sound-continuation.ts';

const { FFT_SIZE, SOUND_HOP, SOUND_SAMPLE_RATE: rate } = engine;
const corpus = 'artifacts/sound-lab-data';
const guitarTrack = name => guitar(path.join(corpus, 'guitar'), name);
const readJSON = file => JSON.parse(readFileSync(file, 'utf8'));
const rms = x => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
const trainingMusic = ['03_BN1-129-Eb_comp_mic', '05_Rock3-117-Bb_comp_mic'].map(guitarTrack);

function sample(pcm) {
  const frames = [];
  for (let end = FFT_SIZE; end <= pcm.length; end += SOUND_HOP) {
    frames.push(engine.soundFrame(pcm.subarray(end - FFT_SIZE, end), rate));
  }
  return sampleFromFrames(frames);
}

function calibration(session) {
  const dir = path.join(session, 'enrollment');
  const { frames, segments } = readJSON(path.join(dir, 'details.json'));
  const wav = readFileSync(path.join(dir, 'wave.wav'));
  const accepted = segments.filter(s => s.accepted);
  return accepted.map(({ start, end, sample: clean }) => {
    const first = frames.find(f => f[0] === start)[1] - FFT_SIZE;
    const last = frames.find(f => f[0] === end)[1];
    const pcm = Float32Array.from({ length: last - first }, (_, i) => wav.readFloatLE(44 + 8 * (first + i)));
    return { pcm, clean };
  });
}

function labTake(action, id) {
  const { samples: wave } = readAudio('artifacts/sound-lab/' + action + '-' + id + '.wav');
  const capture = new engine.SoundCapture();
  for (let end = FFT_SIZE; end <= wave.length; end += SOUND_HOP) {
    const clean = capture.accept(engine.soundFrame(wave.subarray(end - FFT_SIZE, end), rate), end * 1000 / rate, .006);
    if (clean) {
      const { start, end: stop } = capture.lastSegment;
      const first = Math.round(start * rate / 1000) - FFT_SIZE;
      return { wave, clean, first, pcm: wave.subarray(first, Math.round(stop * rate / 1000)) };
    }
  }
  throw Error('Missing cue: ' + action + '-' + id);
}

// Learn only from enrollment and dedicated backgrounds. Use independent noise
// per take and fixed seeds so a rerun makes exactly the same training pairs.
function augmentedWaveforms(pcm, index) {
  let seed = 1009 + index;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x80000000 - 1;
  };
  const result = [];
  for (const snr of [-6, 0, 6, 12]) {
    let low = 0;
    const backgrounds = [Float32Array.from(pcm, random), Float32Array.from(pcm, () => low = .96 * low + .04 * random())];
    for (const track of trainingMusic) {
      const offset = Math.floor((random() + 1) / 2 * (track.length - pcm.length));
      backgrounds.push(track.subarray(offset, offset + pcm.length));
    }
    for (const bg of backgrounds) {
      const gain = rms(pcm) * 10 ** (-snr / 20) / Math.max(1e-9, rms(bg));
      result.push(pcm.map((v, i) => v + gain * bg[i]));
    }
  }
  return result;
}

export { corpus, guitarTrack, rms, sample, calibration, labTake, augmentedWaveforms };
