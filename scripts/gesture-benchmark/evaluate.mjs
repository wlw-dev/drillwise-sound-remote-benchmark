import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commandName, decodeRecording, FFT, HOP, RATE, matchesControl, validateMetadata } from './format.mjs';
import { profileSets, regressionProblems } from './score.mjs';

const bench = fileURLToPath(new URL('../../', import.meta.url));
const ext = resolve(process.env.DRILLWISE_EXTENSION_DIR ?? join(bench, '../drill-wise'));
const library = resolve(process.env.DRILLWISE_GESTURE_DATA ?? join(bench, 'artifacts/gesture-benchmark'));
const actionKeys = ['next', 'previous', 'pause'];
const mode = process.argv[2] ?? 'report';
if (!['report', 'check', 'baseline', 'release'].includes(mode)) throw Error('Expected report, check, baseline or release');

const takesDirectory = join(library, 'takes');
const entries = (await readdir(takesDirectory, { withFileTypes: true }).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return [];
})).filter(item => item.isDirectory() && /^[0-9a-f-]{36}$/.test(item.name)).map(item => item.name).sort();

const digest = createHash('sha256');
const sourceHashes = new Set();
const records = [];
for (const id of entries) {
  const dir = join(takesDirectory, id);
  const raw = await readFile(join(dir, 'take.json'));
  const stored = JSON.parse(raw);
  if (stored.origin) continue;
  const wav = await readFile(join(dir, 'take.wav'));
  const samples = decodeRecording(wav);
  const info = validateMetadata(stored, samples.length / RATE / 2);
  const hash = createHash('sha256').update(wav).digest('hex');
  if (sourceHashes.has(hash)) throw Error(`重复录音 ${id}。请用独立录制，避免校准与验证共用同一波形。`);
  sourceHashes.add(hash);
  digest.update(id).update(raw).update(hash);
  records.push({ id, info, command: commandName(info.name), samples, created: String(stored.created ?? '') });
}
if (!records.length) throw Error('还没有自己的录音。请先在评测台录制。');

const sessions = records.filter(item => item.info.role === 'session');
const trials = records.filter(item => item.info.role !== 'session');
for (const session of sessions) {
  const group = JSON.stringify(session.info.windows.slice(1).map(window => window.name).sort());
  for (const [index, window] of session.info.windows.entries()) {
    trials.push({ id: `${session.id}:${index}`, session, group, command: window.name,
      info: { role: window.name ? 'probe' : 'control', mode: 'speaker', from: window.from, until: window.until } });
  }
}
const commands = [...new Set(trials.filter(x => x.info.role === 'enroll' || x.info.role === 'probe').map(x => x.command))].sort();
const unavailable = [];
if (commands.length < 3) unavailable.push('至少需要三种命令');
for (const name of commands) {
  const mine = trials.filter(x => x.command === name);
  if (mine.filter(x => x.info.role === 'enroll').length < 2) unavailable.push(`${name} 缺两遍独立校准`);
  for (const scene of ['quiet', 'speaker']) if (!mine.some(x => x.info.role === 'probe' && x.info.mode === scene)) {
    unavailable.push(`${name} 缺${scene === 'quiet' ? '安静' : '外放'}验证`);
  }
}
if (!trials.some(x => x.info.role === 'control')) unavailable.push('缺少纯音乐对照');
if (!trials.some(x => x.info.role === 'reject')) unavailable.push('缺少明确应拒绝的声音');

const source = name => pathToFileURL(join(ext, 'src/core', name + '.ts')).href;
try { await readFile(new URL(source('transient-remote'))); } catch (error) {
  if (error.code === 'ENOENT') throw Error(`扩展目录 ${ext} 缺少当前实测版的 transient-remote.ts。请指定包含该实现的工作区。`);
  throw error;
}
const requireFromProduct = createRequire(join(ext, 'package.json'));
const ort = requireFromProduct('onnxruntime-web/wasm');
const [{ NoiseTracker, PlaybackInputFilter, soundFrame }, { TransientCapture, calibrateTransientRecordings, transientConflict, matchTransient },
  { inspectSound }] = await Promise.all(['sound-recognition', 'transient-remote', 'sound-model-inference'].map(name => import(source(name))));
