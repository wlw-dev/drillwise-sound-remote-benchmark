import worklet from '../../../drill-wise/public/chord-worklet.js?url';
import { commandName, FFT, HOP, RATE, validateTakeName } from './format.mjs';

const $ = id => document.getElementById(id);
const list = { enroll: '校准', probe: '验证', reject: '拒绝', control: '仅外放', session: '连续外放' };
const roleHints = {
  enroll: '在安静环境里发出一次完整指令，同一行为录两遍。用于建立匹配模板，并检查两遍是否一致、能否与其他指令区分。',
  probe: '用同一行为名重新录一次，可换编号，建议安静和外放各录一遍。用于检查能否触发正确动作，有没有漏检或认成别的指令。',
  reject: '录一条你不希望触发动作的声音，例如键盘、关门或说话。用于检查它会不会被误认成指令。',
  control: '让评测台外放音乐，整个录制过程不要发出指令。用于检查音乐本身会不会误触发。保存后可用同一段音乐再录一次带控制音的验证。',
};
let tracks = [], capture, draft, previewUrl, pairedControl, repeatedSession, editing, saving, loadedLibrary;
const musicURL = track => '/gesture-api/music?' + new URLSearchParams({ track });
const choose = seed => { let x = seed | 0; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
const status = message => {
  const node = $('status');
  if (node.textContent !== message) node.textContent = message;
};
const randomSeed = () => String(crypto.getRandomValues(new Uint32Array(1))[0] || 1);
const musicMode = () => $('mode').value === 'speaker';
const sessionActions = ['session-first', 'session-second', 'session-third'];
const sessionSlots = [
  { from: 1.5, until: 12 }, { from: 13, until: 17 }, { from: 18, until: 22 }, { from: 23, until: 27 },
];

function aecStatus(settings) {
  const actual = settings?.echoCancellation;
  const requested = settings?.requestedEchoCancellation;
  const label = value => value ? '开启' : '关闭';
  if (typeof actual !== 'boolean') {
    return typeof requested === 'boolean' ? `实际状态未知（请求${label(requested)}）` : '实际状态未知';
  }
  return typeof requested === 'boolean' && actual !== requested
    ? `实际${label(actual)}（请求${label(requested)}）` : label(actual);
}

function recordingStatus(role, message) {
  const node = $(role === 'session' ? 'session-status' : 'status');
  if (node.textContent !== message) node.textContent = message;
}


const audition = document.createElement('audio');
audition.controls = true;
const auditionRow = document.createElement('tr');
auditionRow.className = 'audition-row';
const auditionCell = auditionRow.insertCell();
auditionCell.colSpan = 4;
auditionCell.append(audition);
let auditionButton;

function stopAudition() {
  if (!auditionButton) return;
  audition.pause();
  audition.removeAttribute('src');
  audition.load();
  auditionRow.remove();
  auditionButton.textContent = '试听';
  auditionButton.setAttribute('aria-expanded', 'false');
  auditionButton = undefined;
}

function playTake(take, row, button) {
  if (capture) return;
  const closing = auditionButton === button;
  stopAudition();
  if (closing) return;
  $('preview').pause();
  auditionButton = button;
  button.textContent = '收起';
  button.setAttribute('aria-expanded', 'true');
  audition.setAttribute('aria-label', `试听：${take.name}`);
  audition.src = '/gesture-api/takes/' + take.id + '/audio';
  row.after(auditionRow);
  void audition.play().catch(() => { /* 用户仍可用播放器控件重试。 */ });
}

$('preview').addEventListener('play', stopAudition);

async function editTake(take, method) {
  if (editing || capture || saving) return;
  let body;
  if (method === 'PATCH') {
    const name = window.prompt('录音名称', take.name);
    if (name === null || name.trim() === take.name) return;
    body = JSON.stringify({ name });
  } else if (!window.confirm(`删除「${take.name}」？这条录音将从列表和评估中移除。`)) {
    return;
  }

  const message = $('library-status');
  editing = true;
  updateInputs();
  try {
    const response = await fetch('/gesture-api/takes/' + take.id, { method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body } : {}) });
    if (!response.ok) throw Error(await response.text());
    const updated = await response.json();
    if (method === 'DELETE' && pairedControl?.id === take.id) clearPair();
    if (method === 'DELETE' && repeatedSession?.id === take.id) repeatedSession = undefined;
    await refresh();
    message.textContent = method === 'PATCH' ? `已改名为「${updated.name}」。` : `已删除「${take.name}」。`;
  } catch (error) {
    message.textContent = error.message;
  } finally {
    editing = false;
    updateInputs();
  }
}

