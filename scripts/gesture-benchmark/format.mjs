export const RATE = 22050;
export const FFT = 2048;
export const HOP = 512;
export const MAX_BYTES = 8 * RATE * 36 + 100000;
export const roles = ['enroll', 'probe', 'reject', 'control'];

export function decodeRecording(bytes) {
  if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' || bytes.readUInt32LE(16) !== 16 ||
      bytes.readUInt16LE(20) !== 3 || bytes.readUInt16LE(22) !== 2 || bytes.readUInt32LE(24) !== RATE ||
      bytes.readUInt16LE(34) !== 32 || bytes.toString('ascii', 36, 40) !== 'data' ||
      bytes.readUInt32LE(40) !== bytes.length - 44 || bytes.readUInt32LE(4) !== bytes.length - 8 ||
      (bytes.length - 44) % 8 || bytes.length < 44 + RATE * 8) throw Error('需要 22.05 kHz 双声道 Float32 WAV');
  const samples = new Float32Array((bytes.length - 44) / 4);
  for (let i = 0; i < samples.length; i++) {
    const value = bytes.readFloatLE(44 + i * 4);
    if (!Number.isFinite(value)) throw Error('录音含无效采样');
    samples[i] = value;
  }
  return samples;
}

export function validateMetadata(input, seconds) {
  const { name, role, mode, track, offset, volume, seed, from, until, cadence, capture } = input;
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\u0000-\u001f]/.test(name) ||
      !roles.includes(role) || !['quiet', 'speaker'].includes(mode) ||
      !Number.isFinite(from) || !Number.isFinite(until) || from < 0 || until <= from || until > seconds ||
      (role === 'enroll' && mode !== 'quiet') || (role === 'control' && mode !== 'speaker') ||
      !Array.isArray(cadence) || cadence.length < 2 || cadence.length > 1600) throw Error('录音信息无效');
  const hasTrack = mode === 'speaker';
  if (hasTrack && (typeof track !== 'string' || !track || !Number.isFinite(offset) || offset < 0 ||
      !Number.isFinite(volume) || volume <= 0 || volume > 1 || !Number.isSafeInteger(seed))) throw Error('外放信息无效');
  const frameCount = Math.floor((seconds * RATE - FFT + 0.001) / HOP) + 1;
  if (cadence.length !== frameCount || cadence.some((flag, i) => typeof flag !== 'boolean' || (!hasTrack && flag)) ||
      (hasTrack && !cadence.some(Boolean))) throw Error('录音帧或参考轨不完整');
  return { version: 1, name: name.trim().normalize('NFC'), role, mode, from, until, cadence,
    ...(hasTrack ? { track, offset, volume, seed } : {}),
    capture: Object.fromEntries(['echoCancellation', 'noiseSuppression', 'autoGainControl']
      .filter(key => typeof capture?.[key] === 'boolean').map(key => [key, capture[key]])) };
}
