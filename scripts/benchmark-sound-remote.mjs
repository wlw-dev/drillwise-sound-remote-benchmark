// Node 24: node --experimental-transform-types scripts/benchmark-sound-remote.mjs <GuitarSet mono-mic directory> [ESC-50 audio directory]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conflictsWithCommand, PlaybackEchoFilter, SOUND_ACCEPT_DISTANCE, SoundCapture, SoundCommandGate, soundDistance, soundFrame } from '../src/core/sound-recognition.ts';

const directory = process.argv[2];
if (!directory) throw new Error('Supply the directory containing the GuitarSet mono microphone WAV files.');
const rate = 22050;
const requested = process.argv[4];
const single = requested?.includes('/');
const selected = id => !requested || requested === 'guitar' || requested === id;

// GuitarSet supplies mono 16-bit PCM at 44100 Hz. Read the data chunk and
// average pairs of samples so the evaluator and worklet have the same hop.
function recording(name, folder = directory) {
  const bytes = readFileSync(join(folder, name));
  for (let i = 12; i + 8 <= bytes.length;) {
    const type = bytes.toString('ascii', i, i + 4), length = bytes.readUInt32LE(i + 4), start = i + 8;
    if (type === 'fmt ' && (bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 2) !== 1
      || bytes.readUInt32LE(start + 4) !== rate * 2 || bytes.readUInt16LE(start + 14) !== 16)) throw new Error('Unexpected recording format: ' + name);
    if (type === 'data') {
      return Float32Array.from({ length: Math.floor(length / 4) }, (_, j) =>
        (bytes.readInt16LE(start + j * 4) + bytes.readInt16LE(start + j * 4 + 2)) / 65536);
    }
    i = start + length + (length % 2);
  }
  throw new Error('Missing PCM data: ' + name);
}

const guitar = recording('00_SS3-84-Bb_comp_mic.wav');
// Annotated three-string attacks with the same pitches. Assemble each cue
// with a short fade to emulate muting and preserve the original attack.
function strums(times, gap, gain = 1, secondGain = 0.85) {
  const pcm = new Float32Array(rate * 3);
  for (const [stroke, time] of times.entries()) {
    const start = Math.floor((0.45 + stroke * gap) * rate), offset = Math.floor((time - 0.016) * rate);
    const slice = guitar.subarray(offset, offset + Math.floor(rate * 0.225));
    const rms = Math.sqrt(slice.reduce((total, x) => total + x * x, 0) / slice.length);
    for (let i = 0; i < slice.length; i++) {
      const fade = Math.min(1, i / (rate * 0.006), (slice.length - i) / (rate * 0.025));
      pcm[start + i] += gain * (stroke % 2 ? secondGain : 1) * fade * slice[i] * 0.1 / rms;
    }
  }
  return pcm;
}

function pauseTone(start) {
  const pcm = new Float32Array(rate * 2);
  for (let i = 0; i < rate * 0.12; i++) pcm[Math.floor(start * rate) + i] = 0.3 * Math.exp(-i / rate / 0.04) * Math.sin(2 * Math.PI * 2100 * i / rate);
  return pcm;
}

function* frames(pcm) {
  for (let end = 2048; end <= pcm.length; end += 512) {
    yield [soundFrame(pcm.subarray(end - 2048, end), rate), 1000 * end / rate];
  }
}

function take(pcm) {
  const capture = new SoundCapture();
  for (const [frame, time] of frames(pcm)) {
    const sample = capture.accept(frame, time, 0.006);
    if (sample) return sample;
  }
  throw new Error('Calibration cue was not captured.');
}

const profile = { next: [], previous: [], pause: [] };
function enroll(action, a, b, target = profile) {
  const takes = [take(a), take(b)];
  if (soundDistance(...takes) > SOUND_ACCEPT_DISTANCE || conflictsWithCommand(takes, target, action)) throw new Error('Calibration rejected: ' + action);
  target[action] = takes;
}
for (const [count, action] of [[2, 'previous'], [3, 'next']]) {
  enroll(action, strums(Array(count).fill(0.684), 0.27), strums(Array(count).fill(2.193), 0.3));
}
enroll('pause', pauseTone(0.45), pauseTone(0.49));