function updateInputs() {
  const role = $('role').value;
  const hint = $('role-hint');
  if (hint.textContent !== roleHints[role]) hint.textContent = roleHints[role];
  if (role === 'enroll') $('mode').value = 'quiet';
  if (role === 'control') $('mode').value = 'speaker';
  $('mode').disabled = !!capture || ['enroll', 'control'].includes(role);
  $('name').disabled = !!capture || role === 'control';
  $('speaker').hidden = !musicMode();
  $('seed').disabled = !!capture || !musicMode() || !!pairedControl;
  $('volume').disabled = !!capture || !!pairedControl;
  $('clear-pair').hidden = !pairedControl;
  $('clear-pair').disabled = !!capture;
  $('music-info').textContent = tracks.length
    ? `已读取 ${tracks.length} 首曲目。曲库与种子不变时可重复选中同一曲目。`
    : '未发现音乐。放入曲目后点「刷新」。';
  if (pairedControl) $('music-info').textContent = `配对验证：${pairedControl.track}，从 ${pairedControl.offset.toFixed(1)} 秒开始，音量 ${Math.round(pairedControl.volume * 100)}%。`;
  $('start').disabled = !!capture || !!editing || !!saving || (musicMode() && (!tracks.length || (!!pairedControl && !tracks.includes(pairedControl.track))));
  const busy = !!capture || !!saving;
  const missingRepeat = !!repeatedSession && !tracks.includes(repeatedSession.track);
  $('start-session').disabled = busy || !!editing || !tracks.length || !!draft || missingRepeat;
  $('session-volume').disabled = busy || !!repeatedSession;
  $('session-aec').disabled = busy;
  for (const id of sessionActions) $(id).disabled = busy || !!repeatedSession;
  $('session-reuse').hidden = !repeatedSession;
  $('clear-session-reuse').disabled = busy;
  if (repeatedSession) {
    $('session-reuse-info').textContent = missingRepeat ? '原曲目当前不可用。' :
      `复用 ${repeatedSession.track} · 起点 ${repeatedSession.offset.toFixed(2)} 秒 · 音量 ${Math.round(repeatedSession.volume * 100)}% · 原录音 AEC ${aecStatus(repeatedSession.capture)}`;
  }
  $('cancel-session').hidden = capture?.role !== 'session';
  $('role').disabled = !!capture;
  for (const button of $('recorded-takes').querySelectorAll('button')) button.disabled = !!capture || !!editing || !!saving;
  $('cancel').disabled = !!saving || (!capture && !draft);
  $('save').disabled = !!capture || !!saving || !draft;
}

async function refresh() {
  const response = await fetch('/gesture-api/library');
  if (!response.ok) throw Error(await response.text());
  const library = await response.json();
  const { takes: saved } = library;
  tracks = library.tracks;
  const path = $('takes-path');
  path.hidden = !library.takesDir;
  path.querySelector('code').textContent = library.takesDir ?? '';
  stopAudition();
  const rows = $('recorded-takes');
  rows.replaceChildren();
  $('names').replaceChildren();
  if (!loadedLibrary) {
    const enrolled = new Set(saved.filter(take => take.role === 'enroll').map(take => commandName(take.name)));
    for (const id of sessionActions) {
      const field = $(id);
      if (field.value !== field.defaultValue || enrolled.has(field.value)) continue;
      const matches = [...enrolled].filter(name => name.startsWith(field.value));
      if (matches.length === 1) field.value = matches[0];
    }
    loadedLibrary = true;
  }
  const labels = new Set();
  for (const take of [...saved].sort((a, b) => b.created.localeCompare(a.created))) {
    if (take.role === 'enroll' || take.role === 'probe') labels.add(commandName(take.name));
    const row = rows.insertRow();
    for (const value of [take.name, list[take.role], take.mode === 'quiet' ? '安静' : take.track]) row.insertCell().textContent = value;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '试听';
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => playTake(take, row, button));
    const actions = row.insertCell();
    actions.append(button);
    for (const [label, method] of [['改名', 'PATCH'], ['删除', 'DELETE']]) {
      const action = document.createElement('button');
      action.type = 'button';
      action.textContent = label;
      action.setAttribute('aria-label', `${label}：${take.name}`);
      action.addEventListener('click', () => void editTake(take, method));
      actions.append(action);
    }
    if (take.role === 'session' && tracks.includes(take.track)) {
      const repeat = document.createElement('button');
      repeat.type = 'button';
      repeat.textContent = '用同段音乐再录';
      repeat.addEventListener('click', () => prepareSessionRepeat(take));
      actions.append(repeat);
    }
    if (take.role === 'control' && tracks.includes(take.track)) {
      const pair = document.createElement('button');
      pair.type = 'button';
      pair.textContent = '用同段音乐录指令';
      pair.addEventListener('click', () => {
        if (capture) return;
        stopAudition();
        pairedControl = take;
        $('role').value = 'probe';
        $('mode').value = 'speaker';
        $('seed').value = String(take.seed);
        $('volume').value = String(take.volume);
        updateInputs();
        status('填写控制音的校准名称。音乐响起后，看到「现在发声」时做一次指令。');
        $('name').focus();
      });
      actions.append(pair);
    }
  }
  $('recorded-empty').hidden = saved.length > 0;
  rows.closest('table').hidden = saved.length === 0;
  for (const name of [...labels].sort()) {
    const option = document.createElement('option'); option.value = name; $('names').append(option);
  }
  $('summary').textContent = `${labels.size} 种声音 · ${saved.length} 条录音 · ${tracks.length} 首干扰音乐`;
  updateInputs();
}

