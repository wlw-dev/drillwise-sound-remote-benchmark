// Deterministic virtual instruments with different pitch contours and event counts.
// These independent development takes are never included in the user/corpus tests.
import { recording } from './engine.mjs';
export function development(group, take) {
  const rate = 22050,
    pcm = new Float32Array(3 * rate);
  const count = 1 + (group % 3),
    base = [230, 405, 310, 525, 185, 680][group];
  const onset = Math.round((1.65 + 0.009 * take) * rate);
  for (let n = 0; n < count; n++) {
    const offset = onset + Math.round(n * (0.195 + 0.008 * take) * rate);
    const duration = 0.14 + 0.006 * take;
    for (let i = 0; i < rate * duration; i++) {
      const t = i / rate,
        f = base * (1 + 0.006 * Math.sin(take + group)) * (1 + 0.13 * n);
      const phase = 2 * Math.PI * f * (t + (group % 2 ? 0.5 : -0.4) * t * t);
      pcm[offset + i] =
        (0.3 + 0.018 * take) *
        Math.min(1, i / 80) *
        Math.exp(-t * (17 + group)) *
        (Math.sin(phase) + 0.36 * Math.sin(phase * 2) + 0.16 * Math.sin(phase * (3 + (group % 3))));
    }
  }
  return recording(pcm);
}
