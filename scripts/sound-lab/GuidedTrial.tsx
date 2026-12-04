import { useEffect, useRef, useState } from 'react';
import { SOUND_SAMPLE_RATE, SOUND_ACCEPT_DISTANCE, soundDistance } from '../../src/core/sound-recognition';
import { encodeWav, replay } from './audio';
import { Recorder } from './capture';
import { algorithms, type Algorithm, type Result } from './catalog';
import { practice } from './mix';
import { api, outcomeText } from './ui';

const testRounds = 4;
type Verdict = { outcome: Result['outcome']; reason: string; template: string };
type Round = { file: string; results: Partial<Record<Algorithm, Verdict>> };

async function storeTake(pcm: Float32Array) {
  const file = 'take-' + Date.now() + '-' + crypto.randomUUID() + '.wav';
  const response = await fetch('/recordings/' + file, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: encodeWav(pcm),
  });
  if (!response.ok) throw Error('Unable to save the recording.');
  return file;
}

async function evaluate(
  refs: string[],
  probe: string,
  algorithm: Algorithm,
  signal: AbortSignal,
): Promise<Verdict> {
  try {
    const results = await Promise.all(
      refs.map((ref) =>
        api<Result>('evaluate', { ref, probe, algorithm, condition: 'clean', personal: false }, signal),
      ),
    );
    const priority = ['error', 'segment', 'miss', 'diagnostic', 'match'];
    const index = results.reduce(
      (worst, result, i) =>
        priority.indexOf(result.outcome) < priority.indexOf(results[worst]!.outcome) ? i : worst,
      0,
    );
    return {
      outcome: results[index]!.outcome,
      template: refs[index]!,
      reason: results.map((result, i) => 'Reference ' + (i + 1) + ' · ' + result.reason).join(' | '),
    };
  } catch (error) {
    return { outcome: 'error', reason: String(error), template: refs[0]! };
  }
}

