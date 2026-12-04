import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guitar } from './corpus.mjs';
import { decodeWav } from './audio.ts';
import { Engine, recording } from './engine.mjs';
import { mix } from './mix.ts';
import { seed, conditions } from './catalog.ts';

export const legacy = /^(next|previous|pause)-(1|2|test)\.wav$/;
const modern = /^take-\d{13}-[0-9a-f-]{36}\.wav$/;
export const validName = (n) => typeof n === 'string' && (modern.test(n) || legacy.test(n));
export async function atomic(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, data);
  await rename(tmp, file);
}
export class Library {
  engine = new Engine();
  originals = new Map();
  variants = new Map();
  accompaniment = new Map();
  guitarDir = path.join(
    process.env.DRILLWISE_SOUND_DATA ||
      fileURLToPath(new URL('../../artifacts/sound-lab-data', import.meta.url)),
    'guitar',
  );
  async backgrounds() {
    try {
      return (await readdir(this.guitarDir))
        .filter((n) => /^[a-zA-Z0-9_-]+_mic\.wav$/.test(n))
        .sort()
        .map((n) => 'GuitarSet/' + n);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  async background(name) {
    if (!name.startsWith('GuitarSet/')) {
      const take = await this.original(name);
      return { id: take.id, pcm: take.clip ?? take.pcm };
    }
    if (!(await this.backgrounds()).includes(name)) throw Error('GuitarSet recording not found');
    const stem = name.slice('GuitarSet/'.length, -4);
    const info = await stat(path.join(this.guitarDir, stem + '.wav'));
    const key = [name, info.ino, info.size, info.mtimeMs].join('/');
    return this.engine.cached(
      this.accompaniment,
      key,
      () => ({ id: key, pcm: guitar(this.guitarDir, stem) }),
      3,
    );
  }
  constructor(dir) {
    this.dir = dir;
  }
  file(name) {
    if (!validName(name)) throw Error('Invalid recording name');
    return path.join(this.dir, name);
  }
  async names() {
    await mkdir(this.dir, { recursive: true });
    return (await readdir(this.dir)).filter(validName).sort();
  }
  async original(name) {
    const file = this.file(name),
      info = await stat(file);
    const key = [name, info.ino, info.mtimeMs, info.size].join('/');
    return this.engine.cached(
      this.originals,
      key,
      async () => {
        const wav = await readFile(file);
        return recording(decodeWav(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)));
      },
      60,
    );
  }
  async variant(probe, condition = 'clean', background = '', mixSeed = seed) {
    const source = await this.original(probe);
    if (condition === 'clean') return source;
    if (!Object.hasOwn(conditions, condition) || !Number.isInteger(mixSeed)) throw Error('Invalid mix settings');
    const usesBackground = condition === 'echo' || condition.startsWith('practice-');
    const backing = background && usesBackground ? await this.background(background) : undefined;
    const key = [source.id, condition, backing?.id, mixSeed].join('/');
    return this.engine.cached(
      this.variants,
      key,
      () => recording(mix(source.pcm, source, condition, mixSeed, backing?.pcm)),
      64,
    );
  }
  async marks(ref) {
    this.file(ref);
    const directory = path.join(this.dir, 'labels', ref);
    let files;
    try {
      files = await readdir(directory);
    } catch (e) {
      if (e.code === 'ENOENT') return {};
      throw e;
    }
    const entries = await Promise.all(
      files
        .filter((n) => n.endsWith('.txt') && validName(n.slice(0, -4)))
        .map(async (n) => [n.slice(0, -4), await readFile(path.join(directory, n), 'utf8')]),
    );
    return Object.fromEntries(entries);
  }
  async label(ref, probe, mark) {
    this.file(ref);
    this.file(probe);
    if (
      ref === probe ||
      !['', 'test-positive', 'test-negative', 'cal-positive', 'cal-negative'].includes(mark)
    )
      throw Error('Invalid label');
    const dir = path.join(this.dir, 'labels', ref);
    await mkdir(dir, { recursive: true });
    await atomic(path.join(dir, probe + '.txt'), mark);
  }
  async evaluate({ ref, probe, algorithm, condition, background, personal = true }) {
    const [template, original, query] = await Promise.all([
      this.original(ref),
      this.original(probe),
      this.variant(probe, condition, background),
    ]);
    const cals = [];
    if (personal) {
      const entries = Object.entries(await this.marks(ref)).filter(([, mark]) => mark);
      const labeled = await Promise.all(
        entries.map(async ([name, mark]) => ({ mark, take: await this.original(name) })),
      );
      const held = new Set([
        template.id,
        original.id,
        ...labeled.filter((x) => x.mark.startsWith('test-')).map((x) => x.take.id),
      ]);
      for (const { mark, take } of labeled) {
        if (mark.startsWith('cal-') && !held.has(take.id))
          cals.push({ take, positive: mark === 'cal-positive' });
      }
    }
    const result = await this.engine.evaluate(algorithm, template, query, cals);
    return { ...result, templateHash: template.id, recordingHash: original.id, inputHash: query.id };
  }
}
