// Replay the same microphone/reference frames through two playback segmenters.
import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import * as engine from '../../../drill-wise/src/core/sound-recognition.ts';
import { sampleFromFrames } from '../../../drill-wise/src/core/sound-continuation.ts';
import { analyze } from '../../scripts/sound-player/analyze.mjs';

const { SOUND_HOP, SOUND_SAMPLE_RATE: rate } = engine;
export class FixedEndpointGate extends engine.SoundCommandGate {
  window;
  fired = false;
  frames = [];
  starts = [];
  flux = [];
  previous;
  last = -Infinity;
  source;

  setWindow(id, carry) {
    super.setWindow(id, carry);
    if (id !== this.window) {
      this.window = id;
      this.fired = false;
      this.clear();
    }
  }
  clear() {
    this.frames = [];
    this.starts = [];
    this.flux = [];
    this.previous = undefined;
    this.last = -Infinity;
  }
  detect(frame, time, takes, floor, playing, identify) {
    if (!playing) return super.detect(frame, time, takes, floor, playing, identify);
    if (!this.window || this.fired) return null;
    const position = frame.direct?.playback;
    if (time - this.last > 180 || time <= this.last || this.source !== position?.history) this.clear();
    this.last = time;
    this.source = position?.history;
    const mic = frame.direct?.unmasked ?? frame;
    // Positive spectral flux above approximately 1 kHz, using the same FFT
    // and pitch bands as production. Estimate its floor from recent frames.
    const bands = mic.spectrum?.subarray(84);
    if (!bands) return null;
    const levels = bands.map(v => mic.rms * Math.sqrt(v));
    let flux = 0;
    if (this.previous) levels.forEach((v, k) => { flux += Math.max(0, v - this.previous[k]); });
    this.previous = levels;
    const sorted = [...this.flux].sort((a, b) => a - b);
    const middle = sorted[Math.floor(sorted.length / 2)];
    const deviations = sorted.map(v => Math.abs(v - middle)).sort((a, b) => a - b);
    const threshold = Math.max(.00003, middle + 4 * (deviations[Math.floor(sorted.length / 2)] ?? 0));
    this.flux.push(flux);
    if (this.flux.length > 48) this.flux.shift();

    const length = Math.round(takes.reduce((sum, take) => sum + take.rms.length, 0) / takes.length);
    const wait = Math.ceil(.12 * rate / SOUND_HOP);
    this.frames.push({ frame, mic, position, time });
    if (this.frames.length > length + wait + 2) this.frames.shift();
    if (sorted.length >= 12 && flux > threshold && time - (this.starts.at(-1) ?? -Infinity) > 115) {
      this.starts.push(time);
    }
    const start = this.starts[0];
    if (start === undefined) return null;
    const i = this.frames.findIndex(row => row.time === start);
    if (i < 0) { this.starts.shift(); return null; }
    if (this.frames.length < i + length + wait) return null;
    this.starts.shift();
    const clip = this.frames.slice(i, i + length);
    const segment = { start, end: clip.at(-1).time };
    const filtered = sampleFromFrames(clip.map(r => r.frame));
    if (identify(filtered, false, false, segment, 'filtered') === 'pause') {
      this.fired = true;
      return 'pause';
    }
    const first = clip[0].position, last = clip.at(-1).position;
    if (!first || !last || first.history !== last.history) return null;
    const raw = sampleFromFrames(clip.map(r => r.mic));
    const masked = sampleFromFrames(clip.map(r => r.frame.direct));
    if (identify(masked, true, true, segment, 'microphone') === 'pause' &&
        identify(raw, true, true, segment, 'microphone') === 'pause' &&
        last.history.independent(first.end, last.end, last.rate)) {
      this.fired = true;
      return 'pause';
    }
    return null;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const root = 'artifacts/sound-player';
  for (const name of readdirSync(root).sort()) {
    const dir = path.join(root, name);
    if (!existsSync(path.join(dir, 'trial-8/details.json'))) continue;
    for (const [mode, gate] of [['current', engine.SoundCommandGate], ['fixed', FixedEndpointGate]]) {
      const rows = await analyze(dir, { ...engine, SoundCommandGate: gate });
      console.log(name.slice(0, 8), mode, rows.map(row => row.replay).join(' '));
    }
  }
}
