import worklet from '../../../drill-wise/public/chord-worklet.js?url';
import { FFT, HOP, RATE } from './format.mjs';

const $ = id => document.getElementById(id);
const list = { enroll: '校准', probe: '验证', reject: '拒绝', control: '仅外放' };
let saved = [], tracks = [], capture, draft, previewUrl;
const musicURL = track => '/gesture-api/music?' + new URLSearchParams({ track });
const choose = seed => { let x = seed | 0; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
const status = message => {
  const node = $('status');
  if (node.textContent !== message) node.textContent = message;
};
const randomSeed = () => String(crypto.getRandomValues(new Uint32Array(1))[0] || 1);
const musicMode = () => $('mode').value === 'speaker';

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

function updateInputs() {
  const role = $('role').value;
  if (role === 'enroll') $('mode').value = 'quiet';
  if (role === 'control') $('mode').value = 'speaker';
  $('mode').disabled = !!capture || ['enroll', 'control'].includes(role);
  $('name').disabled = !!capture || role === 'control';
  $('speaker').hidden = !musicMode();
  $('seed').disabled = !!capture || !musicMode();
  $('volume').disabled = !!capture;
  $('music-info').textContent = tracks.length
    ? `已读取 ${tracks.length} 首曲目。曲库与种子不变时可重复选中同一曲目。`
    : '未发现音乐。放入曲目后点「刷新」。';
  $('start').disabled = !!capture || (musicMode() && !tracks.length);
  $('role').disabled = !!capture;
  for (const button of $('takes').querySelectorAll('button')) button.disabled = !!capture;
  $('cancel').disabled = !capture && !draft;
  $('save').disabled = !!capture || !draft;
}

async function refresh() {
  const response = await fetch('/gesture-api/library');
  if (!response.ok) throw Error(await response.text());
  ({ takes: saved, tracks } = await response.json());
  stopAudition();
  $('takes').replaceChildren();
  $('names').replaceChildren();
  const labels = new Set();
  for (const take of [...saved].sort((a, b) => b.created.localeCompare(a.created))) {
    if (take.role !== 'control') labels.add(take.name);
    const row = $('takes').insertRow();
    for (const value of [take.name, list[take.role], take.mode === 'quiet' ? '安静' : take.track]) row.insertCell().textContent = value;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '试听';
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => playTake(take, row, button));
    row.insertCell().append(button);
  }
  for (const name of [...labels].sort()) {
    const option = document.createElement('option'); option.value = name; $('names').append(option);
  }
  $('summary').textContent = `${labels.size} 种声音 · ${saved.length} 条录音 · ${tracks.length} 首干扰音乐`;
  updateInputs();
}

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
  capture = undefined;
  await release(run);
  if (!run.length || run.length / RATE <= run.until || run.dropped) {
    status('采样不完整。请保持标签页在前台并重试。'); updateInputs(); return;
  }
  const wav = packet(run);
  previewUrl = URL.createObjectURL(wav);
  $('preview').src = previewUrl; $('preview').hidden = false;
  draft = { wav, metadata: { name: run.name, role: run.role, mode: run.mode, track: run.track,
    offset: run.offset, volume: run.volume, seed: run.seed, from: run.from, until: run.until, cadence: run.cadence, capture: run.settings } };
  status('录制完成。可试听，然后保存或取消。'); updateInputs();
}

