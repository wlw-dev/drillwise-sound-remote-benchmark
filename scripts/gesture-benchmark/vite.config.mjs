import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { decodeRecording, matchesControl, MAX_BYTES, validateMetadata, validateTakeName, validTakeId } from './format.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const bench = resolve(root, '../..');
const extension = resolve(bench, '../drill-wise');
const library = resolve(process.env.DRILLWISE_GESTURE_DATA ?? join(bench, 'artifacts/gesture-benchmark'));
const takesDir = join(library, 'takes');
const musicDir = join(library, 'music');
const mime = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aac': 'audio/aac', '.webm': 'audio/webm' };
const runNode = promisify(execFile);
let evaluating = false, editing = false;
const deletedDir = join(library, '.deleted-takes');

async function tracks(dir = musicDir, prefix = '') {
  const output = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.')) continue;
    const key = prefix + item.name;
    if (item.isDirectory()) output.push(...await tracks(join(dir, item.name), key + '/'));
    else if (item.isFile() && Object.hasOwn(mime, extname(item.name).toLowerCase())) output.push(key);
  }
  return output.sort();
}

async function takes() {
  const list = await readdir(takesDir, { withFileTypes: true });
  const recordings = await Promise.all(list.filter(item => item.isDirectory() && validTakeId(item.name)).sort((a,b) => a.name.localeCompare(b.name))
    .map(async ({ name: id }) => ({ id, ...JSON.parse(await readFile(join(takesDir, id, 'take.json'), 'utf8')) })));
  return recordings.filter(take => !take.origin);
}

async function readBody(req, limit) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error('请求超过大小上限');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function save(req) {
  const data = await readBody(req, MAX_BYTES);
  if (data.length < 4) throw Error('缺少录音信息');
  const length = data.readUInt32LE(0);
  if (length > 64000 || length + 4 >= data.length) throw Error('录音信息过长');
  const wav = data.subarray(4 + length);
  const seconds = decodeRecording(wav).length / 44100;
  const info = validateMetadata(JSON.parse(data.subarray(4, 4 + length)), seconds);
  if (info.controlId) {
    const control = JSON.parse(await readFile(join(takesDir, info.controlId, 'take.json'), 'utf8'));
    if (!matchesControl(info, control)) throw Error('该录音与原纯音乐对照的播放设置不同');
  }
  const id = randomUUID(), recording = { ...info, created: new Date().toISOString(), seconds };
  const temp = await mkdtemp(join(takesDir, '.writing-'));
  try {
    await Promise.all([writeFile(join(temp, 'take.json'), JSON.stringify(recording) + '\n', { mode: 0o600 }),
      writeFile(join(temp, 'take.wav'), wav, { mode: 0o600 })]);
    await rename(temp, join(takesDir, id));
  } finally { await rm(temp, { recursive: true, force: true }); }
  return { id, ...recording, audioPath: join(takesDir, id, 'take.wav') };
}

async function changeTake(req, id) {
  const dir = join(takesDir, id);
  const path = join(dir, 'take.json');
  const recording = JSON.parse(await readFile(path, 'utf8'));
  if (recording.origin) throw Error('只能管理自己的录音');
  if (req.method === 'DELETE') {
    await mkdir(deletedDir, { recursive: true, mode: 0o700 });
    await rename(dir, join(deletedDir, id));
    return { id };
  }

  const { name } = JSON.parse(await readBody(req, 1024));
  recording.name = validateTakeName(name);
  const temp = join(takesDir, '.name-' + randomUUID());
  try {
    await writeFile(temp, JSON.stringify(recording) + '\n', { mode: 0o600 });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
  return { id, ...recording };
}

function json(res, value) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
}
async function sendFile(res, file, type) {
  const info = await stat(file);
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', info.size);
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

export default defineConfig({
  root, publicDir: false,
  server: { host: '127.0.0.1', port: 4191, strictPort: true, cors: false, hmr: false,
    fs: { allow: [root, join(extension, 'public/chord-worklet.js')] } },
  plugins: [{ name: 'local-gesture-library', async configureServer(server) {
    await Promise.all([mkdir(takesDir, { recursive: true, mode: 0o700 }), mkdir(musicDir, { recursive: true, mode: 0o700 })]);
    server.middlewares.use(async (req, res, next) => {
      if (!req.url?.startsWith('/gesture-api/')) return next();
      const host = '127.0.0.1:' + server.config.server.port;
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host) ||
          req.headers['sec-fetch-site'] === 'cross-site') return res.writeHead(403).end();
      try {
        const url = new URL(req.url, 'http://' + host);
        if (req.method === 'GET' && url.pathname === '/gesture-api/library') return json(res, { takes: await takes(), tracks: await tracks(), takesDir });
        if (req.method === 'POST' && url.pathname === '/gesture-api/takes' && req.headers.origin === 'http://' + host) return json(res, await save(req));
        if (req.method === 'GET' && url.pathname === '/gesture-api/music') {
          const key = url.searchParams.get('track');
          if ((await tracks()).includes(key)) return await sendFile(res, join(musicDir, key), mime[extname(key).toLowerCase()]);
        }
        if (req.method === 'POST' && url.pathname === '/gesture-api/evaluate' && req.headers.origin === 'http://' + host) {
          if (evaluating || editing) return res.writeHead(409).end('评估或录音修改正在进行，请稍后重试');
          evaluating = true;
          try {
            await runNode(process.execPath, ['--experimental-transform-types', join(root, 'evaluate.mjs')], {
              cwd: bench, env: { ...process.env, DRILLWISE_GESTURE_DATA: library }, timeout: 600_000, maxBuffer: 4 * 1024 * 1024,
            });
            return json(res, JSON.parse(await readFile(join(library, 'reports/latest.json'), 'utf8')));
          } finally { evaluating = false; }
        }
        const take = /^\/gesture-api\/takes\/([^/]+)$/.exec(url.pathname);
        if (take && validTakeId(take[1]) && ['PATCH', 'DELETE'].includes(req.method) && req.headers.origin === 'http://' + host) {
          if (evaluating || editing) return res.writeHead(409).end('评估或录音修改正在进行，请稍后重试');
          editing = true;
          try { return json(res, await changeTake(req, take[1])); }
          finally { editing = false; }
        }
        const audio = /^\/gesture-api\/takes\/([^/]+)\/audio$/.exec(url.pathname);
        if (req.method === 'GET' && audio && validTakeId(audio[1])) {
          return await sendFile(res, join(takesDir, audio[1], 'take.wav'), 'audio/wav');
        }
        res.writeHead(404).end();
      } catch (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 400).end(error.message); }
    });
  } }],
});