function recognize(pcm, commands = profile) {
  const gate = new SoundCommandGate();
  gate.setWindow('paused');
  for (const [frame, time] of frames(pcm)) {
    const action = gate.accept(frame, time, commands, 0.006);
    if (action) return action;
  }
  return null;
}

const results = { correct: 0, missed: 0, wrongAction: 0, failures: [] };
const performances = [17.891, 19.350, 23.612];
// The same two strokes performed at a similar tempo, including a weak second
// stroke. Only compare pairs that individually pass the two-take check.
const doubleTakes = [];
for (const attack of !single || requested.startsWith('guitar/duplicate/') ? [0.684, 2.193, ...performances] : []) {
  for (const gap of [0.26, 0.28, 0.30, 0.32]) {
    for (const accent of [0.24, 0.36, 0.55, 0.82, 1.12, 1.4]) {
      const pair = [take(strums([attack, attack], gap, 1, accent)), take(strums([attack, attack], gap + 0.008, 0.88, accent + 0.04))];
      if (soundDistance(...pair) <= SOUND_ACCEPT_DISTANCE) doubleTakes.push(pair);
    }
  }
}
const duplicateStrums = { pairs: 0, accepted: 0 };
for (const [i, previous] of doubleTakes.entries()) {
  for (let j = i + 1; j < doubleTakes.length; j++) {
    const id = 'guitar/duplicate/' + i + '/' + j;
    if (!selected(id)) continue;
    const next = doubleTakes[j];
    duplicateStrums.pairs++;
    if (!conflictsWithCommand(next, { previous, next: [], pause: [] }, 'next')) { duplicateStrums.accepted++; results.failures.push(id); }
  }
}
for (let shift = 0; shift < performances.length; shift++) {
  const order = [...performances.slice(shift), ...performances.slice(0, shift)];
  for (const gap of [0.245, 0.280, 0.315]) {
    for (const [count, expected] of [[2, 'previous'], [3, 'next']]) {
      const id = ['guitar', 'strum', shift, gap, count].join('/');
      if (!selected(id)) continue;
      const action = recognize(strums(order.slice(0, count), gap, 0.9));
      if (!action) results.missed++;
      else if (action === expected) results.correct++;
      else results.wrongAction++;
      if (action !== expected) results.failures.push(id);
    }
  }
}

// Held-out recordings. Pad each excerpt with silence to let the detector arm
// and finish even when the original performance was continuous.
function backgroundTrial(commands) {
  let backgroundClips = 0, falseTriggers = 0;
  for (const file of ['03_SS3-98-C_comp_mic.wav', '05_Rock3-117-Bb_comp_mic.wav']) {
    const track = recording(file);
    for (let t = 0; t + 1.15 < track.length / rate; t += 0.75) {
      const pcm = new Float32Array(rate * 2.5);
      pcm.set(track.subarray(Math.floor(t * rate), Math.floor((t + 1.15) * rate)), Math.floor(0.45 * rate));
      backgroundClips++;
      if (recognize(pcm, commands)) falseTriggers++;
    }
  }
  return { backgroundClips, falseTriggers };
}
// Put the pause sound into the lesson first, then independently into the
// microphone. Compare both recognition paths with identical thresholds.
function playbackTrial(pauseClip, commands) {
  const reference = guitar.slice(0, rate * 10);
  for (let i = 0; i < pauseClip.length; i++) reference[rate * 4 + i] += pauseClip[i];
  const playback = [];
  for (const delayMs of [0, 75, 159]) {
    const mic = new Float32Array(reference.length);
    for (let i = 0; i < mic.length; i++) {
      const source = i - Math.round(delayMs * rate / 1000);
      mic[i] = 0.65 * (reference[source] ?? 0) + 0.2 * (reference[source - 114] ?? 0) - 0.08 * (reference[source - 280] ?? 0)
        + (pauseClip[i - 7 * rate] ?? 0);
    }
    const echo = new PlaybackEchoFilter(), clean = new SoundCommandGate(), raw = new SoundCommandGate();
    clean.setWindow('playing'); raw.setWindow('playing');
    const cleanedHitsMs = [], rawHitsMs = [];
    let before = 0, after = 0, processingMs = 0;
    for (let end = 2048; end < mic.length; end += 512) {
      const input = mic.subarray(end - 2048, end), t = 1000 * end / rate, original = soundFrame(input, rate);
      const start = performance.now();
      const frame = echo.frame(input, reference.subarray(end - 2048, end), rate);
      processingMs += performance.now() - start;
      if (t > 2000 && t < 4000) { before += original.rms ** 2; after += frame.rms ** 2; }
      if (clean.accept(frame, t, commands, 0.006, true)) cleanedHitsMs.push(Math.round(t));
      if (raw.accept(original, t, commands, 0.006, true)) rawHitsMs.push(Math.round(t));
    }
    playback.push({ delayMs, attenuationDb: Math.round(10 * Math.log10(before / after)), processingMs: Math.round(processingMs), cleanedHitsMs, rawHitsMs });
  }
  return playback;
}

