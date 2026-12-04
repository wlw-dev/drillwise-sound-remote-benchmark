import { algorithms, type Algorithm } from './catalog';

interface Ranking {
  known: number;
  unknown: number;
  top1: number;
  correct: number;
  miss: number;
  wrong: number;
  falseTriggers: number;
  failures: string[];
}
type Metrics = Record<'baseline' | 'mfcc' | 'scattering', Ranking>;
export interface Report {
  error?: string;
  results?: {
    fsdd?: Metrics & { error?: string };
    instruments?: Record<string, Record<string, { top1: number; total: number; failures: string[] }>>;
    guitar?: { duplicateStrums?: { pairs: number; accepted: number }; failures?: string[] };
    background?: {
      clips: number;
      falseTriggers: number;
      echoFalseTriggers: number;
      failures: string[];
      pauseContinue: { action: string; ms: number }[];
    };
    engines?: Record<
      Algorithm,
      {
        repeat: { outcome: string; onsets?: number[] };
        different: { outcome: string };
        expectedOnsets?: number[];
        fingerprint?: { score: number; reason: string };
      }
    >;
    repeats?: {
      summary?: Record<
        string,
        { correct: number[]; falseTriggers: number[]; diagnostics: number; errors: number }
      >;
      rows?: { id: string; expected: boolean; result: { outcome: string } }[];
    };
    legacy?: string[];
  };
}
export function SuiteReport({ report, onCase }: { report: Report; onCase: (id: string) => void }) {
  const results = report.results,
    fsdd = results?.fsdd;
  const failures =
    fsdd && !fsdd.error ? Object.values(fsdd).flatMap((r) => (typeof r === 'object' ? r.failures : [])) : [];
  const ids = [
    ...new Set([
      ...failures,
      ...Object.values(results?.instruments || {}).flatMap((group) =>
        typeof group === 'object' ? Object.values(group).flatMap((r) => r.failures || []) : [],
      ),
      ...(results?.background?.failures || []),
      ...(results?.guitar?.failures || []),
      ...(results?.repeats?.rows || [])
        .filter(
          (r) =>
            r.result.outcome !== 'diagnostic' &&
            (r.result.outcome === 'error' || (r.result.outcome === 'match') !== r.expected),
        )
        .map((r) => r.id),
    ]),
  ];
  return (
    <>
      {report.error && <p className="error">{report.error}</p>}
      {results &&
        Object.entries(results).map(([key, value]) =>
          value && 'error' in value ? (
            <p className="error" key={key}>
              {key} · {String(value.error)}
            </p>
          ) : null,
        )}
      {fsdd && !fsdd.error && (
        <div className="scroll">
          <table>
            <caption>FSDD · 留出说话人</caption>
            <thead>
              <tr>
                <th>匹配方法</th>
                <th>正确排第一</th>
                <th>正确触发</th>
                <th>漏识</th>
                <th>错动作</th>
                <th>未登记词误触</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(fsdd).map(
                ([method, r]) =>
                  typeof r === 'object' && (
                    <tr key={method}>
                      <th>{algorithms[method as Algorithm]}</th>
                      <td>
                        {r.top1}/{r.known}
                      </td>
                      <td>
                        {r.correct}/{r.known}
                      </td>
                      <td>
                        {r.miss}/{r.known}
                      </td>
                      <td>
                        {r.wrong}/{r.known}
                      </td>
                      <td>
                        {r.falseTriggers}/{r.unknown}
                      </td>
                    </tr>
                  ),
              )}
            </tbody>
          </table>
        </div>
      )}
      {results?.instruments && !('error' in results.instruments) && (
        <div className="scroll">
          <table>
            <caption>和弦、音色与重复次数 · 三轮留一，对照第一名</caption>
            <thead>
              <tr>
                <th>声音</th>
                <th>插件距离</th>
                <th>MFCC + DTW</th>
                <th>Kymatio + DTW</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(results.instruments).map(([kind, group]) => (
                <tr key={kind}>
                  <th>{{ piano: '钢琴和弦', objects: '物体音色', rhythm: '敲击次数' }[kind]}</th>
                  {['baseline', 'mfcc', 'scattering'].map((m) => (
                    <td key={m}>
                      {group[m]?.top1}/{group[m]?.total}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {results?.engines?.aubio?.expectedOnsets && (
        <p>已知三击 · aubio 检出 {results.engines.aubio.repeat.onsets?.length} / 3 下</p>
      )}
      {(['olaf', 'panako'] as const).map((key) => {
        const fp = results?.engines?.[key]?.fingerprint;
        return (
          fp && (
            <p key={key}>
              {algorithms[key]} · GuitarSet 留出 15 秒 · {fp.reason}
            </p>
          )
        );
      })}
      {Array.isArray(results?.legacy) && <p>{results.legacy.at(-1)}</p>}
      {results?.repeats?.summary && (
        <div className="scroll">
          <table>
            <caption>本机三种实录 · 单模板独立重发</caption>
            <thead>
              <tr>
                <th>算法</th>
                <th>正确触发</th>
                <th>其他声音误触</th>
                <th>诊断条数</th>
                <th>计算失败</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(results.repeats.summary).map(([key, r]) => (
                <tr key={key}>
                  <th>{algorithms[key as Algorithm]}</th>
                  <td>{r.correct.join('/')}</td>
                  <td>{r.falseTriggers.join('/')}</td>
                  <td>{r.diagnostics}</td>
                  <td>{r.errors}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {results?.guitar?.duplicateStrums && (
        <p>
          重复指令校准 · 接受 {results.guitar.duplicateStrums.accepted} /{' '}
          {results.guitar.duplicateStrums.pairs} 组
        </p>
      )}
      {results?.background?.clips !== undefined && (
        <p>
          吉他背景 · 原声误触 {results.background.falseTriggers}/{results.background.clips}，模拟外放误触{' '}
          {results.background.echoFalseTriggers}/{results.background.clips}。
          {results.background.pauseContinue.map((e) => e.action + ' ' + e.ms + ' ms').join(' → ')}
        </p>
      )}
      {ids.length > 0 && (
        <label>
          重跑一条失败样本
          <select aria-label="选择失败样本" value="" onChange={(e) => onCase(e.target.value)}>
            <option value="">选择样本编号</option>
            {ids.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      )}
      <details>
        <summary>完整报告与实验参数</summary>
        <pre>{JSON.stringify(report, null, 2)}</pre>
      </details>
    </>
  );
}
