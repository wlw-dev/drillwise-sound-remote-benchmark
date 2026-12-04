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
            <caption>FSDD · Held-out speakers</caption>
            <thead>
              <tr>
                <th>Matcher</th>
                <th>Correctly ranked first</th>
                <th>Correct triggers</th>
                <th>Misses</th>
                <th>Wrong actions</th>
                <th>Unknown-word false triggers</th>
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
            <caption>Chords, timbre and repetition count · Top rank over three leave-one-out folds</caption>
            <thead>
              <tr>
                <th>Sound</th>
                <th>Drillwise distance</th>
                <th>MFCC + DTW</th>
                <th>Kymatio + DTW</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(results.instruments).map(([kind, group]) => (
                <tr key={kind}>
                  <th>{{ piano: 'Piano chords', objects: 'Object timbre', rhythm: 'Tap count' }[kind]}</th>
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
        <p>Known three-tap cue · aubio detected {results.engines.aubio.repeat.onsets?.length} / 3 onsets</p>
      )}
      {(['olaf', 'panako'] as const).map((key) => {
        const fp = results?.engines?.[key]?.fingerprint;
        return (
          fp && (
            <p key={key}>
              {algorithms[key]} · GuitarSet · Held-out 15-second excerpt · {fp.reason}
            </p>
          )
        );
      })}
      {Array.isArray(results?.legacy) && <p>{results.legacy.at(-1)}</p>}
      {results?.repeats?.summary && (
        <div className="scroll">
          <table>
            <caption>Three local cues · Independent repeats with one reference</caption>
            <thead>
              <tr>
                <th>Algorithm</th>
                <th>Correct triggers</th>
                <th>False triggers on other sounds</th>
                <th>Diagnostic results</th>
                <th>Evaluation failed</th>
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
          Duplicate cue calibration · Accepted {results.guitar.duplicateStrums.accepted} /{' '}
          {results.guitar.duplicateStrums.pairs} pairs
        </p>
      )}
      {results?.background?.clips !== undefined && (
        <p>
          Guitar backing · False triggers on clean input {results.background.falseTriggers}/{results.background.clips} · False triggers with simulated speaker playback{' '}
          {results.background.echoFalseTriggers}/{results.background.clips}.
          {results.background.pauseContinue.map((e) => e.action + ' ' + e.ms + ' ms').join(' → ')}
        </p>
      )}
      {ids.length > 0 && (
        <label>
          Rerun a failed case
          <select aria-label="Select a failed case" value="" onChange={(e) => onCase(e.target.value)}>
            <option value="">Select a case ID</option>
            {ids.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      )}
      <details>
        <summary>Full report and parameters</summary>
        <pre>{JSON.stringify(report, null, 2)}</pre>
      </details>
    </>
  );
}
