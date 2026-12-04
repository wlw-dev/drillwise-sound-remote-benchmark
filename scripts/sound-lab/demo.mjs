import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWav } from './audio.ts';
import { development } from './development.mjs';

const directory = process.env.DRILLWISE_SOUND_LAB_DIR ||
  fileURLToPath(new URL('../../artifacts/sound-lab/', import.meta.url));
await mkdir(directory, { recursive: true });
const timestamp = Date.now();
for (const take of [2, 4]) {
  const file = path.join(directory, `take-${timestamp + take}-${randomUUID()}.wav`);
  await writeFile(file, Buffer.from(encodeWav(development(2, take).pcm)));
  console.log(path.basename(file));
}
