import { SOUND_ACCEPT_DISTANCE, SOUND_ACTIONS, soundConflictReason, soundDistance, type SoundAction, type SoundProfile, type SoundSample } from '../../src/core/sound-recognition.ts';

export const labels = { next: 'Next phrase', previous: 'Previous phrase', pause: 'Pause or resume' };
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
    else messages.push(labels[action] + ' references are too far apart. Distance ' + spread.toFixed(2) + ' · Limit ' + SOUND_ACCEPT_DISTANCE + '.');
  }
  const ready = SOUND_ACTIONS.filter(action => profile[action].length === 2);
  for (const [i, action] of ready.entries()) {
    for (const other of ready.slice(i + 1)) {
      const reason = soundConflictReason(profile[action], profile[other]);
      if (reason) conflict = true;
      const pair = labels[action] + ' and ' + labels[other];
      if (reason === 'pattern') messages.push(pair + ' are too similar in count, rhythm, pitch or timbre.');
      else if (reason === 'distance') messages.push(pair + ' are distinguishable, but their closest takes are too similar.');
      else messages.push(pair + ' are distinguishable.');
    }
  }
  return { profile, messages, comparable: ready.length >= 2, ready: ready.length === SOUND_ACTIONS.length && !conflict };
}
