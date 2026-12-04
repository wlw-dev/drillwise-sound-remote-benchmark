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
    status('正在开启麦克风，请先保持安静…');
    try {
      await this.mic.start(
        (frame, time, window) => {
          if (this.sequence !== token) return;
          clearTimeout(this.timer);
          this.timer = setTimeout(() => finish('麦克风没有送来音频，请重新开始。'), 4000);
          const fresh = total ? window.slice(-SOUND_HOP) : window.slice();
          const before = total;
          total += fresh.length;
          if (!continuous) {
            reference.set(fresh.subarray(0, reference.length - before), before);
            if (total >= reference.length) {
              finish('正在保存模板…');
              save(reference);
              return;
            }
            if (!prompted && total >= rate * 1.6) {
              prompted = true;
              status('现在发出一次参考声音，结束后留半秒安静。');
            }
            return;
          }
          if (total < rate * 1.45) ambient.push(fresh);
          const ready = floor.ready;
          floor.push(frame.rms);
          if (!ready) {
            if (floor.ready && floor.ambient > 0.02) finish('测底噪时声音过大，请在安静时重新开始。');
            return;
          }
          // Keep the initial room tone and the last three seconds of original PCM.
          // Two adjacent commands can share a short silence without sharing either cue.
          recent.push(fresh);
          if (recent.length > Math.ceil((rate * 3) / SOUND_HOP)) recent.shift();
          if (!prompted && total >= rate * 1.6) {
            prompted = true;
            status('正在连续试音，每次发声后请留半秒安静。');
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
        () => finish('麦克风已断开。'),
      );
      if (token === this.sequence && !total)
        this.timer = setTimeout(() => finish('麦克风没有送来音频，请重新开始。'), 5000);
    } catch (error) {
      finish(microphoneErrorMessage(error));
    }
  }
}
