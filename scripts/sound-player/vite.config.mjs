import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const project = path.resolve(root, '../..');
const extension = path.resolve(project, '../drill-wise');
const output = path.join(project, 'artifacts/sound-player');
const route = /^\/capture\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(enrollment|trial-[1-8])$/;

async function storeClip(req, directory, name) {
  const chunks = [];
  let total = 0;
  for await (const bytes of req) {
    total += bytes.length;
    if (total > 8 * 1024 * 1024) throw Error('录音过长');
    chunks.push(bytes);
  }
  const packet = Buffer.concat(chunks);
  const length = packet.readUInt32LE(0);
  if (length > 1024 * 1024) throw Error('诊断数据过大');
  const metadata = JSON.parse(packet.subarray(4, 4 + length).toString());
  const wav = packet.subarray(4 + length);
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE' ||
      wav.readUInt16LE(20) !== 3 || wav.readUInt16LE(22) !== 2 || wav.readUInt32LE(40) !== wav.length - 44) {
    throw Error('波形文件无效');
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(path.join(directory, '.writing-'));
  try {
    await Promise.all([
      writeFile(path.join(temp, 'wave.wav'), wav, { mode: 0o600 }),
      writeFile(path.join(temp, 'details.json'), JSON.stringify(metadata), { mode: 0o600 }),
    ]);
    await rename(temp, path.join(directory, name));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export default defineConfig({
  root, publicDir: false, optimizeDeps: { entries: ['player-test.html'] },
  server: {
    host: '127.0.0.1', port: 4180, strictPort: true, cors: false, hmr: false,
    fs: { allow: [root, path.join(extension, 'src/core'), path.join(extension, 'node_modules'), path.join(project, 'node_modules'),
      path.join(extension, 'public/chord-worklet.js'), path.join(extension, 'tests/fixtures/sample.ts')] },
  },
  plugins: [{
    name: 'local-sound-player',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/capture/')) return next();
        const match = route.exec(req.url);
        const expectedHost = '127.0.0.1:' + server.httpServer.address().port;
        if (req.method !== 'POST' || !match || req.headers.host !== expectedHost ||
            req.headers.origin !== 'http://' + expectedHost) {
          res.writeHead(403).end(); return;
        }
        try {
          await storeClip(req, path.join(output, match[1]), match[2]);
          res.writeHead(201).end();
        } catch (error) {
          res.writeHead(400).end('保存失败：' + error.message);
        }
      });
    },
  }],
});
