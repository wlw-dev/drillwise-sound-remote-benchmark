import type { Algorithm, Result } from './catalog';
export async function api<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/lab/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error ?? 'The local service could not complete the request');
  return result;
}
export const outcomeText: Record<Result['outcome'], string> = {
  match: 'Match',
  miss: 'No match',
  diagnostic: 'Onset diagnostics',
  segment: 'Segmentation failed',
  error: 'Evaluation failed',
};
export function nameOf(file: string) {
  const legacy = /^(next|previous|pause)-(1|2|test)/.exec(file);
  if (legacy)
    return (
      ({ next: 'Next phrase', previous: 'Previous phrase', pause: 'Pause' }[legacy[1]!] ?? '') +
      (legacy[2] === 'test' ? ' · Test take' : ' · Reference ' + legacy[2])
    );
  const time = /^take-(\d+)-/.exec(file);
  return time
    ? new Date(+time[1]!).toLocaleString('en-US', { hour12: false }) + ' · ' + file.slice(-8, -4)
    : file;
}
export interface Selection {
  ref: string;
  probe: string;
  condition: string;
  background: string;
  personal: boolean;
  algorithm: Algorithm;
}