async function start() {
  stopAudition();
  clearDraft();
  const role = $('role').value, mode = $('mode').value;
  const name = role === 'control' ? '仅外放' : $('name').value.trim();
  if (!name || (mode === 'speaker' && !tracks.length)) return;
  const run = { name, role, mode, chunks: [], cadence: [], length: 0, lastTime: null };
  const control = role === 'control';
  const duration = control ? 32 : 7;
  run.from = control ? 1.5 : 2.1;
  run.until = control ? 30 : 5.6;
  capture = run; updateInputs();
  status('正在准备麦克风…');
  run.deadline = setTimeout(() => {
    if (capture === run) { run.dropped = true; void finish(run); }
  }, (duration + 20) * 1000);
  try {
    run.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false,
    } });
    if (run.cancelled) return await release(run);
    const settings = run.stream.getAudioTracks()[0]?.getSettings();
    run.settings = settings;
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
      const seed = run.seed = Number($('seed').value);
      run.track = tracks[Math.floor(choose(seed) * tracks.length)];
      const response = await fetch(musicURL(run.track));
      if (!response.ok) throw Error('无法读取音乐');
      const audio = await context.decodeAudioData(await response.arrayBuffer());
      if (run.cancelled) return;
      if (!(audio.duration > 0)) throw Error('音乐没有可播放内容');
      backing = context.createBufferSource();
      backing.buffer = audio; backing.loop = true;
      const gain = context.createGain();
      gain.gain.value = run.volume = Number($('volume').value);
      backing.connect(gain);
      gain.connect(context.destination);
      gain.connect(node, 0, 1);
      run.offset = choose(seed ^ 0x51f15e) * audio.duration;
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
      const message = control ? '只播放音乐，请勿发声' : elapsed < run.from ? '请保持安静，等待提示' :
        elapsed < run.until - 1.2 ? '现在发声，只做一次完整动作' : '请保持安静，保留尾音';
      if (elapsed > duration) void finish(run);
      else status(`${message}${prompt} · ${Math.ceil(duration - elapsed)} 秒`);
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
    if (capture === run) { capture = undefined; status(error.message); updateInputs(); }
    await release(run);
  }
}

$('capture').addEventListener('submit', event => { event.preventDefault(); if (!capture) void start(); });
$('cancel').addEventListener('click', () => {
  const run = capture; capture = undefined;
  if (run) void release(run);
  clearDraft(); status('已取消。'); updateInputs();
});
$('save').addEventListener('click', async () => {
  if (!draft) return;
  const current = draft;
  $('save').disabled = true; $('start').disabled = true; $('cancel').disabled = true;
  try {
    const info = new TextEncoder().encode(JSON.stringify(current.metadata));
    const prefix = new DataView(new ArrayBuffer(4)); prefix.setUint32(0, info.length, true);
    const response = await fetch('/gesture-api/takes', { method: 'POST', body: new Blob([prefix.buffer, info, current.wav]) });
    if (!response.ok) throw Error(await response.text());
    clearDraft(); status(`已保存「${current.metadata.name}」。`);
    if (current.metadata.mode === 'speaker') $('seed').value = randomSeed();
    await refresh();
  } catch (error) { status(error.message); }
  updateInputs();
});
for (const id of ['role', 'mode']) $(id).addEventListener('change', updateInputs);
$('refresh').addEventListener('click', () => void refresh().catch(error => status(error.message)));
$('seed').value = randomSeed();
updateInputs();
void refresh().catch(error => status(error.message));
window.addEventListener('pagehide', () => { if (capture) void release(capture); });

$('evaluate').addEventListener('click', async () => {
  const button = $('evaluate'), message = $('evaluation-status');
  button.disabled = true;
  message.textContent = '正在用当前扩展算法重放录音…';
  $('metrics').replaceChildren();
  $('assessment-notes').replaceChildren();
  $('command-results').replaceChildren();
  $('command-results-table').hidden = true;
  try {
    const response = await fetch('/gesture-api/evaluate', { method: 'POST' });
    if (!response.ok) throw Error(await response.text());
    const report = await response.json();
    const labels = { quiet: '安静', speaker: '外放（有参考轨）', 'without-reference': '外放（移除参考轨）' };
    for (const [mode, values] of Object.entries(report.stats)) {
      const line = document.createElement('li');
      line.textContent = `${labels[mode]}：命中 ${values.correct}/${values.positive}，错动作 ${values.wrong}，负例触发 ${values.false}/${values.negative}，配置不可用 ${values.uncalibrated}`;
      $('metrics').append(line);
    }
    const counts = new Map();
    for (const item of report.cases) {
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
});
