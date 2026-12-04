import path from 'node:path';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { decodeWav, encodeWav } from './audio.ts';
import { atomic, Library, legacy } from './library.mjs';
import { calibrate, labels } from './calibration.ts';
import { matchCommand } from '../../src/core/sound-recognition.ts';
import { runSuite } from './suite.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
async function body(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(Error('Request body is too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function labPlugin() {
  return {
    name: 'local-sound-lab',
    configureServer(server) {
      const library = new Library(
        process.env.DRILLWISE_SOUND_LAB_DIR || path.join(project, 'artifacts/sound-lab'),
      );
      let suite,
        suiteBusy = false,
        suiteProgress = '';
      server.httpServer?.once('close', () => library.engine.close());
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (!url.pathname.startsWith('/recordings/') && !url.pathname.startsWith('/lab/')) return next();
        const port = server.httpServer?.address()?.port,
          origin = 'http://127.0.0.1:' + port;
        const send = (code, value, type = 'application/json') => {
          res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
          res.end(type === 'application/json' ? JSON.stringify(value) : value);
        };
        if (
          'http://' + req.headers.host !== origin ||
          (req.headers.origin && req.headers.origin !== origin) ||
          (req.method === 'POST' && req.headers.origin !== origin)
        )
          return send(403, { error: 'Only same-origin requests from this machine are accepted' });
        try {
          if (url.pathname.startsWith('/recordings/')) {
            const name = url.pathname.slice('/recordings/'.length);
            if (!name && req.method === 'GET') return send(200, await library.names());
            const file = library.file(name);
            if (req.method === 'GET') return send(200, await readFile(file), 'audio/wav');
            if (req.method !== 'POST') return send(405, { error: 'Method not allowed' });
            if (req.headers['content-type'] !== 'audio/wav') return send(415, { error: 'Expected WAV audio' });
            const bytes = await body(req, 600000);
            const pcm = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
            if (!pcm.every(Number.isFinite)) throw Error('Recording contains invalid sample values');
            await mkdir(library.dir, { recursive: true });
            await atomic(file, bytes);
            return send(201, { name });
          }
          if (req.method === 'GET' && url.pathname === '/lab/mix') {
            const variant = await library.variant(
              url.searchParams.get('probe'),
              url.searchParams.get('condition'),
              url.searchParams.get('background'),
            );
            return send(200, Buffer.from(encodeWav(variant.pcm)), 'audio/wav');
          }
          if (req.method !== 'POST') return send(405, { error: 'Method not allowed' });
          if (req.headers['content-type'] !== 'application/json') return send(415, { error: 'Expected JSON' });
          const input = JSON.parse((await body(req, 16000)).toString());
          switch (url.pathname) {
            case '/lab/backgrounds':
              return send(200, await library.backgrounds());
            case '/lab/label':
              await library.label(input.ref, input.probe, input.mark);
              return send(200, {});
            case '/lab/marks':
              return send(200, await library.marks(input.ref));
            case '/lab/evaluate':
              return send(200, await library.evaluate(input));
            case '/lab/evidence': {
              const take = await library.variant(input.probe, input.condition, input.background);
              return send(200, { sample: take.sample, issue: take.issue });
            }
            case '/lab/legacy': {
              const names = (await library.names()).filter((n) => legacy.test(n));
              const takes = Object.fromEntries(
                await Promise.all(names.map(async (n) => [n, await library.original(n)])),
              );
              const { ready, profile, messages } = calibrate(takes);
              const query = await library.variant(input.probe, input.condition, input.background);
              const action = ready && query.sample && matchCommand(query.sample, profile);
              return send(200, { ready, messages, action: action ? labels[action] : null });
            }
            case '/lab/suite': {
              if (!suiteBusy && input.start) {
                suiteBusy = true;
                suite = null;
                suiteProgress = 'Loading data…';
                void runSuite({
                  recordings: library.dir,
                  only: input.only,
                  progress: (line) => {
                    suiteProgress = line;
                  },
                })
                  .then(
                    (result) => {
                      suite = result;
                    },
                    (error) => {
                      suite = { error: error.message };
                    },
                  )
                  .finally(() => {
                    suiteBusy = false;
                  });
              }
              if (!suiteBusy && suite === undefined) {
                try {
                  suite = JSON.parse(await readFile(path.join(library.dir, 'reports', 'suite.json'), 'utf8'));
                  suiteProgress = 'Latest full regression run';
                } catch (error) {
                  if (error.code !== 'ENOENT') throw error;
                }
              }
              return send(200, { busy: suiteBusy, progress: suiteProgress, result: suite });
            }
            default:
              return send(404, { error: 'Endpoint not found' });
          }
        } catch (error) {
          return send(error.status || (error.code === 'ENOENT' ? 404 : 400), { error: error.message });
        }
      });
    },
  };
}
