import { BEAT_FPS } from './beat-spectrogram';
export interface RhythmEvidence { version: 1; model: 'beat-this-small0'; beats: Float32Array; downbeats: Float32Array }

export function validRhythm(value: RhythmEvidence, duration: number): boolean {
  const validTimes = (times: Float32Array) => times instanceof Float32Array && times.length <= Math.ceil(duration * 10) && !times.some((time, i) => !Number.isFinite(time) || time < 0 || time >= duration || (i > 0 && time <= times[i - 1]!));
  return value?.version === 1 && value.model === 'beat-this-small0' && validTimes(value.beats) && validTimes(value.downbeats);
}

// 官方 minimal 后处理：±3 帧局部极大值、logit>0，邻接峰取均值。
export function peakTimes(logits: Float32Array, duration: number): Float32Array {
  const groups: number[][] = [];
  for (let i = 0; i < logits.length && i / BEAT_FPS < duration; i++) {
    if (!Number.isFinite(logits[i]) || logits[i]! <= 0) continue;
    let peak = true;
    for (let j = Math.max(0, i - 3); j <= Math.min(logits.length - 1, i + 3); j++) if (logits[j]! > logits[i]!) { peak = false; break; }
    if (!peak) continue;
    const last = groups.at(-1);
    if (last && i - last.at(-1)! <= 1) last.push(i); else groups.push([i]);
  }
  return Float32Array.from(groups, group => group.reduce((a, b) => a + b, 0) / group.length / BEAT_FPS);
}

export function rhythmFromLogits(beat: Float32Array, downbeat: Float32Array, duration: number): RhythmEvidence {
  const beats = peakTimes(beat, duration), raw = peakTimes(downbeat, duration);
  const downbeats: number[] = []; let nearest = 0;
  if (beats.length) for (const time of raw) {
    while (nearest + 1 < beats.length && Math.abs(beats[nearest + 1]! - time) < Math.abs(beats[nearest]! - time)) nearest++;
    if (downbeats.at(-1) !== beats[nearest]) downbeats.push(beats[nearest]!);
  }
  return { version: 1, model: 'beat-this-small0', beats, downbeats: Float32Array.from(downbeats) };
}

export function beatChunks(frames: number): Array<{ start: number; length: number }> {
  const chunks: Array<{ start: number; length: number }> = [];
  for (let start = -6; start < frames - 6; start += 1488) chunks.push({ start, length: Math.min(1500, frames - start + 6) });
  if (frames > 1488) chunks[chunks.length - 1] = { start: frames - 1494, length: 1500 };
  return chunks;
}
