export const RATE = 22050;
export const FFT = 2048;
export const HOP = 512;
export const MAX_BYTES = 8 * RATE * 36 + 100000;
export const validTakeId = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
export const roles = ['enroll', 'probe', 'reject', 'control', 'session'];

export function validateTakeName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[\u0000-\u001f]/.test(name)) {
    throw Error('请输入 1 到 80 个字符的录音名称');
  }
  return name.trim().normalize('NFC');
}

export function commandName(name) {
  return name.replace(/[0-9０-９]+$/, '').trimEnd() || name;
}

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
  const { name, role, mode, track, offset, volume, seed, from, until, cadence, capture, controlId, windows } = input;
  const normalizedName = validateTakeName(name);
  if (!roles.includes(role) || !['quiet', 'speaker'].includes(mode) ||
      !Number.isFinite(from) || !Number.isFinite(until) || from < 0 || until <= from || until > seconds ||
      (role === 'enroll' && mode !== 'quiet') || (['control', 'session'].includes(role) && mode !== 'speaker') ||
      !Array.isArray(cadence) || cadence.length < 2 || cadence.length > 1600) throw Error('录音信息无效');
  const hasTrack = mode === 'speaker';
  if (hasTrack && (typeof track !== 'string' || !track || !Number.isFinite(offset) || offset < 0 ||
      !Number.isFinite(volume) || volume <= 0 || volume > 1 || !Number.isSafeInteger(seed))) throw Error('外放信息无效');
  if (controlId !== undefined && (role !== 'probe' || !hasTrack || !validTakeId(controlId))) throw Error('配对验证信息无效');
  const frameCount = Math.floor((seconds * RATE - FFT + 0.001) / HOP) + 1;
  if (cadence.length !== frameCount || cadence.some(flag => typeof flag !== 'boolean' || (!hasTrack && flag)) ||
      (hasTrack && !cadence.some(Boolean))) throw Error('录音帧或参考轨不完整');
  const sessionWindows = role === 'session' ? validateSessionWindows(windows, from, until, cadence) : undefined;
  return { version: 1, name: normalizedName, role, mode, from, until, cadence,
    ...(sessionWindows ? { windows: sessionWindows } : {}),
    ...(hasTrack ? { track, offset, volume, seed } : {}),
    ...(controlId ? { controlId } : {}),
    capture: Object.fromEntries(['echoCancellation', 'requestedEchoCancellation', 'noiseSuppression', 'autoGainControl']
      .filter(key => typeof capture?.[key] === 'boolean').map(key => [key, capture[key]])) };
}

function validateSessionWindows(windows, from, until, cadence) {
  if (!Array.isArray(windows) || windows.length !== 4) throw Error('需要一段纯音乐和三个动作时间窗');
  let lastEnd = from;
  const commands = new Set();
  const result = windows.map((window, index) => {
    if (!window || !Number.isFinite(window.from) || !Number.isFinite(window.until) ||
        window.from < lastEnd || window.until <= window.from || window.until > until ||
        (index === 0 && (window.name !== null || window.from !== from))) throw Error('连续外放时间窗无效');
    lastEnd = window.until;
    const name = index === 0 ? null : commandName(validateTakeName(window.name));
    if (name) commands.add(name);
    const firstFrame = Math.ceil(window.from * RATE / HOP);
    const endFrame = Math.ceil(window.until * RATE / HOP);
    if (endFrame <= firstFrame || endFrame > cadence.length ||
        !cadence.slice(firstFrame, endFrame).every(Boolean)) throw Error('连续外放时间窗缺少参考轨');
    return { name, from: window.from, until: window.until };
  });
  if (commands.size !== 3 || lastEnd !== until) throw Error('需要三个不同的动作，且最后一个时间窗须完整保存');
  return result;
}

export function matchesControl(probe, control) {
  return control?.role === 'control' && control.mode === 'speaker' && probe.role === 'probe' && probe.mode === 'speaker' &&
    ['track', 'offset', 'volume', 'seed'].every(field => probe[field] === control[field]);
}
