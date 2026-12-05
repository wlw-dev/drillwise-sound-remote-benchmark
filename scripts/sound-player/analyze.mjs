// Replay only the frames the live gate actually heard. Once the real player
// toggled, its subsequent acoustic input is no longer a counterfactual trial.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as current from '../../../drill-wise/src/core/sound-recognition.ts';

export async function analyze(directory, engine = current, match = engine.matchReferencePair) {
  const metadata = async name => JSON.parse(await readFile(path.join(directory, name, 'details.json'), 'utf8'));
  const calibration = await metadata('enrollment');
  const takes = calibration.segments.filter(segment => segment.accepted).map(segment => segment.sample);
  if (takes.length !== 2 || calibration.issue) throw Error('本次录制未完成两遍校准');
  const files = (await readdir(directory)).filter(name => /^trial-[1-8]$/.test(name)).sort();
  const gate = new engine.SoundCommandGate(), noise = new engine.NoiseTracker();
  const playback = new engine.PlaybackInputFilter();
  const results = [];
  for (const name of files) {
    const d = await metadata(name);
    if (d.partial) continue;
    const wav = await readFile(path.join(directory, name, 'wave.wav'));
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const rate = view.getUint32(24, true);
    const mic = new Float32Array((wav.length - 44) / 8), ref = new Float32Array(mic.length);
    for (let i = 0; i < mic.length; i++) {
      mic[i] = view.getFloat32(44 + 8 * i, true);
      ref[i] = view.getFloat32(48 + 8 * i, true);
    }
    let maxRms = 0, hit;
    const candidates = [];
    gate.setWindow(name);
    for (const [time, end, hasRef, playing, active] of d.frames) {
      const a = mic.subarray(end - engine.FFT_SIZE, end), b = ref.subarray(end - engine.FFT_SIZE, end);
      let f;
      if (playing) {
        f = playback.frame(a, hasRef ? b : undefined, rate, time);
      } else {
        playback.reset();
        f = engine.soundFrame(a, rate);
      }
      noise.push(f.rms);
      if (active && (d.prompt === undefined || time >= d.prompt)) {
        const rms = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0) / a.length);
        maxRms = Math.max(maxRms, rms);
      }
      if (!active || hit) continue;
      let winner;
      const action = gate.detect(f, time, takes, noise.value, !!playing, (sample, verifySource, compress, segment, input, original) => {
        if (segment.start > d.closeAt) return null;
        const ok = match(sample, takes, verifySource, compress, original, !!playing);
        const event = { ...segment, input, verifySource, distances: takes.map(take => engine.soundDistance(sample, take)),
          strokes: engine.soundStrokeEvidence(sample).onsets, matched: !!ok };
        candidates.push(event);
        if (ok) winner = event;
        return ok;
      });
      if (action) hit = { at: time, ...winner };
    }
    const classify = (activeHit) => !activeHit ? '未触发' : d.type === 'control' ? '误触' :
      activeHit.start < d.prompt ? '提前触发' : '命中';
    const live = d.hit?.afterCue && !d.toggled ? '播放器未切换' : classify(d.hit);
    // A live match stops detection immediately. A different recognizer can
    // reject that event but cannot establish what it would hear afterward.
    const lastActive = d.frames.findLast(frame => frame[4])?.[0];
    const truncated = !hit && !!d.hit && lastActive < d.closeAt;
    const replay = truncated ? '有效录音已截断' : classify(hit);
    const reported = d.cueReport === 'yes' ? '发出了' : d.cueReport === 'no' ? '没有发出' :
      d.cueReport === 'outside' ? '仅提示外发出' : d.cueReport === 'unknown' ? '不确定' : '无标注';
    const reportResult = d.cueReport === 'no' ? (hit ? '误触' : truncated ? replay : '无触发') :
      d.cueReport === 'yes' && d.type !== 'control' ? replay :
      d.cueReport === 'yes' ? '对照期间发声' : d.cueReport === 'outside' ? '提示时段无有效试次' : '未确认';
    results.push({ name, type: d.type, live, replay, reported, reportResult, maxRms, candidates });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw Error('请提供 artifacts/sound-player 下的一轮录音目录');
  const rows = await analyze(process.argv[2]);
  console.table(rows.map(row => ({ 轮次: row.name, 条件: row.type, 现场: row.live, 回放: row.replay, 发声自报: row.reported, 按标注核对: row.reportResult,
    候选数: row.candidates.length, 采集峰值RMS: +row.maxRms.toFixed(4) })));
}
