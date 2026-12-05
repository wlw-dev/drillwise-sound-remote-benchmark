import { ChordMicrophone, microphoneErrorMessage } from '../../../drill-wise/src/core/chord-microphone';
import { EnrollmentAudio, enrollFusion, NoiseTracker, SoundCapture, SoundCommandGate, acceptsEnrollmentTake, matchReferencePair,
  soundDistance, soundStrokeEvidence } from '../../../drill-wise/src/core/sound-recognition';
import workletUrl from '../../../drill-wise/public/chord-worklet.js?url';
import { createSample } from '../../../drill-wise/tests/fixtures/sample';
import { Recording } from './recording.js';

const player = document.querySelector('#player');
const track = document.querySelector('#track');
const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
const phase = document.querySelector('#phase');
const detail = document.querySelector('#detail');
const results = document.querySelector('#results');
const labelTrials = document.querySelector('#label-trials');
const captureMode = document.querySelector('#capture-mode');
const settingsLabel = document.querySelector('#capture-settings');
if (new URLSearchParams(location.search).get('capture') === 'unprocessed') {
  captureMode.value = 'unprocessed';
  labelTrials.checked = true;
}
function captureInfo(run) {
  return { requested: run.mode, actual: microphone.captureSettings ?? null };
}
function displaySettings(info) {
  const settings = info.actual ?? {};
  const value = key => settings[key] === undefined ? '未报告' : String(settings[key]);
  settingsLabel.hidden = false;
  settingsLabel.textContent = '浏览器实际设置　回声消除 ' + value('echoCancellation') +
    '，自动增益 ' + value('autoGainControl') + '，降噪 ' + value('noiseSuppression');
}
const cueReport = document.querySelector('#cue-report');

function askAboutCue(run, type) {
  cueReport.querySelector('[value="yes"]').textContent = type === 'control' ? '发出了' : '在提示期间发出了';
  cueReport.querySelector('[value="outside"]').hidden = type === 'control';
  cueReport.hidden = false;
  return new Promise(resolve => {
    const done = answer => {
      cueReport.hidden = true;
      cueReport.onclick = null;
      run.cancelReport = undefined;
      resolve(answer);
    };
    run.cancelReport = () => done('unknown');
    cueReport.onclick = event => {
      if (event.target instanceof HTMLButtonElement) done(event.target.value);
    };
  });
}
const microphone = new ChordMicrophone(() => workletUrl);
const builtIn = createSample();
let musicUrl, session;

function loadMusic() {
  if (musicUrl) URL.revokeObjectURL(musicUrl);
  musicUrl = URL.createObjectURL(track.files[0] || builtIn);
  player.src = musicUrl;
  player.volume = 0.55;
}
track.onchange = loadMusic;
loadMusic();

function show(title, message) {
  phase.textContent = title;
  detail.textContent = message;
}
function finish(title, message) {
  session?.cancelReport?.();
  session = undefined;
  microphone.stop();
  player.pause();
  captureMode.disabled = false;
  labelTrials.disabled = false;
  track.disabled = false;
  stop.hidden = true;
  start.disabled = false;
  start.textContent = '重新录制';
  show(title, message);
}