function prepareSessionRepeat(take) {
  repeatedSession = take;
  $('session-volume').value = String(take.volume);
  for (const [index, id] of sessionActions.entries()) $(id).value = take.windows[index + 1].name;
  const original = take.capture?.echoCancellation ?? take.capture?.requestedEchoCancellation;
  if (typeof original === 'boolean') $('session-aec').checked = !original;
  updateInputs();
  recordingStatus('session', '已载入原录音设置。确认浏览器 AEC 后开始第二轮。');
  $('session-aec').focus();
}

$('clear-session-reuse').addEventListener('click', () => {
  repeatedSession = undefined;
  updateInputs();
  recordingStatus('session', '下一轮将随机选择音乐。');
});

function clearDraft() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  $('preview').removeAttribute('src'); $('preview').hidden = true;
  previewUrl = undefined; draft = undefined;
}

async function release(run) {
  run.cancelled = true;
  clearInterval(run.timer);
  clearTimeout(run.deadline);
  run.stream?.getTracks().forEach(track => track.stop());
  if (run.context && run.context.state !== 'closed') await run.context.close();
}

function packet(run) {
  const bytes = run.length * 8;
  const header = new DataView(new ArrayBuffer(44));
  for (const [position, word] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    for (let i = 0; i < 4; i++) header.setUint8(position + i, word.charCodeAt(i));
  }
  for (const [at, value] of [[4, 36 + bytes], [16, 16], [24, RATE], [28, RATE * 8], [40, bytes]]) header.setUint32(at, value, true);
  for (const [at, value] of [[20, 3], [22, 2], [32, 8], [34, 32]]) header.setUint16(at, value, true);
  return new Blob([header.buffer, ...run.chunks], { type: 'audio/wav' });
}

async function finish(run) {
  if (capture !== run) return;
  await release(run);
  if (capture !== run) return;
  capture = undefined;
  if (!run.length || run.length / RATE <= run.until || run.dropped || (run.windows && run.windows.filter(Boolean).length !== sessionSlots.length)) {
    recordingStatus(run.role, '采样不完整。请保持标签页在前台并重试。'); updateInputs(); return;
  }
  const wav = packet(run);
  previewUrl = URL.createObjectURL(wav);
  $('preview').src = previewUrl; $('preview').hidden = false;
  draft = { wav, metadata: { name: run.name, role: run.role, mode: run.mode, track: run.track,
    windows: run.windows, offset: run.offset, volume: run.volume, seed: run.seed, controlId: run.control?.id, from: run.from, until: run.until, cadence: run.cadence, capture: run.settings } };
  if (run.windows) {
    recordingStatus(run.role, '录制完成，正在保存…');
    if (await saveDraft()) await evaluate();
  } else {
    status('录制完成。可试听，然后保存或取消。');
    updateInputs();
  }
}

