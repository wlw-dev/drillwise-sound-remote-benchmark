import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SoundSample } from '../../src/core/sound-recognition';
import { encodeWav, replay } from './audio';
import { Recorder } from './capture';
import { algorithms, conditions, type Algorithm, type Mark, type Result } from './catalog';
import { api, nameOf, outcomeText } from './ui';
import { Evidence, OnsetComparison } from './Evidence';
import { Benchmark } from './Benchmark';
import { GuidedTrial } from './GuidedTrial';
import './style.css';

function App() {
  const [names, setNames] = useState<string[]>([]),
    [loaded, setLoaded] = useState(false);
  const [ref, setRef] = useState(''),
    [probe, setProbe] = useState(''),
    [mode, setMode] = useState('template');
  const [algorithm, setAlgorithm] = useState<Algorithm>('baseline'),
    [condition, setCondition] = useState('clean');
  const [backings, setBackings] = useState<string[]>([]);
  const [background, setBackground] = useState(''),
    [personal, setPersonal] = useState(true),
    [marks, setMarks] = useState<Record<string, Mark>>({});
  const [guided, setGuided] = useState(false);
  const [recording, setRecording] = useState(false),
    [saving, setSaving] = useState(false),
    [status, setStatus] = useState('');
  const [result, setResult] = useState<Result>(),
    [evidence, setEvidence] = useState<{ sample?: SoundSample; issue?: string }>();
  const [legacy, setLegacy] = useState<{ ready: boolean; action: string | null; messages: string[] }>();
  const mic = useRef(new Recorder()),
    saveQueue = useRef(Promise.resolve()),
    alive = useRef(true);
  const activeRef = useRef(ref);
  activeRef.current = ref;
  const [markSaving, setMarkSaving] = useState(false);
  const key = 'drillwise.sound-lab.selection.v2';
  useEffect(() => {
    alive.current = true;
    void (async () => {
      const res = await fetch('/recordings/');
      if (!res.ok) throw Error('Unable to read the recording directory');
      const files: string[] = await res.json();
      let last: Record<string, string> = {};
      try {
        last = JSON.parse(localStorage.getItem(key) || '{}') ?? {};
      } catch {}
      if (!alive.current) return;
      setNames(files);
      setRef(files.includes(last.ref!) ? last.ref! : files[0] || '');
      setProbe(files.includes(last.probe!) ? last.probe! : files[0] || '');
      if (last.algorithm && Object.hasOwn(algorithms, last.algorithm))
        setAlgorithm(last.algorithm as Algorithm);
      if (last.condition && Object.hasOwn(conditions, last.condition)) setCondition(last.condition);
      setPersonal(last.personal !== 'false');
      const tracks = await api<string[]>('backgrounds', {});
      if (!alive.current) return;
      setBackings(tracks);
      if (last.background && (files.includes(last.background) || tracks.includes(last.background)))
        setBackground(last.background);
      setLoaded(true);
    })().catch((e) => setStatus(String(e)));
    const stop = () => {
      mic.current.stop();
      setRecording(false);
    };
    window.addEventListener('pagehide', stop);
    return () => {
      alive.current = false;
      stop();
      window.removeEventListener('pagehide', stop);
    };
  }, []);
  useEffect(() => {
    if (loaded)
      localStorage.setItem(
        key,
        JSON.stringify({ ref, probe, algorithm, condition, background, personal: String(personal) }),
      );
  }, [loaded, ref, probe, algorithm, condition, background, personal]);
  useEffect(() => {
    let active = true;
    setMarks({});
    if (ref)
      void api<Record<string, Mark>>('marks', { ref })
        .then((r) => {
          if (active) setMarks(r);
        })
        .catch((e) => {
          if (active) setStatus(String(e));
        });
    return () => {
      active = false;
    };
  }, [ref]);
  const selection = { ref, probe, condition, background, personal, algorithm };
  useEffect(() => {
    let active = true;
    setResult(undefined);
    if (ref && probe)
      void api<Result>('evaluate', selection)
        .then((r) => {
          if (active) setResult(r);
        })
        .catch((e) => {
          if (active)
            setResult({ algorithm, outcome: 'error', reason: String(e), source: 'Local service', ms: 0 });
        });
    return () => {
      active = false;
    };
  }, [ref, probe, algorithm, condition, background, personal, marks]);
  useEffect(() => {
    let active = true;
    setEvidence(undefined);
    setLegacy(undefined);
    if (probe) {
      const input = { probe, condition, background };
      void api<{ sample?: SoundSample; issue?: string }>('evidence', input)
        .then((r) => {
          if (active) setEvidence(r);
        })
        .catch((e) => {
          if (active) setStatus(String(e));
        });
      if (names.some((n) => n.startsWith('next-')))
        void api<NonNullable<typeof legacy>>('legacy', input)
          .then((r) => {
            if (active) setLegacy(r);
          })
          .catch((e) => {
            if (active) setStatus(String(e));
          });
    }
    return () => {
      active = false;
    };
  }, [probe, condition, background, names]);
  function start() {
    if (recording) {
      mic.current.stop();
      setRecording(false);
      setStatus('Microphone off. You can still replay your recordings.');
      return;
    }
    const live = mode === 'live';
    document.querySelectorAll('audio').forEach((a) => a.pause());
    setRecording(true);
    void mic.current.start(
      live,
      setStatus,
      (pcm) => {
        const file = 'take-' + Date.now() + '-' + crypto.randomUUID() + '.wav';
        if (!live) setSaving(true);
        saveQueue.current = saveQueue.current
          .then(async () => {
            const response = await fetch('/recordings/' + file, {
              method: 'POST',
              headers: { 'Content-Type': 'audio/wav' },
              body: encodeWav(pcm),
            });
            if (!response.ok) throw Error('Unable to save the take. Check the recording directory.');
            if (!alive.current) return;
            const checked = replay(pcm);
            setNames((old) => [...old, file]);
            setProbe(file);
            setCondition('clean');
            if (!live && checked.sample) {
              setRef(file);
              setMode('live');
            }
            setStatus(
              checked.issue ||
                (live ? 'Test take saved.' : 'Reference saved. You can start continuous testing.'),
            );
          })
          .catch((e) => setStatus(String(e)))
          .finally(() => {
            if (alive.current) setSaving(false);
          });
      },
      (message) => {
        setRecording(false);
        setStatus(message);
      },
    );
  }
  async function label(mark: Mark) {
    setMarkSaving(true);
    try {
      await api('label', { ref, probe, mark });
      if (activeRef.current === ref) setMarks((old) => ({ ...old, [probe]: mark }));
    } catch (e) {
      setStatus(String(e));
    } finally {
      setMarkSaving(false);
    }
  }
  const options = names.map((n) => (
    <option key={n} value={n}>
      {nameOf(n)}
    </option>
  ));
  const preview = '/lab/mix?' + new URLSearchParams({ probe, condition, background });
  return (
    <>
      <header>
        <p className="brand">Drillwise</p>
        <h1>Sound Remote Lab</h1>
        <a href="./">Back to live test</a>
      </header>
      <section className="capture">
        <div>
          <h2>Recording</h2>
          <p role="status">
            {status || 'Turn on the microphone and wait for the prompt before making a short sound.'}
          </p>
        </div>
        <div className="controls">
          <label>
            Recording mode
            <select
              aria-label="Recording mode"
              value={mode}
              disabled={recording || saving}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="template">Record reference sound</option>
              <option value="live" disabled={!ref}>
                Continuous testing
              </option>
            </select>
          </label>
          <button disabled={!loaded || saving} onClick={start}>
            {recording
              ? 'Turn off microphone'
              : mode === 'live'
                ? 'Start continuous testing'
                : 'Record reference sound'}
          </button>
          <button
            disabled={!loaded || recording || saving}
            onClick={() => {
              document.querySelectorAll('audio').forEach((audio) => audio.pause());
              setGuided(true);
            }}
          >
            Open live test
          </button>
        </div>
      </section>
      {guided && (
        <GuidedTrial
          method={algorithm}
          onRecording={(file) => setNames((old) => [...old, file])}
          onInspect={(template, file, method) => {
            setRef(template);
            setProbe(file);
            setCondition('clean');
            setAlgorithm(method);
          }}
          onClose={() => setGuided(false)}
        />
      )}
      {names.length > 0 && (
        <>
          <section>
            <div className="heading">
              <h2>Matcher comparison</h2>
              <span>{names.length} local recordings</span>
            </div>
            <div className="controls">
              <label>
                Reference sound
                <select aria-label="Reference sound" value={ref} onChange={(e) => setRef(e.target.value)}>
                  {!ref && <option value="">Choose a valid reference</option>}
                  {options}
                </select>
              </label>
              <label>
                Current test take
                <select
                  aria-label="Current test take"
                  value={probe}
                  onChange={(e) => setProbe(e.target.value)}
                >
                  {options}
                </select>
              </label>
              <label>
                Algorithm
                <select
                  aria-label="Algorithm"
                  value={algorithm}
                  onChange={(e) => setAlgorithm(e.target.value as Algorithm)}
                >
                  {Object.entries(algorithms).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Noise condition
                <select
                  aria-label="Noise condition"
                  value={condition}
                  onChange={(e) => setCondition(e.target.value)}
                >
                  {Object.entries(conditions).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Backing track
                <select
                  aria-label="Backing track"
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                >
                  <option value="">Synthetic practice backing</option>
                  {backings.map((track) => (
                    <option key={track} value={track}>
                      {track}
                    </option>
                  ))}
                  {options}
                </select>
              </label>
              <label>
                Test take label
                <select
                  aria-label="Test take label"
                  disabled={markSaving || ref === probe}
                  value={marks[probe] || ''}
                  onChange={(e) => void label(e.target.value as Mark)}
                >
                  <option value="">Unlabeled</option>
                  <option value="test-positive">Same sound · Test</option>
                  <option value="test-negative">Other sound or background · Test</option>
                  <option value="cal-positive">Same sound · Calibration</option>
                  <option value="cal-negative">Other sound or background · Calibration</option>
                </select>
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
              Use calibration examples for this reference
            </label>
            {probe && (
              <audio aria-label="Listen to algorithm input" controls preload="metadata" src={preview} />
            )}
            <div className="verdict" aria-label="Match result">
              {result ? (
                <>
                  <strong>{outcomeText[result.outcome]}</strong> · {result.reason}
                  <p>
                    {result.source} · {result.ms} ms{result.cached && ' (cached)'}{' '}
                    {result.score !== undefined && ' · Score ' + result.score.toPrecision(4)}
                    {result.threshold !== undefined && ' · Threshold ' + result.threshold.toPrecision(4)}
                    {result.range &&
                      ' · Match interval ' + result.range.map((s) => s.toFixed(3)).join('–') + ' s'}
                  </p>
                </>
              ) : (
                'Evaluating…'
              )}
            </div>
            {result?.onsets && result.duration && (
              <OnsetComparison
                aubio={result.onsets}
                baseline={result.baselineOnsets || []}
                duration={result.duration}
              />
            )}
            {evidence?.sample && <Evidence sample={evidence.sample} />}
            {legacy?.ready && algorithm === 'baseline' && (
              <details>
                <summary>Legacy three-command profile · {legacy.action || 'No trigger'}</summary>
                {legacy.messages.map((m) => (
                  <p key={m}>{m}</p>
                ))}
              </details>
            )}
            {legacy && !legacy.ready && legacy.messages.length > 0 && (
              <small>{legacy.messages.join(' ')}</small>
            )}
          </section>
          <Benchmark
            selection={selection}
            marks={marks}
            onInspect={(n, c, a) => {
              setProbe(n);
              setCondition(c);
              setAlgorithm(a);
            }}
          />
        </>
      )}
      <footer>
        Original WAV files are saved in <code>artifacts/sound-lab/</code>.
      </footer>
    </>
  );
}
function SimpleLab() {
  return (
    <>
      <header>
        <p className="brand">Drillwise</p>
        <h1>Sound Remote Test</h1>
      </header>
      <GuidedTrial method="baseline" />
      <p>
        <a href="?view=advanced">Advanced benchmark</a>
      </p>
    </>
  );
}

const advanced = new URLSearchParams(window.location.search).get('view') === 'advanced';
createRoot(document.getElementById('root')!).render(advanced ? <App /> : <SimpleLab />);
