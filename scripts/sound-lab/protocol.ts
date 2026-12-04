import { algorithms, conditions, type Algorithm, type Mark, type Result } from './catalog.ts';
export interface Trial {
  probe: string;
  condition: string;
  algorithm: Algorithm;
  mark: Mark;
  result: Result;
}
export function cases(ref: string, probe: string, marks: Record<string, Mark>) {
  return [...new Set([ref, probe, ...Object.keys(marks).filter((n) => marks[n]?.startsWith('test-'))])]
    .filter(Boolean)
    .flatMap((n) =>
      Object.keys(conditions).flatMap((condition) =>
        (Object.keys(algorithms) as Algorithm[]).map((algorithm) => ({
          probe: n,
          condition,
          algorithm,
          mark: marks[n] || ('' as Mark),
        })),
      ),
    );
}
export function tally(rows: Trial[], ref: string, method: Algorithm) {
  const all = rows.filter((r) => r.algorithm === method),
    valid = all.filter((r) => r.result.outcome !== 'error');
  const sameRecording = (r: Trial) =>
    r.probe === ref || (!!r.result.templateHash && r.result.templateHash === r.result.recordingHash);
  const grouped = new Map<string, Trial>();
  const testLabels = new Map<string, Set<Mark>>();
  for (const row of valid) {
    const source = row.result.recordingHash || row.probe;
    const key = source + '/' + row.condition;
    if (!grouped.has(key)) grouped.set(key, row);
    if (row.mark.startsWith('test-')) {
      const labels = testLabels.get(source) || new Set<Mark>();
      labels.add(row.mark);
      testLabels.set(source, labels);
    }
  }
  const unique = [...grouped.values()];
  const labeled = (row: Trial, mark: Mark) => {
    const labels = testLabels.get(row.result.recordingHash || row.probe);
    return !sameRecording(row) && labels?.size === 1 && labels.has(mark);
  };
  const self = unique.filter(sameRecording);
  const pos = unique.filter((r) => labeled(r, 'test-positive'));
  const neg = unique.filter((r) => labeled(r, 'test-negative'));
  const hits = (items: Trial[]) => items.filter((r) => r.result.outcome === 'match').length;
  return {
    self: [hits(self), self.length],
    correct: [hits(pos), pos.length],
    missed: [pos.length - hits(pos), pos.length],
    falseTriggers: [hits(neg), neg.length],
    errors: [all.length - valid.length, all.length],
  };
}
