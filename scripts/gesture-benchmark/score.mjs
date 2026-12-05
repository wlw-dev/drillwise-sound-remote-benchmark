export function profileSets(names) {
  const groups = new Map();
  for (let left = 0; left < names.length; left++) for (let right = left + 1; right < names.length; right++) {
    const third = names.findIndex((_, index) => index !== left && index !== right);
    if (third === -1) continue;
    const indices = [left, right, third].sort((a, b) => a - b);
    groups.set(indices.join(','), indices.map(index => names[index]));
  }
  return [...groups.values()];
}

const ranks = { correct: 3, rejected: 3, missed: 2, uncalibrated: 1, wrong: 0, false: 0, conflict: 0 };

export function regressionProblems(previous, current) {
  if (previous.version !== current.version || previous.dataset !== current.dataset) {
    return ['素材或评估协议发生变化。请复核报告后显式重建基线。'];
  }
  const currentCases = new Map(current.cases.map(item => [item.key, item]));
  return previous.cases.flatMap(before => {
    const after = currentCases.get(before.key);
    if (!after) return [`用例丢失 ${before.key}`];
    if (ranks[after.result] < ranks[before.result]) return [`${before.key}: ${before.result} → ${after.result}`];
    return [];
  });
}