async function start(continuous = false) {
  const role = continuous ? 'session' : $('role').value;
  const mode = continuous ? 'speaker' : $('mode').value;
  const control = role === 'control';
  const name = continuous ? '连续外放 ' + new Date().toLocaleString('zh-CN', { hour12: false }) : control ? '仅外放' : $('name').value.trim();
  if (!name || (mode === 'speaker' && !tracks.length) || (continuous && repeatedSession && !tracks.includes(repeatedSession.track))) return;
  let stages;
  if (continuous) {
    try {
      const names = sessionActions.map(id => commandName(validateTakeName($(id).value)));
      if (new Set(names).size !== names.length) throw Error('请选择三个不同的控制音');
      stages = sessionSlots.map((slot, index) => ({ ...slot, name: index === 0 ? null : names[index - 1] }));
    } catch (error) {
      recordingStatus(role, error.message);
      return;
    }
  }
  stopAudition();
  clearDraft();
  const backingPreset = continuous ? repeatedSession : pairedControl;
  const requestAec = continuous ? $('session-aec').checked : true;
  const run = { name, role, mode, control: continuous ? undefined : pairedControl, chunks: [], cadence: [], length: 0, lastTime: null };
  const duration = continuous ? 29 : control ? 32 : 7;
  run.from = continuous || control ? 1.5 : 2.1;
  run.until = continuous ? stages.at(-1).until : control ? 30 : 5.6;
  if (continuous) run.windows = [];
  capture = run; updateInputs();
  recordingStatus(role, '正在准备麦克风…');
  run.deadline = setTimeout(() => {
    if (capture === run) { run.dropped = true; void finish(run); }
  }, (duration + 20) * 1000);
  try {
    run.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: requestAec, noiseSuppression: false, autoGainControl: false,
    } });
    if (run.cancelled) return await release(run);
    const settings = run.stream.getAudioTracks()[0]?.getSettings();
    run.settings = continuous ? { ...settings, requestedEchoCancellation: requestAec } : settings;
    const context = run.context = new AudioContext({ sampleRate: RATE });
    await context.resume();
    if (context.sampleRate !== RATE) throw Error('当前浏览器无法按 22.05 kHz 录制');
    await context.audioWorklet.addModule(worklet);
    if (run.cancelled) return;
    const input = context.createMediaStreamSource(run.stream);
    const node = new AudioWorkletNode(context, 'drillwise-chord-input', {
      numberOfInputs: 2, channelCount: 1, channelCountMode: 'explicit', processorOptions: { windowSize: FFT },
    });
    let backing;
    if (mode === 'speaker') {
      const seed = run.seed = backingPreset?.seed ?? Number(continuous ? randomSeed() : $('seed').value);
      run.track = backingPreset?.track ?? tracks[Math.floor(choose(seed) * tracks.length)];
      const response = await fetch(musicURL(run.track));
      if (!response.ok) throw Error('无法读取音乐');
      const audio = await context.decodeAudioData(await response.arrayBuffer());
      if (run.cancelled) return;
      if (!(audio.duration > 0)) throw Error('音乐没有可播放内容');
      backing = context.createBufferSource();
      backing.buffer = audio; backing.loop = true;
      const gain = context.createGain();
      gain.gain.value = run.volume = backingPreset?.volume ?? Number($(continuous ? 'session-volume' : 'volume').value);
      backing.connect(gain);
      gain.connect(context.destination);
      gain.connect(node, 0, 1);
      run.offset = backingPreset?.offset ?? choose(seed ^ 0x51f15e) * audio.duration;
      if (run.offset >= audio.duration) throw Error('原录音的播放起点超出当前曲目，请换一段音乐录制。');
    }
    let firstTime;
    node.port.onmessage = ({ data }) => {
      if (run.cancelled) return;
      const { samples, reference, time } = data;
      firstTime ??= time;
      if (run.lastTime !== null && Math.abs(time - run.lastTime - HOP * 1000 / RATE) > 1) run.dropped = true;
      const size = run.length ? HOP : FFT;
      const chunk = new Float32Array(size * 2);
      for (let i = 0; i < size; i++) {
        chunk[2 * i] = samples[FFT - size + i];
        chunk[2 * i + 1] = reference?.[FFT - size + i] ?? 0;
      }
      run.chunks.push(chunk); run.length += size; run.lastTime = time; run.cadence.push(!!reference);
      const elapsed = (time - firstTime) / 1000;
      const prompt = run.track ? ` · ${run.track}` : '';
      let message;
      if (continuous) {
        const index = stages.findIndex(stage => elapsed >= stage.from && elapsed < stage.until);
        const stage = stages[index];
        if (stage && !run.windows[index]) {
          run.windows[index] = { ...stage, from: elapsed };
          if (index === 0) run.from = elapsed;
        }
        message = stage?.name ? `现在发声：${stage.name}，只做一次` : '只播放音乐，请保持安静';
      } else {
        message = control ? '只播放音乐，请勿发声' : elapsed < run.from ? '请保持安静，等待提示' :
          elapsed < run.until - 1.2 ? '现在发声，只做一次完整动作' : '请保持安静，保留尾音';
      }
      if (elapsed > duration) void finish(run);
      else recordingStatus(role, `${message}${prompt} · ${Math.ceil(duration - elapsed)} 秒`);
    };
    const silent = context.createGain(); silent.gain.value = 0;
    input.connect(node, 0, 0); node.connect(silent).connect(context.destination);
    backing?.start(context.currentTime + 0.2, run.offset);
    run.timer = setInterval(() => {
      if (capture === run && run.stream.getAudioTracks().every(track => track.readyState === 'ended')) {
        run.dropped = true; void finish(run);
      }
    }, 500);
  } catch (error) {
    if (capture === run) { capture = undefined; recordingStatus(role, error.message); updateInputs(); }
    await release(run);
  }
}

