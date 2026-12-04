import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { SoundSample } from '../../src/core/sound-recognition';
import { encodeWav, replay } from './audio';
import { Recorder } from './capture';
import { algorithms, conditions, type Algorithm, type Mark, type Result } from './catalog';
import { api, nameOf, outcomeText } from './ui';
import { Evidence, OnsetComparison } from './Evidence';
import { Benchmark } from './Benchmark';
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
      if (!res.ok) throw Error('无法读取录音目录');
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
            setResult({ algorithm, outcome: 'error', reason: String(e), source: '本机服务', ms: 0 });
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
      setStatus('麦克风已关闭，可以继续回放。');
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
            if (!response.ok) throw Error('保存失败，请检查本机录音目录');
            if (!alive.current) return;
            const checked = replay(pcm);
            setNames((old) => [...old, file]);
            setProbe(file);
            setCondition('clean');
            if (!live && checked.sample) {
              setRef(file);
              setMode('live');
            }
            setStatus(checked.issue || (live ? '已保存试音。' : '已保存模板，可以连续试音。'));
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
        <h1>声音遥控调试</h1>
      </header>
      <section className="capture">
        <div>
          <h2>录音</h2>
          <p role="status">{status || '开启麦克风，等发声提示后录一个短声音。'}</p>
        </div>
        <div className="controls">
          <label>
            采集模式
            <select
              aria-label="采集模式"
              value={mode}
              disabled={recording || saving}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="template">录制参考声音</option>
              <option value="live" disabled={!ref}>
                连续试音
              </option>
            </select>
          </label>
          <button disabled={!loaded || saving} onClick={start}>
            {recording ? '关闭麦克风' : mode === 'live' ? '开始连续试音' : '录制参考声音'}
          </button>
        </div>
      </section>
      {names.length > 0 && (
        <>
          <section>
            <div className="heading">
              <h2>匹配对照</h2>
              <span>{names.length} 段本机录音</span>
            </div>
            <div className="controls">
              <label>
                参考声音
                <select aria-label="参考声音" value={ref} onChange={(e) => setRef(e.target.value)}>
                  {!ref && <option value="">选择有效模板</option>}
                  {options}
                </select>
              </label>
              <label>
                当前试音
                <select aria-label="当前试音" value={probe} onChange={(e) => setProbe(e.target.value)}>
                  {options}
                </select>
              </label>
              <label>
                算法
                <select
                  aria-label="算法"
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
                干扰条件
                <select
                  aria-label="干扰条件"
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
                混音背景
                <select
                  aria-label="混音背景"
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                >
                  <option value="">合成练琴伴奏</option>
                  {backings.map((track) => (
                    <option key={track} value={track}>
                      {track}
                    </option>
                  ))}
                  {options}
                </select>
              </label>
              <label>
                试音标注
                <select
                  aria-label="试音标注"
                  disabled={markSaving || ref === probe}
                  value={marks[probe] || ''}
                  onChange={(e) => void label(e.target.value as Mark)}
                >
                  <option value="">未标注</option>
                  <option value="test-positive">同一种声音 · 测试</option>
                  <option value="test-negative">其他声音／背景 · 测试</option>
                  <option value="cal-positive">同一种声音 · 校准</option>
                  <option value="cal-negative">其他声音／背景 · 校准</option>
                </select>
              </label>
            </div>
            <label className="check">
              <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
              使用本模板的校准样本
            </label>
            {probe && <audio aria-label="试听算法输入" controls preload="metadata" src={preview} />}
            <div className="verdict" aria-label="匹配结果">
              {result ? (
                <>
                  <strong>{outcomeText[result.outcome]}</strong> · {result.reason}
                  <p>
                    {result.source} · {result.ms} ms{result.cached && '（复用匹配结果）'}{' '}
                    {result.score !== undefined && ' · 分数 ' + result.score.toPrecision(4)}
                    {result.threshold !== undefined && ' · 门槛 ' + result.threshold.toPrecision(4)}
                    {result.range && ' · 匹配区间 ' + result.range.map((s) => s.toFixed(3)).join('–') + ' s'}
                  </p>
                </>
              ) : (
                '正在计算…'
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
                <summary>旧三指令配置 · {legacy.action || '未触发'}</summary>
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
        原始 WAV 保存在 <code>artifacts/sound-lab/</code>。
      </footer>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
