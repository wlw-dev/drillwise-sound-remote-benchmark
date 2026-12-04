import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vite';
import { labPlugin } from './service.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const project = path.resolve(root, '../..');
export default defineConfig({
  root,
  publicDir: false,
  server: {
    host: '127.0.0.1',
    port: 4179,
    strictPort: true,
    cors: false,
    fs: {
      allow: [
        root,
        path.join(project, 'node_modules'),
        path.join(project, 'public/chord-worklet.js'),
        ...['sound-recognition', 'sound-spectrum', 'chord-microphone', 'video-audio-capture'].map((f) =>
          path.join(project, 'src/core', f + '.ts'),
        ),
      ],
    },
  },
  plugins: [labPlugin()],
});