$('capture').addEventListener('submit', event => { event.preventDefault(); if (!capture && !editing && !saving) void start(); });
$('start-session').addEventListener('click', () => void start(true));
function cancelRecording() {
  const role = capture?.role ?? draft?.metadata.role;
  const run = capture; capture = undefined;
  if (run) void release(run);
  clearDraft(); recordingStatus(role, '已取消。'); updateInputs();
}
$('cancel').addEventListener('click', cancelRecording);
$('cancel-session').addEventListener('click', cancelRecording);
$('save').addEventListener('click', async () => {
  const continuous = draft?.metadata.role === 'session';
  if (await saveDraft() && continuous) await evaluate();
});
async function saveDraft() {
  if (!draft || saving) return false;
  const current = draft;
  saving = true;
  updateInputs();
  try {
    const info = new TextEncoder().encode(JSON.stringify(current.metadata));
    const prefix = new DataView(new ArrayBuffer(4)); prefix.setUint32(0, info.length, true);
    const response = await fetch('/gesture-api/takes', { method: 'POST', body: new Blob([prefix.buffer, info, current.wav]) });
    if (!response.ok) throw Error(await response.text());
    const savedTake = await response.json();
    clearDraft();
    const captureStatus = current.metadata.role === 'session' ? ` 浏览器 AEC ${aecStatus(savedTake.capture)}。` : '';
    recordingStatus(current.metadata.role, `已保存「${savedTake.name}」。${captureStatus}`);
    const path = $('saved-path');
    path.hidden = !savedTake.audioPath;
    path.querySelector('code').textContent = savedTake.audioPath ?? '';
    if (current.metadata.mode === 'speaker' && !pairedControl) $('seed').value = randomSeed();
    await refresh();
    return true;
  } catch (error) {
    recordingStatus(current.metadata.role, draft && current.metadata.role === 'session'
      ? `${error.message}。可点击下方「保存录音」重试。` : error.message);
    return false;
  } finally {
    saving = false;
    updateInputs();
  }
}
function clearPair() {
  pairedControl = undefined;
  $('seed').value = randomSeed();
  updateInputs();
}
$('clear-pair').addEventListener('click', clearPair);
for (const id of ['role', 'mode']) $(id).addEventListener('change', () => {
  if ($('role').value !== 'probe' || !musicMode()) clearPair();
  else updateInputs();
});
$('refresh').addEventListener('click', () => void refresh().catch(error => status(error.message)));
$('seed').value = randomSeed();
updateInputs();
void refresh().catch(error => status(error.message));
window.addEventListener('pagehide', () => { if (capture) void release(capture); });

