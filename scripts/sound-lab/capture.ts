import { ChordMicrophone, microphoneErrorMessage } from '../../src/core/chord-microphone';
import {
  FFT_SIZE,
  NoiseTracker,
  SOUND_HOP,
  SOUND_SAMPLE_RATE as rate,
  SoundCapture,
} from '../../src/core/sound-recognition';
import worklet from '../../public/chord-worklet.js?url';

export class Recorder {
  mic = new ChordMicrophone(() => worklet);
  sequence = 0;
  timer?: ReturnType<typeof setTimeout>;
  stop() {
    this.sequence++;
    this.mic.stop();
    clearTimeout(this.timer);
  }
  async guided(
    cueTimes: number[],
    phase: (round: number, cue: boolean) => void,
    save: (round: number, pcm: Float32Array) => void,
    done: (error?: string) => void,
    meter: (peaks: number[]) => void,
  ) {
    this.stop();
    const token = this.sequence;
    const finish = (error?: string) => {
      if (this.sequence !== token) return;
      this.stop();
      done(error);
    };
    let round = 0,
      offset = 0,
      first = true,
      frames = 0;
    let pcm = new Float32Array(Math.round(4.8 * rate));
    phase(round, false);
    try {
      await this.mic.start(
        (_frame, _time, window) => {
          if (this.sequence !== token) return;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => finish('No microphone audio received.'), 4000);
          const fresh = first ? window : window.subarray(-SOUND_HOP);
          first = false;
          if (++frames % 3 === 0) {
            const peaks = Array.from({ length: 24 }, (_, i) => {
              const from = Math.floor((i * window.length) / 24);
              const to = Math.floor(((i + 1) * window.length) / 24);
              let peak = 0;
              for (let j = from; j < to; j++) peak = Math.max(peak, Math.abs(window[j]!));
              return peak;
            });
            meter(peaks);
          }
          const before = offset;
          const count = Math.min(fresh.length, pcm.length - offset);
          pcm.set(fresh.subarray(0, count), offset);
          offset += count;
          const cueAt = cueTimes[round]! * rate;
          if (before < cueAt && offset >= cueAt) phase(round, true);
          if (offset < pcm.length) return;
          save(round, pcm);
          if (this.sequence !== token) return;
          if (++round === cueTimes.length) {
            finish();
            return;
          }
          pcm = new Float32Array(pcm.length);
          const next = fresh.subarray(count);
          pcm.set(next);
          offset = next.length;
          phase(round, false);
        },
        () => finish('Microphone disconnected.'),
      );
      if (this.sequence === token && first)
        this.timer = setTimeout(() => finish('No microphone audio received.'), 5000);
    } catch (error) {
      finish(microphoneErrorMessage(error));
    }
  }
  async start(
    continuous: boolean,
    status: (s: string) => void,
    save: (pcm: Float32Array) => void,
    done: (s: string) => void,
  ) {
    this.stop();
    const token = this.sequence;
    const finish = (text: string) => {
      if (this.sequence === token) {
        this.stop();
        done(text);
      }
    };
    const floor = new NoiseTracker(),
      capture = new SoundCapture();
    const reference = new Float32Array(Math.round(4.8 * rate));
    const ambient: Float32Array[] = [],
      recent: Float32Array[] = [];
    const positions = new WeakMap<number[], number>();
    let total = 0,
      prompted = false;
    status('Starting the microphone. Please stay quiet…');
    try {
      await this.mic.start(
        (frame, time, window) => {
          if (this.sequence !== token) return;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => finish('No microphone audio received. Please try again.'), 4000);
          const fresh = total ? window.slice(-SOUND_HOP) : window.slice();
          const before = total;
          total += fresh.length;
          if (!continuous) {
            reference.set(fresh.subarray(0, reference.length - before), before);
            if (total >= reference.length) {
              finish('Saving the reference…');
              save(reference);
              return;
            }
            if (!prompted && total >= rate * 1.6) {
              prompted = true;
              status('Make your reference sound once, then leave half a second of silence.');
            }
            return;
          }
          if (total < rate * 1.45) ambient.push(fresh);
          const ready = floor.ready;
          floor.push(frame.rms);
          if (!ready) {
            if (floor.ready && floor.ambient > 0.02)
              finish('Background noise was too loud. Try again during a quiet moment.');
            return;
          }
          // Keep the initial room tone and the last three seconds of original PCM.
          // Two adjacent commands can share a short silence without sharing either cue.
          recent.push(fresh);
          if (recent.length > Math.ceil((rate * 3) / SOUND_HOP)) recent.shift();
          if (!prompted && total >= rate * 1.6) {
            prompted = true;
            status('Listening. Leave half a second of silence after each take.');
          }
          positions.set(frame.mel, total);
          const sample = capture.accept(frame, time, floor.value);
          if (!sample || !prompted) return;
          const start = positions.get(sample.mel[0]!)! - FFT_SIZE;
          const ringStart = total - recent.reduce((n, a) => n + a.length, 0);
          const ring = new Float32Array(total - ringStart);
          let offset = 0;
          for (const part of recent) {
            ring.set(part, offset);
            offset += part.length;
          }
          const clip = ring.subarray(Math.max(0, start - ringStart - SOUND_HOP * 4));
          const prefix = ambient.reduce((n, a) => n + a.length, 0);
          const pcm = new Float32Array(prefix + clip.length + SOUND_HOP);
          offset = 0;
          for (const part of ambient) {
            pcm.set(part, offset);
            offset += part.length;
          }
          pcm.set(clip, prefix);
          save(pcm);
        },
        () => finish('Microphone disconnected.'),
      );
      if (token === this.sequence && !total)
        this.timer = setTimeout(() => finish('No microphone audio received. Please try again.'), 5000);
    } catch (error) {
      finish(microphoneErrorMessage(error));
    }
  }
}
