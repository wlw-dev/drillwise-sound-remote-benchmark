import type { Algorithm, Result } from './catalog';
export async function api<T>(path: string, data: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/lab/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error ?? '本机服务无法完成请求');
  return result;
}
export const outcomeText: Record<Result['outcome'], string> = {
  match: '匹配',
  miss: '未匹配',
  diagnostic: '起音诊断',
  segment: '切分失败',
  error: '计算失败',
};
export function nameOf(file: string) {
  const legacy = /^(next|previous|pause)-(1|2|test)/.exec(file);
  if (legacy)
    return (
      ({ next: '下一句', previous: '上一句', pause: '暂停' }[legacy[1]!] ?? '') +
      (legacy[2] === 'test' ? ' · 试识别' : ' · 示范 ' + legacy[2])
    );
  const time = /^take-(\d+)-/.exec(file);
  return time
    ? new Date(+time[1]!).toLocaleString('zh-CN', { hour12: false }) + ' · ' + file.slice(-8, -4)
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