$('evaluate').addEventListener('click', evaluate);
async function evaluate() {
  const button = $('evaluate'), message = $('evaluation-status');
  if (button.disabled) return;
  button.disabled = true;
  message.textContent = '正在用当前扩展算法重放录音…';
  $('metrics').replaceChildren();
  $('assessment-notes').replaceChildren();
  $('command-results').replaceChildren();
  $('command-results-table').hidden = true;
  $('session-results').hidden = true;
  $('session-result-rows').replaceChildren();
  try {
    const response = await fetch('/gesture-api/evaluate', { method: 'POST' });
    if (!response.ok) throw Error(await response.text());
    const report = await response.json();
    showSessionResults(report.continuousSpeaker ?? []);
    const labels = { speaker: '外放（有参考轨）', 'without-reference': '外放（移除参考轨）', quiet: '安静' };
    function metric(text) {
      const line = document.createElement('li');
      line.textContent = text;
      $('metrics').append(line);
    }
    for (const mode of Object.keys(labels)) {
      const values = report.stats[mode];
      metric(`${labels[mode]}：正确命中 ${values.correct}/${values.positive}，漏检 ${values.missed}，错动作 ${values.wrong}，负例触发 ${values.false}/${values.negative}，不可用配置 ${values.uncalibrated}`);
    }
    const music = report.stats.speaker;
    metric(music.controlTakes ? `纯音乐对照：${music.falseControlTakes}/${music.controlTakes} 条录音发生误触（有参考轨）`
      : '纯音乐对照：暂无可评估录音。');
    if (report.pairedSpeaker) {
      const { correct, total, clean, evaluated } = report.pairedSpeaker;
      metric(total ? `同段音乐配对：指令正确 ${correct}/${total}，其中 ${clean} 组同时满足音乐无误触和指令识别正确（按三动作配置统计，${evaluated} 组可评估）`
        : '还没有同段音乐配对。可在纯音乐录音旁点击「用同段音乐录指令」。');
    }
    const calibration = report.cases.filter(item => item.key.startsWith('pair:'));
    const separation = report.cases.filter(item => item.key.startsWith('separate:'));
    metric(`校准通过 ${calibration.filter(item => item.result === 'correct').length}/${calibration.length} 种控制音`);
    if (separation.length) metric(`校准模板可区分 ${separation.filter(item => item.result === 'correct').length}/${separation.length} 对`);
    const counts = new Map();
    for (const item of report.cases) {
      if (item.key.startsWith('pair:') && item.result === 'uncalibrated') {
        const line = document.createElement('li');
        line.textContent = `「${item.key.slice(5)}」未通过校准一致性检查。`;
        $('assessment-notes').append(line);
      }
      if (item.key.startsWith('separate:') && item.result === 'conflict') {
        const [left, right] = JSON.parse(item.key.slice(9));
        const line = document.createElement('li');
        line.textContent = `「${left}」与「${right}」的校准模板太相似。`;
        $('assessment-notes').append(line);
      }
      if (!item.key.startsWith('[') || !item.expected) continue;
      const [condition] = JSON.parse(item.key);
      const tally = counts.get(item.expected) ?? {};
      const measure = tally[condition] ??= { correct: 0, total: 0, wrong: 0 };
      measure.total++;
      if (item.result === 'correct') measure.correct++;
      if (item.result === 'wrong') measure.wrong++;
      counts.set(item.expected, tally);
    }
    for (const [name, tally] of counts) {
      const row = $('command-results').insertRow();
      row.insertCell().textContent = name;
      for (const condition of Object.keys(labels)) {
        const measure = tally[condition];
        row.insertCell().textContent = measure ? `${measure.correct}/${measure.total} · 错 ${measure.wrong}` : '—';
      }
    }
    $('command-results-table').hidden = !counts.size;
    message.textContent = report.unavailable.length ? '还需补录：' + report.unavailable.join('；') :
      '评估完成。逐条结果和混淆矩阵已写入 artifacts/gesture-benchmark/reports/latest.json。';
  } catch (error) {
    message.textContent = String(error.message).slice(-700);
  } finally { button.disabled = false; }
}
function showSessionResults(sessions) {
  const rows = $('session-result-rows');
  const labels = { correct: '命中', wrong: '错动作', missed: '漏检', false: '误触', rejected: '无误触', uncalibrated: '未通过校准' };
  const describe = result => {
    if (!result) return '—';
    const extra = result.predicted && result.result !== 'correct' ? `「${result.predicted}」` : '';
    const time = result.triggerAt === undefined ? '' : ` · ${result.triggerAt.toFixed(1)} 秒`;
    return labels[result.result] + extra + time;
  };
  for (const session of [...sessions].sort((a, b) => b.created.localeCompare(a.created))) {
    for (const window of session.windows) {
      const row = rows.insertRow();
      const time = `${window.from.toFixed(1)}–${window.until.toFixed(1)} 秒`;
      const track = `${session.track} · ${session.offset.toFixed(2)} 秒 · ${Math.round(session.volume * 100)}%`;
      for (const value of [`${session.name}（${track}）`, aecStatus(session.capture), window.name ?? '纯音乐',
        time, describe(window.withReference), describe(window.withoutReference)]) {
        row.insertCell().textContent = value;
      }
    }
  }
  $('session-results').hidden = !sessions.length;
}
