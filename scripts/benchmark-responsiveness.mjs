// Node 24: node scripts/benchmark-responsiveness.mjs <before-extension-dir> <after-extension-dir> [pairs]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { createSample } from '../../drill-wise/tests/fixtures/sample.ts';

const [before, after, pairs = '6'] = process.argv.slice(2);
assert(before && after && Number.isInteger(+pairs) && +pairs > 0, 'Pass two unpacked extensions and a positive pair count');
const rate = 22050, seconds = 1200, cpuSlowdown = 6;
const short = Buffer.from(await createSample().arrayBuffer());
const wav = Buffer.alloc(44 + rate * seconds * 2);
short.copy(wav, 0, 0, 44);
wav.fill(short.subarray(44), 44);
wav.writeUInt32LE(wav.length - 8, 4);
wav.writeUInt32LE(wav.length - 44, 40);
const digest = data => createHash('sha256').update(data).digest('hex');

let gate;
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.url === '/begin') { gate.resolve(); res.end(); return; }
  if (req.url !== '/lesson.wav') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<video src="/lesson.wav" controls preload="metadata" style="width:500px;height:180px"></video>');
    return;
  }
  const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes' };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  if (range) {
    const start = Number(range[1]), end = Math.min(wav.length - 1, range[2] ? Number(range[2]) : wav.length - 1);
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${wav.length}`, 'Content-Length': end - start + 1 });
    res.end(wav.subarray(start, end + 1));
  } else {
    if (req.headers['sec-fetch-dest'] === 'empty') await gate.promise;
    res.writeHead(200, { ...headers, 'Content-Length': wav.length });
    res.end(wav);
  }
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/course`;

async function run(extensionDir) {
  gate = Promise.withResolvers();
  const profile = await mkdtemp(path.join(tmpdir(), 'drillwise-yield-'));
  let context;
  try {
    const ext = path.resolve(extensionDir);
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true, locale: 'en-US', reducedMotion: 'reduce',
      viewport: { width: 1200, height: 1000 },
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    const page = await context.newPage();
    const client = await context.newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: cpuSlowdown });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await page.goto(url);
    await page.waitForFunction(d => document.querySelector('video').duration === d, seconds);
    await worker.evaluate(async url => {
      const [tab] = await chrome.tabs.query({ url });
      await chrome.tabs.sendMessage(tab.id, { type: 'DW_TOGGLE' }, { frameId: 0 });
    }, url);
    await page.locator('.dw-manual-create').click();
    const buttons = page.locator('.dw-nudges').last().locator('button');
    const centers = [];
    for (const i of [1, 0]) {
      const box = await buttons.nth(i).boundingBox();
      centers.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    }
    // Timestamp the trusted input before it waits for the renderer. Only count a response
    // after the visible B value actually changes. rAF + posted task approximates presentation.
    const measurement = page.evaluate(async () => {
      const root = document.querySelector('drillwise-ui').shadowRoot;
      const output = root.querySelectorAll('.dw-boundary output')[1];
      const list = root.querySelector('.dw-library');
      const samples = [], pendingFrames = [];
      let input, mismatches = 0;
      const start = performance.now();
      const finished = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error('Full-track analysis did not produce phrase cards')), 120000);
        const observer = new MutationObserver(() => {
          if (input && output.textContent !== input.old) {
            const { time } = input;
            input = undefined;
            const sample = { dom: performance.now() - time };
            samples.push(sample);
            pendingFrames.push(new Promise(done => requestAnimationFrame(() => {
              const channel = new MessageChannel();
              channel.port1.onmessage = () => {
                sample.frame = performance.now() - time;
                channel.port1.close(); channel.port2.close(); done();
              };
              channel.port2.postMessage(0);
            })));
          }
          if (list.querySelectorAll('.dw-phrase').length > 1) {
            clearTimeout(timeout); observer.disconnect(); resolve(performance.now() - start);
          }
        });
        observer.observe(list, { childList: true });
        observer.observe(output, { subtree: true, childList: true, characterData: true });
      });
      root.addEventListener('click', e => {
        if (e.isTrusted && e.target.closest('.dw-nudges button')) {
          if (input) mismatches++;
          input = { time: e.timeStamp, old: output.textContent };
        }
      }, true);
      void fetch('/begin');
      const total = await finished;
      await Promise.all(pendingFrames);
      return { total, samples, mismatches };
    });
    let done = false;
    measurement.then(() => { done = true; }, () => { done = true; });
    let sent = 0;
    while (!done) {
      await delay(120);
      if (done) break;
      const point = centers[sent++ % 2], timestamp = Date.now() / 1000;
      for (const type of ['mousePressed', 'mouseReleased']) {
        await client.send('Input.dispatchMouseEvent', { ...point, type, timestamp, button: 'left', clickCount: 1 });
      }
    }
    const { samples, total, mismatches } = await measurement;
    assert(samples.length >= 8 && mismatches === 0 && sent - samples.length <= 1, `Clicks sent=${sent}, observed=${samples.length}, overlaps=${mismatches}`);
    assert(samples.every(s => s.dom >= 0 && s.frame >= s.dom));
    const result = await worker.evaluate(async url => {
      const [tab] = await chrome.tabs.query({ url });
      const { state } = await chrome.tabs.sendMessage(tab.id, { type: 'DW_SETTINGS_GET' }, { frameId: 0 });
      const cached = Object.entries(await chrome.storage.local.get(null)).find(([key]) => key.startsWith('waveform:'))?.[1];
      if (state.analysisMode !== 'complete' || !cached?.features) throw Error('Missing cold analysis results');
      return { peaks: cached.data, features: cached.features, cuts: state.phrases.filter(p => p.isAutoGenerated).map(p => [p.startTime, p.endTime]) };
    }, url);
    assert(result.cuts.length > 1);
    return { total, samples, autoPhrases: result.cuts.length, signature: digest(JSON.stringify(result)), chromium: context.browser().version() };
  } finally {
    gate.resolve();
    try { await context?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
  }
}

const quantile = (values, p) => [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1];
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}
const runs = { before: [], after: [] };
let signature;
try {
  console.log(JSON.stringify({ cpu: cpus()[0].model, arch: process.arch, node: process.version, cpuSlowdown, seconds, fixtureSha256: digest(wav) }));
  for (let pair = 0; pair <= +pairs; pair++) {
    const order = pair % 2 ? ['after', 'before'] : ['before', 'after'];
    for (const variant of order) {
      const { samples, ...result } = await run(variant === 'before' ? before : after);
      signature ??= result.signature;
      assert.equal(result.signature, signature, 'Cached samples/features or auto boundaries changed');
      const row = { pair, variant, ...result, clicks: samples.length, domP95: quantile(samples.map(s => s.dom), .95), frameP95: quantile(samples.map(s => s.frame), .95) };
      console.log(JSON.stringify(row));
      if (pair) runs[variant].push({ ...row, samples });
    }
  }
  for (const [variant, rows] of Object.entries(runs)) {
    const samples = rows.flatMap(r => r.samples);
    console.log(JSON.stringify({ variant, pairs: rows.length, clicks: samples.length, totalMedianMs: median(rows.map(r => r.total)), domP95: quantile(samples.map(s => s.dom), .95), frameP95: quantile(samples.map(s => s.frame), .95) }));
  }
} finally { server.close(); }
