import { useEffect, useRef, useState } from 'react';
import {
  algorithms,
  conditions,
  seed,
  versions,
  parameters,
  type Algorithm,
  type Mark,
  type Result,
} from './catalog';
import { api, nameOf, outcomeText, type Selection } from './ui';

import { cases as buildCases, tally, type Trial as Row } from './protocol';
import { SuiteReport, type Report } from './SuiteReport';
type Suite = { busy: boolean; progress: string; result?: Report };
export function Benchmark({
  selection,
  marks,
  onInspect,
}: {
  selection: Selection;
  marks: Record<string, Mark>;
  onInspect: (probe: string, condition: string, algorithm: Algorithm) => void;
}) {
  const [rows, setRows] = useState<Row[]>([]),
    [total, setTotal] = useState(0),
    [busy, setBusy] = useState(false);
  const [suite, setSuite] = useState<Suite>(),
    [suiteCase, setSuiteCase] = useState('');
  const controller = useRef<AbortController>();
  const { ref, background, personal } = selection;
  useEffect(() => {
    controller.current?.abort();
    setRows([]);
    setBusy(false);
    setTotal(0);
    return () => controller.current?.abort();
  }, [ref, background, personal, marks]);
  useEffect(() => {
    if (!suite || !suite.busy) return;
    let active = true;
    const poll = async () => {
      try {
        const result = await api<Suite>('suite', {});
        if (active) setSuite(result);
      } catch (error) {
        if (active) setSuite({ busy: false, progress: '', result: { error: String(error) } });
      }
    };
    const timer = setTimeout(() => void poll(), 1000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [suite]);
  useEffect(() => {
    let active = true;
    void api<Suite>('suite', {})
      .then((saved) => {
        if (active && (saved.busy || saved.result)) setSuite((current) => current ?? saved);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  async function run() {
    controller.current?.abort();
    const job = new AbortController();
    controller.current = job;
    const trials = buildCases(ref, selection.probe, marks);
    setRows([]);
    setTotal(trials.length);
    setBusy(true);
    try {
      for (const { probe, condition, algorithm, mark } of trials) {
        if (job.signal.aborted) return;
        let result: Result;
        try {
          result = await api<Result>('evaluate', { ...selection, probe, condition, algorithm }, job.signal);
        } catch (error) {
          if (job.signal.aborted) return;
          result = { algorithm, outcome: 'error', reason: String(error), ms: 0, source: 'Local service' };
        }
        if (!job.signal.aborted) setRows((old) => [...old, { probe, condition, algorithm, result, mark }]);
      }
    } finally {
      if (controller.current === job) setBusy(false);
    }
  }
  const cases = [...new Set(rows.map((r) => r.probe))];
  const selected = cases.includes(selection.probe) ? selection.probe : cases[0];
  const cell = new Map(
    rows.filter((r) => r.probe === selected).map((r) => [r.algorithm + '/' + r.condition, r]),
  );
  return (
    <section className="bench">
      <div className="heading">
        <div>
          <h2>Benchmark</h2>
          <p>Clean, three noise levels and 75 ms echo · Seed {seed}</p>
        </div>
        <button
          disabled={!ref}
          onClick={() => (busy ? (controller.current?.abort(), setBusy(false)) : void run())}
        >
          {busy ? 'Stop comparison' : 'Run all algorithms'}
        </button>
      </div>
      {total > 0 && (
        <p aria-live="polite">
          {rows.length} / {total} complete
        </p>
      )}
      {cases.length > 0 && (
        <>
          <button
            onClick={() => {
              const report = {
                seed,
                versions,
                parameters,
                reference: ref,
                background: background || 'synthetic-practice',
                personal,
                marks,
                rows,
              };
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
              );
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = 'sound-benchmark.json';
              anchor.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            Export results as JSON
          </button>{' '}
          <label>
            View comparison take{' '}
            <select
              value={selected}
              onChange={(e) => onInspect(e.target.value, selection.condition, selection.algorithm)}
            >
              {cases.map((n) => (
                <option key={n} value={n}>
                  {n === ref ? 'Reference itself · ' : ''}
                  {nameOf(n)}
                </option>
              ))}
            </select>
          </label>
          <div className="scroll">
            <table>
              <caption>Select a result to replay its input and inspect the evidence</caption>
              <thead>
                <tr>
                  <th>Algorithm</th>
                  {Object.entries(conditions).map(([k, v]) => (
                    <th key={k}>{v}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Object.entries(algorithms).map(([k, v]) => (
                  <tr key={k}>
                    <th>{v}</th>
                    {Object.keys(conditions).map((c) => {
                      const row = cell.get(k + '/' + c);
                      return (
                        <td key={c}>
                          {row ? (
                            <button
                              className={'cell ' + row.result.outcome}
                              title={row.result.reason}
                              onClick={() => onInspect(row.probe, c, row.algorithm)}
                            >
                              {outcomeText[row.result.outcome]}
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details open>
            <summary>Independent test takes and reference replay</summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Algorithm</th>
                    <th>Reference replay</th>
                    <th>Correct triggers</th>
                    <th>Misses</th>
                    <th>Background false triggers</th>
                    <th>Evaluation failed</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(algorithms).map(([k, v]) => {
                    if (k === 'aubio') return null;
                    const counts = tally(rows, ref, k as Algorithm);
                    return (
                      <tr key={k}>
                        <th>{v}</th>
                        {Object.entries(counts).map(([field, pair]) => (
                          <td key={field}>{pair.join('/')}</td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p>
              Each original recording counts once per noise condition. Segmentation failures count as misses on positive examples. Conflicting or missing labels do not count toward the totals.
            </p>
          </details>
        </>
      )}
      <details>
        <summary>Published regression suite</summary>
        <p>Run the published protocol for spoken digits, chords, taps and speaker playback. See the reproduction guide for the data setup.</p>
        <label>
          Case ID (leave blank to run the full suite){' '}
          <input
            value={suiteCase}
            onChange={(e) => setSuiteCase(e.target.value)}
            placeholder="e.g. fsdd/jackson/012/0/10"
          />
        </label>{' '}
        <button
          disabled={suite?.busy}
          onClick={() => {
            setSuite({ busy: true, progress: 'Starting…' });
            void api<Suite>('suite', { start: true, only: suiteCase })
              .then(setSuite)
              .catch((e) => setSuite({ busy: false, progress: '', result: { error: String(e) } }));
          }}
        >
          Run regression suite
        </button>
        {suite && <p>{suite.progress}</p>}
        {suite?.result && <SuiteReport report={suite.result} onCase={setSuiteCase} />}
      </details>
    </section>
  );
}