ort.env.wasm.numThreads = 1;
const model = await ort.InferenceSession.create(new Uint8Array(await readFile(join(ext, 'public/sound-remote/yamnet.onnx'))));

async function candidates(record, useReference) {
  const { info, samples } = record;
  const capture = new TransientCapture(), filter = new PlaybackInputFilter(), noise = new NoiseTracker();
  const inSpeaker = info.mode === 'speaker';
  const mic = new Float32Array(FFT), ref = new Float32Array(FFT);
  const results = [];
  let floorFirstReady = false;
  for (let frameIndex = 0, end = FFT; end <= samples.length / 2; frameIndex++, end += HOP) {
    for (let i = 0, sourceAt = 2 * (end - FFT); i < FFT; i++, sourceAt += 2) {
      mic[i] = samples[sourceAt];
      ref[i] = samples[sourceAt + 1];
    }
    const time = (end - FFT) * 1000 / RATE;
    if (time > (info.until + 1.15) * 1000) break;
    const frame = inSpeaker ? filter.frame(mic, useReference && info.cadence[frameIndex] ? ref : undefined, RATE, time) : soundFrame(mic, RATE);
    noise.push(frame.rms);
    if (!floorFirstReady) {
      if (!noise.ready) continue;
      floorFirstReady = true;
      // Enrollment uses the same ambient check as the product setup screen.
      if (info.role === 'enroll' && noise.ambient > 0.02) return [];
      continue;
    }
    const center = (FFT - HOP) / 2;
    const pcm = frame.residual ?? mic.slice(center, center + HOP);
    const event = capture.accept(frame, time, noise.value, pcm, inSpeaker);
    if (event && event.start <= info.until * 1000) {
      const { eligibility } = await inspectSound(model, event.pcm, RATE);
      results.push({ ...event, eligibility, at: time, inWindow: event.start >= info.from * 1000 });
    }
  }
  return results;
}