if (single) {
  if (duplicateStrums.pairs + results.correct + results.missed + results.wrongAction !== 1) throw Error('找不到单例 ' + requested);
  console.log(JSON.stringify({ ...results, duplicateStrums }, null, 2));
  process.exit(0);
}
const singleStrum = { ...profile, pause: [] };
enroll('pause', strums([0.684], 0.27), strums([2.193], 0.30), singleStrum);
const localStrum = strums([17.891], 0.27).subarray(Math.floor(rate * 0.45), Math.floor(rate * 0.8));
const playback = { tone: playbackTrial(pauseTone(0), profile), strum: playbackTrial(localStrum, singleStrum) };
// Optional ESC-50 wood-knock trial. Use the first impacts to enroll and
// other impacts in the same recording for playback with unseen guitar takes.
function woodKnockTrial(folder) {
  const wood = recording('1-101336-A-30.wav', folder);
  function twoKnocks(times, gap, gain) {
    const pcm = new Float32Array(rate * 2);
    for (const [i, time] of times.entries()) {
      const clip = wood.subarray(Math.floor((time - 0.012) * rate), Math.floor((time + 0.145) * rate));
      const peak = Math.max(...clip.map(Math.abs));
      const start = Math.floor((0.45 + i * gap) * rate);
      for (let j = 0; j < clip.length; j++) pcm[start + j] += gain * 0.42 * clip[j] / peak * Math.min(1, (clip.length - j) / 220);
    }
    return pcm;
  }
  const commands = { next: [], previous: [], pause: [] };
  enroll('next', strums([0.684, 0.684], 0.28), strums([2.193, 2.193], 0.28), commands);
  commands.previous = profile.next;
  enroll('pause', twoKnocks([0.08, 0.26], 0.28, 1), twoKnocks([0.26, 0.08], 0.28, 0.85), commands);
  const taps = [0.45, 0.63, 1.8, 2.0].map(t => recognize(twoKnocks([t, t], 0.285, 0.9), commands));
  const strummed = performances.map(t => recognize(strums([t, t], 0.28), commands));
  const pauseClip = twoKnocks([0.45, 0.63], 0.285, 0.9).subarray(Math.floor(0.43 * rate), Math.floor(0.95 * rate));
  return { taps, strummed, ...backgroundTrial(commands), playback: playbackTrial(pauseClip, commands) };
}
const woodKnocks = process.argv[3] ? woodKnockTrial(process.argv[3]) : undefined;
console.log(JSON.stringify({ ...results, ...backgroundTrial(profile), duplicateStrums, woodKnocks, playback }, null, 2));
