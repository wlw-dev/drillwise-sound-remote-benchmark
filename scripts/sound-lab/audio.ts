import {
  FFT_SIZE, NoiseTracker, SOUND_HOP, SOUND_SAMPLE_RATE, SoundCapture, soundFrame, validSoundSample,
  type SoundSample,
} from '../../src/core/sound-recognition.ts';

// Store the worklet's original Float32 PCM so changing either feature extraction
// or matching can be tested again, including the quiet lead-in and trailing decay.
export function encodeWav(pcm: Float32Array) {
  const wav = new ArrayBuffer(44 + pcm.byteLength), view = new DataView(wav);
  const field = (offset: number, value: string) => new Uint8Array(wav, offset, value.length).set(new TextEncoder().encode(value));
  field(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true); field(8, 'WAVE'); field(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 3, true); view.setUint16(22, 1, true);
  view.setUint32(24, SOUND_SAMPLE_RATE, true); view.setUint32(28, SOUND_SAMPLE_RATE * 4, true);
  view.setUint16(32, 4, true); view.setUint16(34, 32, true); field(36, 'data');
  view.setUint32(40, pcm.byteLength, true); new Float32Array(wav, 44).set(pcm);
  return wav;
}

export function decodeWav(wav: ArrayBuffer) {
  const view = new DataView(wav);
  if (wav.byteLength < 48 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645 ||
      view.getUint16(20, true) !== 3 || view.getUint16(22, true) !== 1 || view.getUint32(24, true) !== SOUND_SAMPLE_RATE ||
      view.getUint16(34, true) !== 32 || view.getUint32(36) !== 0x64617461 || view.getUint32(40, true) !== wav.byteLength - 44)
    throw new Error('Unsupported recording file format');
  return new Float32Array(wav, 44);
}

export interface Replay { sample?: SoundSample; start?: number; end?: number; issue?: string }

export function replay(pcm: Float32Array, fixedFloor?: number): Replay {
  const noise = new NoiseTracker(), capture = new SoundCapture();
  const cues: Replay[] = [];
  const offsets = new WeakMap<number[], number>();
  for (let end = FFT_SIZE; end <= pcm.length; end += SOUND_HOP) {
    const frame = soundFrame(pcm.subarray(end - FFT_SIZE, end), SOUND_SAMPLE_RATE);
    const ready = noise.ready;
    noise.push(frame.rms);
    if (fixedFloor === undefined && !ready) {
      if (noise.ready && noise.ambient > 0.02) return { issue: 'Background noise was too loud during calibration' };
      continue;
    }
    offsets.set(frame.mel, end);
    const sample = capture.accept(frame, end * 1000 / SOUND_SAMPLE_RATE, fixedFloor ?? noise.value);
    if (sample) cues.push({ sample, start: offsets.get(sample.mel[0]!)! - FFT_SIZE, end: offsets.get(sample.mel.at(-1)!)! });
  }
  if (!cues.length) return { issue: 'No complete cue detected. Wait for the prompt, then leave half a second of silence after the cue.' };
  if (cues.length > 1) return { issue: 'This take was split into ' + cues.length + ' cues' };
  return validSoundSample(cues[0]?.sample) ? cues[0]! : { issue: 'The cue is too short or invalid' };
}
