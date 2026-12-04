import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, mkdir, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const backend = fileURLToPath(new URL('.', import.meta.url));
const cache = path.resolve(backend, '../../../artifacts/sound-lab-runtime');
const sources = {
  'olaf.tgz': 'https://codeload.github.com/JorenSix/Olaf/tar.gz/f6f7cbefb50485953f71100c9d08c625f01780ba',
  'ddtw.tgz': 'https://codeload.github.com/groupmm/dDTW/tar.gz/34c6717be7a1938400b56b43f285084312656046',
  'jg.tgz': 'https://codeload.github.com/JorenSix/JGaborator/tar.gz/4e1a25048e3c2769f349d78f82b4733ac89cb7bb',
  'panako.jar': 'https://github.com/JorenSix/Panako/releases/download/joss/Panako-2.1-all.jar',
};
const digests = {
  'ddtw.tgz': '2b75506eb1d4e1cfca15d6cdc6be9ad41aa440583c0af22a224fdb7cd07db252',
  'jg.tgz': '024572e37455ac1257757a5852ed3457a86ed56816e4bb77347b0cbfd4e7b3e3',
  'olaf.tgz': '32be764b6c1ed2ae52d0292407acce3aa6619b591b2b277767df1fd0a4118409',
  'panako.jar': '767cdd2cd0991658c4a25a0b8e887f9a2a38f69ae17781b02fe1652e1a7173d4',
};
const revision = createHash('sha256')
  .update(readFileSync(path.join(backend, 'Dockerfile')))
  .update(JSON.stringify(digests))
  .digest('hex')
  .slice(0, 12);
export const image = 'drillwise-sound-lab:' + revision;
async function valid(file, name) {
  try {
    return (
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex') === digests[name]
    );
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 2, 2] });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(Error(command + ' exited ' + code))));
  });
}
export async function prepare() {
  await mkdir(cache, { recursive: true });
  await Promise.all(
    Object.entries(sources).map(async ([name, url]) => {
      const destination = path.join(cache, name);
      if (await valid(destination, name)) return;
      const tmp = destination + '.' + process.pid;
      await run('curl', ['-fLsS', '--retry', '3', url, '-o', tmp]);
      if (!(await valid(tmp, name))) throw Error('Dependency checksum failed for ' + name);
      await rename(tmp, destination);
    }),
  );
  await run('docker', ['build', '-t', image, '-f', path.join(backend, 'Dockerfile'), cache]);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepare();