export function GuidedTrial({
  method,
  onRecording,
  onInspect,
  onClose,
}: {
  method: Algorithm;
  onRecording?: (file: string) => void;
  onInspect?: (template: string, file: string, method: Algorithm) => void;
  onClose?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const recorder = useRef(new Recorder());
  const current = useRef<AbortController>();
  const playback = useRef<AudioContext>();
  const [algorithm, setAlgorithm] = useState<Algorithm>(method);
  const [templates, setTemplates] = useState<string[]>([]);
  const [rows, setRows] = useState<Round[]>([]);
  const [phase, setPhase] = useState('Ready to record your reference');
  const [running, setRunning] = useState(false);
  const [wave, setWave] = useState<number[]>([]);

  function release() {
    recorder.current.stop();
    const context = playback.current;
    playback.current = undefined;
    if (context && context.state !== 'closed') void context.close();
  }
  useEffect(() => {
    dialog.current?.showModal();
    const stop = () => {
      current.current?.abort();
      release();
    };
    window.addEventListener('pagehide', stop);
    return () => {
      stop();
      window.removeEventListener('pagehide', stop);
    };
  }, []);

  function compare(refs: string[], probe: string, id: Algorithm, signal: AbortSignal) {
    void evaluate(refs, probe, id, signal).then((verdict) => {
      if (!signal.aborted)
        setRows((old) =>
          old.map((row) =>
            row.file === probe ? { ...row, results: { ...row.results, [id]: verdict } } : row,
          ),
        );
    });
  }

  function select(id: Algorithm) {
    setAlgorithm(id);
    const signal = current.current?.signal;
    if (signal)
      for (const row of rows) {
        if (!row.results[id]) compare(templates, row.file, id, signal);
      }
  }

  function start() {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setRows([]);
    setTemplates([]);
    setRunning(true);
    setPhase('Starting the microphone…');
    const references: Float32Array[] = [];
    let savedReferences: Promise<string[]> = Promise.resolve([]);
    let saves = Promise.resolve();
    let gain: GainNode | undefined;

    const finish = (error?: string) => {
      if (signal.aborted) return;
      release();
      setWave([]);
      setPhase(error || 'Test complete · Microphone off');
      void saves
        .catch((problem) => {
          if (!signal.aborted) setPhase(String(problem));
        })
        .finally(() => {
          if (!signal.aborted) setRunning(false);
        });
    };

    void (async () => {
      // Unlock playback during the user gesture so music can start automatically after enrollment.
      const context = new AudioContext();
      playback.current = context;
      const buffer = context.createBuffer(1, SOUND_SAMPLE_RATE * 2, SOUND_SAMPLE_RATE);
      buffer.copyToChannel(
        Float32Array.from({ length: buffer.length }, (_, i) => practice(i / SOUND_SAMPLE_RATE)),
        0,
      );
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(context.destination);
      source.start();
      await context.resume();
      if (signal.aborted) return;
      const cueTimes = [1.6, 1.6, ...Array.from({ length: testRounds }, () => 1.2 + Math.random() * 0.9)];
      await recorder.current.guided(
        cueTimes,
        (round, cue) => {
          const testing = round >= 2;
          if (testing && gain) gain.gain.setTargetAtTime(0.2, gain.context.currentTime, 0.02);
          setPhase(
            testing
              ? `Music trial ${round - 1} / ${testRounds} · ${cue ? 'Repeat the sound now' : 'Wait for the cue'}`
              : `Reference take ${round + 1} / 2 · ${cue ? 'Make your control sound now' : 'Get ready'}`,
          );
        },
        (round, pcm) => {
          if (round < 2) {
            references.push(pcm);
            if (round === 0) return;
            const [a, b] = references.map((take) => replay(take));
            if (!a?.sample || !b?.sample || soundDistance(a.sample, b.sample) > SOUND_ACCEPT_DISTANCE) {
              finish(
                a?.issue ||
                  b?.issue ||
                  'The reference takes differ too much. Try again with similar timing and volume.',
              );
              return;
            }
            savedReferences = Promise.all(references.map(storeTake)).then((refs) => {
              if (!signal.aborted) {
                refs.forEach((file) => onRecording?.(file));
                setTemplates(refs);
              }
              return refs;
            });
            void savedReferences.catch((error) => finish(String(error)));
            return;
          }
          saves = saves.then(async () => {
            const refs = await savedReferences;
            if (signal.aborted) return;
            const file = await storeTake(pcm);
            if (signal.aborted) return;
            onRecording?.(file);
            setRows((old) => [...old, { file, results: {} }]);
            compare(refs, file, algorithm, signal);
          });
          // Keep errors observable when all saves are collected at the end of the session.
          void saves.catch(() => {});
        },
        finish,
        setWave,
      );
    })().catch((error) => finish(String(error)));
  }

  const results = rows.flatMap((row) => row.results[algorithm] || []);
  const hits = results.filter((result) => result.outcome === 'match').length;
  const failures = results.filter((result) => result.outcome === 'error').length;
  const measured = results.length - failures;
  const content = (
    <>
      {onClose && (
        <div className="heading">
          <h2 id="guided-title">Live Sound Remote Test</h2>
          <button onClick={onClose}>Close live test</button>
        </div>
      )}
      <p>
        Record the same short control sound twice. Music will start automatically. Repeat the sound each time
        you see the prompt.
      </p>
      <div className="controls">
        <button className="trial-start" disabled={running} onClick={start}>
          {rows.length ? 'Start a new test' : 'Record control sound'}
        </button>
        {running && (
          <button
            onClick={() => {
              current.current?.abort();
              release();
              setRunning(false);
              setWave([]);
              setPhase('Test stopped · Microphone off');
              setRows([]);
            }}
          >
            Stop test
          </button>
        )}
        {rows.length > 0 && !running && (
          <label>
            Algorithm
            <select
              aria-label="Algorithm"
              value={algorithm}
              onChange={(event) => select(event.target.value as Algorithm)}
            >
              {Object.entries(algorithms).map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p className="guided-phase" role="status">
        {phase}
      </p>
      <figure className="live-wave">
        <svg viewBox="0 0 480 76" role="img" aria-label="Live microphone waveform">
          <path d="M0 19H480 M0 38H480 M0 57H480 M120 0V76 M240 0V76 M360 0V76" className="wave-grid" />
          {Array.from({ length: 24 }, (_, i) => {
            const height = Math.max(1, Math.sqrt(wave[i] || 0) * 38);
            return (
              <line
                key={i}
                x1={10 + i * 20}
                x2={10 + i * 20}
                y1={38 - height}
                y2={38 + height}
                className="wave-bar"
              />
            );
          })}
        </svg>
        <figcaption>Live microphone waveform · {wave.length ? 'Recording' : 'Idle'}</figcaption>
      </figure>
      {rows.length > 0 && (
        <section className="guided-results">
          <h3>
            {algorithm === 'aubio'
              ? 'Onset diagnostics'
              : measured
                ? 'Hit rate ' + Math.round((100 * hits) / measured) + '% (' + hits + ' / ' + measured + ')'
                : 'Waiting for results'}
          </h3>
          <p>
            {results.length} / {testRounds} rounds scored
            {failures ? ' · ' + failures + ' evaluation failures' : ''}. A round counts as a hit when both
            references meet the current threshold.
          </p>
          <ol>
            {rows.map(({ file, results: byAlgorithm }) => {
              const result = byAlgorithm[algorithm];
              return (
                <li key={file}>
                  {result ? (
                    <>
                      {onInspect ? (
                        <button
                          className={'cell ' + result.outcome}
                          onClick={() => {
                            onInspect(result.template, file, algorithm);
                            onClose?.();
                          }}
                        >
                          {outcomeText[result.outcome]}
                        </button>
                      ) : (
                        <strong>{outcomeText[result.outcome]}</strong>
                      )}{' '}
                      <span>{result.reason}</span>
                    </>
                  ) : (
                    'Evaluating…'
                  )}
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </>
  );
  if (!onClose) return <section className="guided-inline">{content}</section>;
  return (
    <dialog
      ref={dialog}
      className="guided"
      aria-labelledby="guided-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {content}
    </dialog>
  );
}
