import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { decodeRecording, MAX_BYTES, validateMetadata } from './format.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const bench = resolve(root, '../..');
const extension = resolve(bench, '../drill-wise');
const library = resolve(process.env.DRILLWISE_GESTURE_DATA ?? join(bench, 'artifacts/gesture-benchmark'));
const takesDir = join(library, 'takes');
const musicDir = join(library, 'music');
const mime = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aac': 'audio/aac', '.webm': 'audio/webm' };
const runNode = promisify(execFile);
let evaluating = false;
const takeId = /^[0-9a-f-]{36}$/;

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
  return Promise.all(list.filter(item => item.isDirectory() && takeId.test(item.name)).sort((a,b) => a.name.localeCompare(b.name))
    .map(async ({ name: id }) => ({ id, ...JSON.parse(await readFile(join(takesDir, id, 'take.json'), 'utf8')) })));
}

async function save(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Error('录音超过大小上限');
    parts.push(chunk);
  }
  const data = Buffer.concat(parts);
  if (data.length < 4) throw Error('缺少录音信息');
  const length = data.readUInt32LE(0);
  if (length > 64000 || length + 4 >= data.length) throw Error('录音信息过长');
  const wav = data.subarray(4 + length);
  const seconds = decodeRecording(wav).length / 44100;
  const info = validateMetadata(JSON.parse(data.subarray(4, 4 + length)), seconds);
  const id = randomUUID(), recording = { ...info, created: new Date().toISOString(), seconds };
  const temp = await mkdtemp(join(takesDir, '.writing-'));
  try {
    await Promise.all([writeFile(join(temp, 'take.json'), JSON.stringify(recording) + '\n', { mode: 0o600 }),
      writeFile(join(temp, 'take.wav'), wav, { mode: 0o600 })]);
    await rename(temp, join(takesDir, id));
  } finally { await rm(temp, { recursive: true, force: true }); }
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
        if (req.method === 'GET' && url.pathname === '/gesture-api/library') return json(res, { takes: await takes(), tracks: await tracks() });
        if (req.method === 'POST' && url.pathname === '/gesture-api/takes' && req.headers.origin === 'http://' + host) return json(res, await save(req));
        if (req.method === 'GET' && url.pathname === '/gesture-api/music') {
          const key = url.searchParams.get('track');
          if ((await tracks()).includes(key)) return await sendFile(res, join(musicDir, key), mime[extname(key).toLowerCase()]);
        }
        if (req.method === 'POST' && url.pathname === '/gesture-api/evaluate' && req.headers.origin === 'http://' + host) {
          if (evaluating) return res.writeHead(409).end('正在评估');
          evaluating = true;
          try {
            await runNode(process.execPath, ['--experimental-transform-types', join(root, 'evaluate.mjs')], {
              cwd: bench, env: { ...process.env, DRILLWISE_GESTURE_DATA: library }, timeout: 600_000, maxBuffer: 4 * 1024 * 1024,
            });
            return json(res, JSON.parse(await readFile(join(library, 'reports/latest.json'), 'utf8')));
          } finally { evaluating = false; }
        }
        const audio = /^\/gesture-api\/takes\/([^/]+)\/audio$/.exec(url.pathname);
        if (req.method === 'GET' && audio && takeId.test(audio[1])) {
          return await sendFile(res, join(takesDir, audio[1], 'take.wav'), 'audio/wav');
        }
        res.writeHead(404).end();
      } catch (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 400).end(error.message); }
    });
  } }],
});