function makeStats() { return { positive: 0, correct: 0, missed: 0, wrong: 0, uncalibrated: 0, negative: 0, false: 0, controlHours: 0, falseControlTakes: 0, controlTakes: 0 }; }
const conditions = ['quiet', 'speaker', 'without-reference'];
const stats = Object.fromEntries(conditions.map(key => [key, makeStats()]));
const cases = [], enrollments = [], confusion = {}, latencies = [];
const falseControlTakes = new Set(), controlExposure = new Set();
try {
  for (const item of records) {
    item.events = await candidates(item, true);
    if (item.info.mode === 'speaker') item.noReference = await candidates(item, false);
    console.error(`已分析 ${item.info.name} · ${item.info.role} · ${item.id.slice(0, 8)}`);
  }
  // Preserve playback filter and noise state from the start of the session.
  // Slice candidate events by their onset only after the full dual-track replay.
  for (const item of trials) {
    if (!item.session) continue;
    const inside = event => event.start >= item.info.from * 1000 && event.start < item.info.until * 1000;
    item.events = item.session.events.filter(inside);
    item.noReference = item.session.noReference.filter(inside);
  }
  const trained = new Map();
  for (const label of commands) {
    const examples = records.filter(x => x.info.role === 'enroll' && x.command === label)
      .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id))
      .map(item => ({ id: item.id, timely: item.events.filter(event => event.inWindow) }));
    const samples = examples.map(({ timely }) =>
      timely.filter(event => event.eligibility === 'eligible').map(event => event.take)).filter(takes => takes.length);
    // Find a shared pattern in two independent recordings, with one optional retry.
    const pair = calibrateTransientRecordings(samples.slice(0, 3));
    for (const { id, timely } of examples) {
      const event = timely.find(candidate => pair?.includes(candidate.take)) ?? (timely.length === 1 ? timely[0] : undefined);
      const result = event?.eligibility ?? (timely.length ? 'multiple' : 'no-event');
      enrollments.push({ id, label, result });
      cases.push({ key: `enroll:${id}`, result: result === 'eligible' ? 'correct' : 'missed' });
    }
    if (pair) trained.set(label, pair);
    cases.push({ key: `pair:${label}`, result: pair ? 'correct' : 'uncalibrated' });
  }

  const conflicts = new Set();
  for (let i = 0; i < commands.length; i++) for (const other of commands.slice(i + 1)) {
    const name = commands[i], left = trained.get(name), right = trained.get(other);
    const key = JSON.stringify([name, other]);
    const result = !left || !right ? 'uncalibrated' :
      transientConflict(left, { next: left, previous: right, pause: [] }, 'next') ? 'conflict' : 'correct';
    cases.push({ key: 'separate:' + key, result });
    if (result === 'conflict') conflicts.add(key);
  }
  // A continuous session is scored against its three prompted commands.
  const groups = new Set([...profileSets(commands).map(group => JSON.stringify(group)), ...trials.flatMap(item => item.group ? [item.group] : [])]);
  for (const groupKey of groups) {
    const group = JSON.parse(groupKey);
    const profile = Object.fromEntries(actionKeys.map((key, i) => [key, trained.get(group[i]) ?? []]));
    const ready = actionKeys.every(key => profile[key].length === 2) &&
      !group.some((name, i) => group.slice(i + 1).some(other => conflicts.has(JSON.stringify([name, other]))));
    for (const item of trials) {
      if (item.info.role === 'enroll' || (item.group && item.group !== groupKey)) continue;
      const expectIndex = item.info.role === 'probe' ? group.indexOf(item.command) : -1;
      const expected = expectIndex < 0 ? null : group[expectIndex];
      const variants = item.noReference ? [['speaker', item.events], ['without-reference', item.noReference]] : [['quiet', item.events]];
      for (const [condition, events] of variants) {
        const row = stats[condition];
        row[expected ? 'positive' : 'negative']++;
        const key = JSON.stringify([condition, group, item.id]);
        if (!ready) {
          row.uncalibrated++;
          cases.push({ key, result: 'uncalibrated', expected });
          continue;
        }
        if (item.info.role === 'control') controlExposure.add(condition + ':' + item.id);
        let predicted = null, hit;
        for (const event of events) {
          if (event.eligibility !== 'eligible') continue;
          const action = matchTransient(event, profile);
          if (action) { predicted = group[actionKeys.indexOf(action)]; hit = event; break; }
        }
        const result = expected ? predicted === expected && hit?.inWindow ? 'correct' : predicted ? 'wrong' : 'missed' :
          predicted ? 'false' : 'rejected';
        if (result !== 'rejected') row[result]++;
        if (result === 'false' && item.info.role === 'control') falseControlTakes.add(condition + ':' + item.id);
        if (result === 'correct') latencies.push(hit.at - hit.end);
        const from = expected ?? '应拒绝';
        const to = predicted ?? '无触发';
        const rowOfMatrix = confusion[condition] ??= Object.create(null);
        const counts = rowOfMatrix[from] ??= Object.create(null);
        counts[to] = (counts[to] ?? 0) + 1;
        cases.push({ key, result, expected, predicted, ...(hit ? { inWindow: hit.inWindow, closingMs: hit.at - hit.end,
          ...(item.session ? { triggerAt: hit.at / 1000 } : {}) } : {}) });
      }
    }
  }
} finally { await model.release(); }

