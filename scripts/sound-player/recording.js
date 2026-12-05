import { FFT_SIZE, SOUND_HOP, SOUND_SAMPLE_RATE } from '../../../drill-wise/src/core/sound-recognition';

// Worklet windows overlap. Keep the first complete window, then only the new
// samples. A discontinuity starts a new full window and is marked in the index.
export class Recording {
  chunks = [];
  frames = [];
  length = 0;
  previous = -Infinity;
  add(time, mic, ref, playing, active, floor) {
    const delta = time - this.previous;
    const continuous = Math.abs(delta - SOUND_HOP * 1000 / SOUND_SAMPLE_RATE) < 1;
    const size = continuous ? SOUND_HOP : FFT_SIZE;
    const samples = new Float32Array(2 * size);
    for (let i = 0; i < size; i++) {
      samples[2 * i] = mic[mic.length - size + i];
      samples[2 * i + 1] = ref?.[mic.length - size + i] ?? 0;
    }
    this.chunks.push(samples);
    this.length += size;
    this.frames.push([time, this.length, +!!ref, +playing, +active, floor]);
    this.previous = time;
  }
  async save(sessionId, name, metadata) {
    if (!this.chunks.length) return;
    const header = new DataView(new ArrayBuffer(44));
    const four = (at, word) => [...word].forEach((ch, i) => header.setUint8(at + i, ch.charCodeAt(0)));
    const word = (at, value) => header.setUint16(at, value, true);
    const integer = (at, value) => header.setUint32(at, value, true);
    four(0, 'RIFF'); integer(4, 36 + 8 * this.length); four(8, 'WAVE'); four(12, 'fmt ');
    integer(16, 16); word(20, 3); word(22, 2); integer(24, SOUND_SAMPLE_RATE);
    integer(28, 8 * SOUND_SAMPLE_RATE); word(32, 8); word(34, 32); four(36, 'data'); integer(40, 8 * this.length);
    const info = new TextEncoder().encode(JSON.stringify({ version: 1, ...metadata, frames: this.frames }));
    const prefix = new DataView(new ArrayBuffer(4));
    prefix.setUint32(0, info.byteLength, true);
    const body = new Blob([prefix.buffer, info, header.buffer, ...this.chunks]);
    const response = await fetch('/capture/' + sessionId + '/' + name, { method: 'POST', body });
    if (!response.ok) throw Error(await response.text() || '本机未能保存波形');
  }
}