async function interrupt(title) {
  if (!session || session.interrupted) return;
  session.interrupted = true;
  session.cancelReport?.();
  const partial = session.savePartial;
  finish(title, '已结束轮次的波形保留在本机。');
  try { await partial?.(); }
  catch (error) { if (!session) show(title, '中断片段保存失败：' + error.message); }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function enroll() {
  const run = { mode: captureMode.value, id: crypto.randomUUID(), noise: new NoiseTracker(), takes: [] };
  session = run;
  results.replaceChildren();
  player.pause();
  captureMode.disabled = true;
  settingsLabel.hidden = true;
  labelTrials.disabled = true;
  track.disabled = true;
  stop.hidden = false;
  start.disabled = true;
  show('正在打开麦克风', '请稍候。');
  const audio = new EnrollmentAudio(), capture = new SoundCapture(), wave = new Recording(), segments = [];
  let listening = false, issue = '';
  run.savePartial = () => wave.save(run.id, 'enrollment', { segments, issue: '录制中断', partial: true, capture: run.enrollmentCapture, floor: run.noise.value });
  await microphone.start((frame, time, mic, ref) => {
    run.noise.push(frame.rms);
    wave.add(time, mic, ref, false, listening, run.noise.value);
    if (run.takes.length === 2 || issue) return;
    if (!listening) {
      if (run.noise.ready && run.noise.ambient > 0.02) issue = '环境声音过大，请保持安静后重录。';
      return;
    }
    audio.push(time, mic);
    const sample = capture.accept(frame, time, run.noise.value);
    if (!sample) return;
    enrollFusion(sample, audio.clip(capture.lastSegment));
    const accepted = acceptsEnrollmentTake(run.takes[0], sample);
    segments.push({ ...capture.lastSegment, accepted, sample });
    if (!accepted) { issue = '两遍差别太大，请用相近的节奏和音量重新录两遍。'; return; }
    run.takes.push(sample);
    if (run.takes.length === 1) show('第 2 / 2 遍 · 现在发声', '已收到第一遍，请安静片刻后重复同一声音。');
  }, () => { if (session === run) void interrupt('麦克风已断开'); }, player, run.mode);
  if (session !== run) return;
  run.enrollmentCapture = captureInfo(run);
  displaySettings(run.enrollmentCapture);
  show('正在测量环境底噪', '请先保持安静。');
  const deadline = performance.now() + 20000;
  while (session === run && !issue && !run.noise.ready && performance.now() < deadline) await sleep(60);
  if (session !== run) return;
  if (run.noise.ready && !issue) {
    listening = true;
    show('第 1 / 2 遍 · 现在发声', '先安静片刻，再发出你选的声音。');
  }
  const listeningDeadline = performance.now() + 20000;
  while (session === run && !issue && run.takes.length < 2 && performance.now() < listeningDeadline) await sleep(60);
  if (session !== run) return;
  microphone.stop();
  if (run.takes.length !== 2 && !issue) issue = '录制超时，请保持安静后重试。';
  run.savePartial = undefined;
  await wave.save(run.id, 'enrollment', { segments, issue, capture: run.enrollmentCapture, floor: run.noise.value });
  if (session !== run) return;
  if (issue) { finish('需要重新录制', issue); return; }
  run.ready = true;
  start.textContent = '开始检测';
  start.disabled = false;
  show('两遍控制音已录好', '点击开始检测。共八组：六组按提示发声，两组只听音乐。');
}

function rejectedReason(trial, endPending) {
  const candidates = trial.events.filter(e => trial.prompt === undefined || e.start >= trial.prompt);
  if (candidates.some(e => e.matched && e.verifySource)) return '声音匹配，视频来源检查未通过';
  if (candidates.length) {
    const closest = Math.min(...candidates.map(e => Math.max(...e.distances)));
    return '收到了完整声音，未匹配两遍示范（最近距离 ' + closest.toFixed(3) + '）';
  }
  if (!trial.postFrames) return '提示后没有音频帧';
  if (endPending) return '收音尚未形成完整片段';
  return '未截出完整指令，可对照波形与门槛';
}

async function test(run) {
  run.ready = false;
  start.disabled = true;
  const noise = new NoiseTracker(), gate = new SoundCommandGate();
  const saves = [];
  let trial, changed = 0, early = 0, controls = 0, saveError = '';
  let clock = 0;
  await microphone.start((frame, time, mic, ref) => {
    clock = time;
    noise.push(frame.rms);
    if (!trial) return;
    const active = trial.active && !trial.hit;
    trial.wave.add(time, mic, ref, !player.paused, active, noise.value);
    if (!active) return;
    if (trial.prompt !== undefined) trial.postFrames++;
    let winner;
    const action = gate.detect(frame, time, run.takes, noise.value, !player.paused, (sample, verifySource, compress, segment, input) => {
      if (segment.start > (trial.closeAt ?? Infinity)) return null;
      const match = matchReferencePair(sample, run.takes, verifySource, compress);
      const event = { ...segment, input, verifySource, compress, at: time, matched: !!match,
        distances: run.takes.map(take => soundDistance(sample, take)), strokes: soundStrokeEvidence(sample).onsets };
      trial.events.push(event);
      if (match) winner = event;
      return match;
    });
    if (!action) return;
    const afterCue = trial.prompt !== undefined && winner.start >= trial.prompt;
    const hit = trial.hit = { afterCue, at: time, start: winner.start };
    if (player.paused) hit.toggle = player.play().then(() => !player.paused, () => false);
    else { player.pause(); hit.toggle = Promise.resolve(player.paused); }
  }, () => { if (session === run) void interrupt('麦克风已断开'); }, player, run.mode);
  if (session !== run) return;
  const capture = captureInfo(run);
  displaySettings(capture);
  const sequence = ['quiet', 'quiet', 'control', 'music', 'music', 'music', 'music', 'control'];
  for (const [index, type] of sequence.entries()) {
    if (session !== run) return;
    const current = trial = { type, active: false, events: [], postFrames: 0, wave: new Recording() };
    run.savePartial = () => current.wave.save(run.id, 'trial-' + (index + 1),
      { type, capture, prompt: current.prompt, closeAt: clock, events: current.events, partial: true, verdict: '测试中断' });
    if (type === 'quiet') player.pause(); else await player.play();
    if (session !== run) return;
    gate.setWindow(String(index));
    current.active = true;
    const title = type === 'quiet' ? '暂停中，测试继续播放' : '播放中，测试暂停';
    show(type === 'control' ? '只听音乐' : '请准备', type === 'control' ? '保持安静，检查误触。' : title);
    await sleep(type === 'control' ? 3400 : 2000);
    if (session !== run) return;
    if (type !== 'control') {
      current.prompt = clock;
      show('现在发声', title + '。请重复刚录的声音。');
      await sleep(3200);
    }
    if (session !== run) return;
    current.closeAt = clock;
    // A cue already underway gets its usual end-of-sound silence before scoring.
    const deadline = performance.now() + 2400;
    while (session === run && !current.hit && gate.pendingWindowId && performance.now() < deadline) await sleep(50);
    if (session !== run) return;
    trial = undefined;
    const hit = current.hit;
    const toggled = hit?.toggle ? await hit.toggle : false;
    if (session !== run) return;
    const metadata = { type, capture, prompt: current.prompt, closeAt: current.closeAt, events: current.events,
      hit: hit && { at: hit.at, start: hit.start, afterCue: hit.afterCue }, toggled };
    if (labelTrials.checked) {
      player.pause();
      show('本组录音已结束', '请回想这组录音期间是否发出了刚才示范的声音。');
      // If cancelled while labeling, the completed recording is still usable.
      run.savePartial = () => current.wave.save(run.id, 'trial-' + (index + 1),
        { ...metadata, cueReport: 'unknown', verdict: '本组已录完，发声情况未确认' });
      metadata.cueReport = await askAboutCue(run, type);
      if (session !== run || run.interrupted) return;
    }
    let verdict;
    if (type === 'control') {
      controls += Number(!!hit); verdict = hit ? '误触' : '无误触';
    } else if (hit && !hit.afterCue) {
      early++; verdict = '提示前的声音触发了切换';
    } else if (toggled) {
      changed++; verdict = type === 'quiet' ? '已继续播放' : '已暂停';
    } else {
      verdict = hit ? '声音已匹配，播放器未切换' : rejectedReason(current, gate.pendingWindowId);
    }
    const row = document.createElement('li');
    row.textContent = (type === 'control' ? '只听音乐' : title) + ' · ' + verdict;
    results.append(row);
    run.savePartial = undefined;
    saves.push(current.wave.save(run.id, 'trial-' + (index + 1), { ...metadata, verdict })
      .catch(error => { saveError = error.message; }));
  }
  microphone.stop();
  player.pause();
  await Promise.all(saves);
  if (session !== run) return;
  finish('本轮完成', '按提示切换 ' + changed + '/6，提前触发 ' + early + ' 组，只听音乐误触 ' + controls + '/2。' +
    (saveError ? '部分波形保存失败：' + saveError : ' 波形已保存至 artifacts/sound-player/' + run.id));
}

start.onclick = async () => {
  const work = session?.ready ? test(session) : enroll();
  const active = session;
  try { await work; }
  catch (error) { if (session === active) finish('测试中断', microphoneErrorMessage(error) + ' ' + error.message); }
};
stop.onclick = () => interrupt('本轮已取消');
window.addEventListener('pagehide', () => { session?.cancelReport?.(); session = undefined; microphone.stop(); player.pause(); URL.revokeObjectURL(musicUrl); });