for (const condition of conditions) {
  const row = stats[condition];
  for (const item of trials) if (controlExposure.has(condition + ':' + item.id)) {
    row.controlTakes++;
    row.controlHours += (item.info.until - item.info.from) / 3600;
    if (falseControlTakes.has(condition + ':' + item.id)) row.falseControlTakes++;
  }
  row.recall = row.positive ? row.correct / row.positive : null;
  row.wrongRate = row.positive ? row.wrong / row.positive : null;
  row.falseControlTakesPerHour = row.controlHours ? row.falseControlTakes / row.controlHours : null;
}
// A pair is compared in the same three-action profile and on the reference-enabled path.
const byId = new Map(trials.map(item => [item.id, item.info]));
const caseByKey = new Map(cases.map(item => [item.key, item]));
const pairedSpeaker = { total: 0, evaluated: 0, correct: 0, clean: 0 };
for (const item of cases) {
  if (!item.expected || !item.key.startsWith('[')) continue;
  const [condition, group, id] = JSON.parse(item.key);
  const info = byId.get(id);
  if (condition !== 'speaker' || !info?.controlId || !matchesControl(info, byId.get(info.controlId))) continue;
  const control = caseByKey.get(JSON.stringify([condition, group, info.controlId]));
  pairedSpeaker.total++;
  if (item.result !== 'uncalibrated' && control && control.result !== 'uncalibrated') pairedSpeaker.evaluated++;
  if (item.result === 'correct') {
    pairedSpeaker.correct++;
    if (control?.result === 'rejected') pairedSpeaker.clean++;
  }
}
const continuousSpeaker = sessions.map(session => {
  const group = session.info.windows.slice(1).map(window => window.name).sort();
  return { id: session.id, name: session.info.name, created: session.created, track: session.info.track,
    offset: session.info.offset, volume: session.info.volume, seed: session.info.seed, capture: session.info.capture,
    windows: session.info.windows.map((window, index) => ({ ...window,
      withReference: caseByKey.get(JSON.stringify(['speaker', group, `${session.id}:${index}`])),
      withoutReference: caseByKey.get(JSON.stringify(['without-reference', group, `${session.id}:${index}`])),
    })) };
});
const commit = execFileSync('git', ['-C', ext, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = !!execFileSync('git', ['-C', ext, 'status', '--porcelain'], { encoding: 'utf8' }).trim();
latencies.sort((a, b) => a - b);
const report = { version: 1, dataset: digest.digest('hex'), engine: { commit, dirty }, unavailable, enrollments,
  stats, pairedSpeaker, continuousSpeaker, confusion, closingP95Ms: latencies[Math.ceil(0.95 * latencies.length) - 1] ?? null, cases };
const out = join(library, 'reports');
await mkdir(out, { recursive: true });
const serialize = JSON.stringify(report, null, 2) + '\n';
const target = join(out, 'latest.json'), temporary = target + '.' + process.pid + '.tmp';
await writeFile(temporary, serialize, { mode: 0o600 });
await rename(temporary, target);
console.table(stats);
console.log('详细结果', target);
if (unavailable.length) console.error('覆盖不足', unavailable.join('；'));
if (mode !== 'report' && unavailable.length) process.exitCode = 1;
else if (mode === 'baseline') {
  if (!stats.quiet.correct || !stats.speaker.correct || !cases.some(x => x.result === 'rejected')) throw Error('基线需至少包含安静与外放正确命中、成功拒识各一条。');
  await writeFile(join(library, 'baseline.json'), serialize, { mode: 0o600 });
  console.log('基线已更新', join(library, 'baseline.json'));
} else if (mode === 'check') {
  const previous = await readFile(join(library, 'baseline.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw Error('缺少已审核的基线。先运行 npm run gesture:evaluate，复核后运行 npm run gesture:baseline。');
  });
  const problems = regressionProblems(JSON.parse(previous), report);
  if (problems.length) { console.error(problems.join('\n')); process.exitCode = 1; }
  else console.log('评测结果未回退。');
} else if (mode === 'release') {
  // With zero events, ~15 independent hours give a one-sided 95% upper
  // bound near 0.2/h under a Poisson model. Positive collections stay separate.
  const fails = stats.quiet.recall < 0.95 || stats.speaker.recall < 0.9 || stats.quiet.wrongRate > 0.01 ||
    stats.speaker.wrongRate > 0.01 || stats.speaker.controlHours < 15 || stats.speaker.falseControlTakes > 0 ||
    report.closingP95Ms === null || report.closingP95Ms > 800;
  if (fails) { console.error('未达离线发布标准。真实播放器端到端延迟仍须另测。'); process.exitCode = 1; }
  else console.log('达到离线发布标准。真实播放器端到端延迟仍须另测。');
}
