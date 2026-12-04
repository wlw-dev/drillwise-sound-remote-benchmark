import { SOUND_ACCEPT_DISTANCE, SOUND_ACTIONS, soundConflictReason, soundDistance, type SoundAction, type SoundProfile, type SoundSample } from '../../src/core/sound-recognition.ts';

export const labels = { next: '下一句', previous: '上一句', pause: '暂停／继续' };
export const slots = ['1', '2', 'test'] as const;
type Slot = typeof slots[number];
export const keyOf = (action: SoundAction, slot: Slot) => action + '-' + slot + '.wav';

export function calibrate(takes: Record<string, { sample?: SoundSample }>) {
  const profile: SoundProfile = { next: [], previous: [], pause: [] };
  const messages: string[] = [];
  let conflict = false;
  for (const action of SOUND_ACTIONS) {
    const first = takes[keyOf(action, '1')]?.sample, second = takes[keyOf(action, '2')]?.sample;
    if (!first || !second) continue;
    const spread = soundDistance(first, second);
    if (spread <= SOUND_ACCEPT_DISTANCE) profile[action] = [first, second];
    else messages.push(labels[action] + '的两遍不一致，距离 ' + spread.toFixed(2) + '，上限 ' + SOUND_ACCEPT_DISTANCE + '。');
  }
  const ready = SOUND_ACTIONS.filter(action => profile[action].length === 2);
  for (const [i, action] of ready.entries()) {
    for (const other of ready.slice(i + 1)) {
      const reason = soundConflictReason(profile[action], profile[other]);
      if (reason) conflict = true;
      const pair = labels[action] + '和' + labels[other];
      if (reason === 'pattern') messages.push(pair + '太相似。两组示范在次数、节奏、音高或音色上缺少可重复的区别。');
      else if (reason === 'distance') messages.push(pair + '有区别，但最接近的两遍没有拉开足够距离。');
      else messages.push(pair + '可以区分。');
    }
  }
  return { profile, messages, comparable: ready.length >= 2, ready: ready.length === SOUND_ACTIONS.length && !conflict };
}
