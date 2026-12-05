import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../site-publication/', import.meta.url));
const site = resolve(process.env.DRILLWISE_SITE_DIR ?? fileURLToPath(new URL('../../drill-wise-site/', import.meta.url)));
await readFile(join(site, 'apps/web/package.json'));
const check = process.argv.includes('--check');

async function sync(relative, target) {
  for (const entry of await readdir(join(source, relative), { withFileTypes: true })) {
    const name = join(relative, entry.name);
    const dest = join(target, entry.name);
    if (entry.isDirectory()) await sync(name, dest);
    else if (entry.isFile()) {
      const input = join(source, name);
      const original = await readFile(input);
      const published = await readFile(dest).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (published?.equals(original)) continue;
      console.log(check ? 'Out of date:' : 'Synced:', dest);
      if (check) process.exitCode = 1;
      else {
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(input, dest);
      }
    }
  }
}

await sync('public', join(site, 'apps/web/public'));
await sync('content', join(site, 'apps/web/src/content'));
